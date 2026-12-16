#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { detectCapabilities, loadEnv, type AppEnv } from "./config/env.js";
import { createDefaultConnectors } from "./connectors/index.js";
import type { PlatformConnector } from "./connectors/base.js";
import { LruTtlCache } from "./core/cache.js";
import {
  SafeHttpClient,
  SsrfBlockedError,
  ResponseTooLargeError,
  CircuitOpenError,
} from "./core/http.js";
import { logger } from "./core/logger.js";
import { executeInspectPrimarySource } from "./tools/inspectSource.js";
import { executeRunVerifiedResearch } from "./tools/runVerifiedResearch.js";
import { executeSearchPlatforms } from "./tools/searchPlatforms.js";
import { executeVerifyClaims } from "./tools/verifyClaims.js";
import {
  InspectPrimarySourceInputSchema,
  RunVerifiedResearchInputSchema,
  SearchPlatformsInputSchema,
  VerifyClaimsInputSchema,
  type InspectPrimarySourceInput,
  type PlatformId,
  type RunVerifiedResearchInput,
  type SearchPlatformsInput,
  type VerifyClaimsInput,
} from "./types/schema.js";

export const SERVER_NAME = "veriscope-mcp";
export const SERVER_VERSION = "1.0.0";

export interface ToolResponse {
  [key: string]: unknown;
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
}

export interface ServerDependencies {
  env: AppEnv;
  http: SafeHttpClient;
  cache: LruTtlCache<unknown>;
  connectors: Map<PlatformId, PlatformConnector>;
  handlers?: {
    searchPlatforms?: (input: SearchPlatformsInput) => Promise<ToolResponse>;
    inspectPrimarySource?: (
      input: InspectPrimarySourceInput,
    ) => Promise<ToolResponse>;
    verifyClaims?: (input: VerifyClaimsInput) => Promise<ToolResponse>;
    runVerifiedResearch?: (
      input: RunVerifiedResearchInput,
    ) => Promise<ToolResponse>;
  };
}

export function formatToolError(err: unknown): ToolResponse {
  if (err instanceof SsrfBlockedError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { error: "SSRF_BLOCKED", message: err.message },
            null,
            2,
          ),
        },
      ],
    };
  }
  if (err instanceof ResponseTooLargeError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { error: "RESPONSE_TOO_LARGE", message: err.message },
            null,
            2,
          ),
        },
      ],
    };
  }
  if (err instanceof CircuitOpenError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { error: "CIRCUIT_OPEN", host: err.host, message: err.message },
            null,
            2,
          ),
        },
      ],
    };
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = rawMessage
    .replace(
      /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|client[_-]?secret)=)[^&\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(Bearer|Basic|Token)\s+\S+/gi, "$1 [REDACTED]");
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          { error: "TOOL_EXECUTION_ERROR", message: safeMessage },
          null,
          2,
        ),
      },
    ],
  };
}

