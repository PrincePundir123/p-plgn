import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, "../../dist/server.js");

describe("MCP Stdio End-to-End Integration (Real Child Process)", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath],
      env: {
        ...process.env,
        VERISCOPE_LOG_LEVEL: "error",
      },
      stderr: "pipe",
    });

    client = new Client(
      { name: "veriscope-integration-test", version: "1.0.0" },
      { capabilities: {} },
    );

    await client.connect(transport);
  });

  afterAll(async () => {
    await client.close();
  });

  it("completes clean stdio handshake and lists all 4 tools with JSON schemas", async () => {
    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "inspect_primary_source",
      "run_verified_research",
      "search_platforms",
      "verify_claims",
    ]);

    for (const tool of toolsRes.tools) {
      expect(tool.inputSchema).toBeDefined();
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  it("lists both MCP prompts and serves veriscope://status resource", async () => {
    const promptsRes = await client.listPrompts();
    const promptNames = promptsRes.prompts.map((p) => p.name).sort();
    expect(promptNames).toEqual(["human_vs_marketing_audit", "verify_topic"]);

    const resourceRes = await client.readResource({ uri: "veriscope://status" });
    expect(resourceRes.contents.length).toBe(1);
    const first = resourceRes.contents[0];
    expect(first && "text" in first).toBe(true);
    if (first && "text" in first) {
      const parsed = JSON.parse(first.text) as {
        name: string;
        capabilities: unknown[];
      };
      expect(parsed.name).toBe("veriscope-mcp");
      expect(parsed.capabilities.length).toBe(8);
    }
  });

  it("blocks SSRF attempts cleanly via structured MCP error without crashing stdio", async () => {
    const res = await client.callTool({
      name: "inspect_primary_source",
      arguments: {
        url: "http://127.0.0.1:8080/internal-admin",
      },
    });

    expect(res.isError).toBe(true);
    const textContent = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    expect(textContent).toContain("SSRF_BLOCKED");
  });

  it("rejects invalid tool arguments cleanly without terminating the stdio server", async () => {
    let rejectedOrError = false;
    try {
      const res = await client.callTool({
        name: "search_platforms",
        arguments: {
          query: "", // fails min(2)
          maxResultsPerPlatform: 999, // fails max(25)
        },
      });
      rejectedOrError = Boolean(res.isError);
    } catch {
      // MCP SDK may reject schema-invalid arguments with a JSON-RPC InvalidParams error
      rejectedOrError = true;
    }
    expect(rejectedOrError).toBe(true);

    // Server must still be alive and responsive after invalid input
    const toolsAfter = await client.listTools();
    expect(toolsAfter.tools.length).toBe(4);
  });

  it("executes verify_claims end-to-end over stdio and quarantines unverified claims", async () => {
    const res = await client.callTool({
      name: "verify_claims",
      arguments: {
        query: "SQLite WAL mode concurrency",
        claims: [
          "SQLite WAL mode allows concurrent readers while a writer is active.",
          "SQLite 9.9 ships with built-in blockchain consensus.",
        ],
        evidence: [
          {
            id: "sqlite-doc",
            platform: "web",
            sourceType: "official_doc",
            title: "SQLite Write-Ahead Logging",
            url: "https://www.sqlite.org/wal.html",
            canonicalUrl: "https://www.sqlite.org/wal.html",
            domain: "sqlite.org",
            publishedAt: "2026-10-01T00:00:00Z",
            snippet:
              "SQLite WAL mode allows concurrent readers while a writer is active, improving read concurrency.",
            engagement: {},
            scores: {
              freshness: 0.9,
              humanSignal: 0.65,
              authority: 0.95,
              spamRisk: 0.0,
              relevance: 0.95,
            },
            metadata: {},
            duplicateCount: 0,
          },
        ],
      },
    });

    expect(res.isError).toBeFalsy();
    const textContent = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    const report = JSON.parse(textContent) as {
      verifiedClaims: Array<{ status: string }>;
      droppedUnverifiedClaims: Array<{ status: string }>;
      disputedClaims: Array<{ status: string }>;
    };

    expect(report.verifiedClaims.length).toBe(1);
    expect(report.verifiedClaims[0]?.status).toBe("VERIFIED_PRIMARY");
    expect(
      report.droppedUnverifiedClaims.length + report.disputedClaims.length,
    ).toBe(1);
  });
});