export function createServer(partialDeps?: Partial<ServerDependencies>): {
  server: McpServer;
  deps: ServerDependencies;
} {
  const env = partialDeps?.env ?? loadEnv();
  logger.setLevel(env.VERISCOPE_LOG_LEVEL);

  const http =
    partialDeps?.http ??
    new SafeHttpClient({
      timeoutMs: env.VERISCOPE_HTTP_TIMEOUT_MS,
    });

  const cache =
    partialDeps?.cache ??
    new LruTtlCache<unknown>(
      env.VERISCOPE_CACHE_MAX_ENTRIES,
      env.VERISCOPE_CACHE_TTL_MS,
    );

  const connectors = partialDeps?.connectors ?? createDefaultConnectors();

  const deps: ServerDependencies = {
    env,
    http,
    cache,
    connectors,
    handlers: partialDeps?.handlers,
  };

  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
        resources: {},
      },
    },
  );

  // Resource: veriscope://status
  server.registerResource(
    "status",
    "veriscope://status",
    {
      title: "VeriScope Health & Capabilities",
      description:
        "Reports configured platform connectors, authentication modes, cache stats, and runtime limits.",
      mimeType: "application/json",
    },
    async (uri) => {
      const payload = {
        name: SERVER_NAME,
        version: SERVER_VERSION,
        timestamp: new Date().toISOString(),
        capabilities: detectCapabilities(deps.env),
        cache: deps.cache.stats(),
        limits: {
          httpTimeoutMs: deps.env.VERISCOPE_HTTP_TIMEOUT_MS,
          globalDeadlineMs: deps.env.VERISCOPE_GLOBAL_DEADLINE_MS,
          maxResponseBytes: 2 * 1024 * 1024,
        },
      };
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  // Prompt 1: verify_topic
  server.registerPrompt(
    "verify_topic",
    {
      title: "Verify Topic Across Primary Sources",
      description:
        "Structured multi-platform verification workflow that audits atomic claims and separates official claims from human practitioner reality.",
      argsSchema: {
        topic: z.string().min(2).describe("The topic or claim to verify."),
      },
    },
    async ({ topic }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Audit the following topic using VeriScope MCP tools: "${topic}".`,
              "1. Call `run_verified_research` (or `search_platforms` -> `inspect_primary_source` -> `verify_claims`).",
              "2. Present only VERIFIED_PRIMARY and VERIFIED_CONSENSUS claims in the main findings.",
              "3. Highlight DISPUTED and OUTDATED claims explicitly with primary-source citations.",
              "4. Quarantine UNVERIFIED claims separately and never state them as fact.",
              "5. Include an 'Official Docs vs. Human Reality' section when practitioner feedback diverges from official marketing.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  // Prompt 2: human_vs_marketing_audit
  server.registerPrompt(
    "human_vs_marketing_audit",
    {
      title: "Official Marketing vs. Human Reality Audit",
      description:
        "Contrasts vendor documentation and release claims against real-world GitHub issues, Hacker News threads, Reddit, Bluesky, and YouTube transcripts.",
      argsSchema: {
        subject: z
          .string()
          .min(2)
          .describe("Tool, framework, library, or product claim to audit."),
      },
    },
    async ({ subject }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Perform a Human-vs-Marketing reality audit for: "${subject}".`,
              "1. Call `run_verified_research` prioritizing GitHub issues, Hacker News, Reddit, Stack Exchange, Bluesky, and YouTube transcripts alongside official sources.",
              "2. Inspect at least 2 primary issue threads or transcripts using `inspect_primary_source`.",
              "3. Produce a side-by-side comparison of Official Claims vs. Real-World Practitioner Experience, citing exact URLs and timestamps.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  // Tool 1: search_platforms
  server.registerTool(
    "search_platforms",
    {
      title: "Search Multi-Platform Sources",
      description:
        "Federated search across GitHub, GitLab, YouTube, Hacker News, Reddit, Bluesky, Stack Exchange, and Web aggregators with deduplication, SEO filtering, and human-signal ranking.",
      inputSchema: SearchPlatformsInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const parsed = SearchPlatformsInputSchema.parse(rawArgs);
        if (deps.handlers?.searchPlatforms) {
          return await deps.handlers.searchPlatforms(parsed);
        }
        const result = await executeSearchPlatforms(parsed, {
          env: deps.env,
          http: deps.http,
          cache: deps.cache,
          connectors: deps.connectors,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // Tool 2: inspect_primary_source
  server.registerTool(
    "inspect_primary_source",
    {
      title: "Inspect Primary Source",
      description:
        "Fetches deep primary-source content from a GitHub issue/PR/file, GitLab issue/MR, YouTube transcript, or web article with SSRF protection and 12KB extraction cap.",
      inputSchema: InspectPrimarySourceInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const parsed = InspectPrimarySourceInputSchema.parse(rawArgs);
        if (deps.handlers?.inspectPrimarySource) {
          return await deps.handlers.inspectPrimarySource(parsed);
        }
        const result = await executeInspectPrimarySource(parsed, {
          env: deps.env,
          http: deps.http,
          cache: deps.cache,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // Tool 3: verify_claims
  server.registerTool(
    "verify_claims",
    {
      title: "Verify Atomic Claims",
      description:
        "Audits candidate claims against collected evidence across independent root domains and platforms, assigning a 5-state verification status and isolating unverified claims.",
      inputSchema: VerifyClaimsInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const parsed = VerifyClaimsInputSchema.parse(rawArgs);
        if (deps.handlers?.verifyClaims) {
          return await deps.handlers.verifyClaims(parsed);
        }
        const report = executeVerifyClaims(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // Tool 4: run_verified_research
  server.registerTool(
    "run_verified_research",
    {
      title: "Run Verified Multi-Platform Research",
      description:
        "End-to-end orchestrated pipeline: plans sub-queries, searches all active platforms, filters SEO noise, ranks human signal, inspects primary sources, verifies atomic claims, and synthesizes a grounded report.",
      inputSchema: RunVerifiedResearchInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const parsed = RunVerifiedResearchInputSchema.parse(rawArgs);
        if (deps.handlers?.runVerifiedResearch) {
          return await deps.handlers.runVerifiedResearch(parsed);
        }
        const report = await executeRunVerifiedResearch(parsed, {
          env: deps.env,
          http: deps.http,
          cache: deps.cache,
          connectors: deps.connectors,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return { server, deps };
}

async function main(): Promise<void> {
  const { server } = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("VeriScope MCP server started on stdio", {
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((err) => {
    logger.error("Fatal error starting VeriScope MCP server", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  });
}
