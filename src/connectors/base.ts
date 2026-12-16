import type { AppEnv } from "../config/env.js";
import type { LruTtlCache } from "../core/cache.js";
import {
  CircuitOpenError,
  HttpStatusError,
  type SafeHttpClient,
} from "../core/http.js";
import { logger } from "../core/logger.js";
import type {
  EvidenceItem,
  PlatformHealthEntry,
  PlatformId,
} from "../types/schema.js";

export interface ConnectorContext {
  env: AppEnv;
  http: SafeHttpClient;
  cache: LruTtlCache<unknown>;
  signal: AbortSignal;
}

export interface ConnectorSearchParams {
  query: string;
  subQueries: string[];
  maxResults: number;
  freshnessDays?: number;
}

export interface ConnectorResult {
  items: EvidenceItem[];
  status?: PlatformHealthEntry["status"];
  message?: string;
}

export interface PlatformConnector {
  readonly platform: PlatformId;
  search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult>;
}

export interface OrchestratedSearchOutput {
  items: EvidenceItem[];
  platformHealth: PlatformHealthEntry[];
  cacheHits: number;
  totalLatencyMs: number;
}

export function extractDomain(urlString: string): string {
  try {
    const parsed = new URL(urlString);
    return parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "unknown";
  }
}

export function makeDefaultScores(
  overrides: Partial<EvidenceItem["scores"]> = {},
): EvidenceItem["scores"] {
  return {
    freshness: overrides.freshness ?? 0.5,
    humanSignal: overrides.humanSignal ?? 0.5,
    authority: overrides.authority ?? 0.5,
    spamRisk: overrides.spamRisk ?? 0.1,
    relevance: overrides.relevance ?? 0.5,
  };
}

export async function runFederatedSearch(
  connectors: PlatformConnector[],
  paramsByPlatform: Map<PlatformId, ConnectorSearchParams>,
  deps: {
    env: AppEnv;
    http: SafeHttpClient;
    cache: LruTtlCache<unknown>;
    globalDeadlineMs?: number;
  },
): Promise<OrchestratedSearchOutput> {
  const start = Date.now();
  const deadlineMs = deps.globalDeadlineMs ?? deps.env.VERISCOPE_GLOBAL_DEADLINE_MS;
  const globalController = new AbortController();
  const deadlineTimer = setTimeout(() => {
    globalController.abort();
  }, deadlineMs);

  let cacheHits = 0;

  try {
    const settled = await Promise.allSettled(
      connectors.map(async (connector) => {
        const params = paramsByPlatform.get(connector.platform);
        if (!params) {
          return {
            items: [] as EvidenceItem[],
            health: {
              platform: connector.platform,
              status: "ok" as const,
              itemCount: 0,
              latencyMs: 0,
            },
          };
        }

        const cacheKey = `conn:${connector.platform}:${params.query}:${params.maxResults}:${params.freshnessDays ?? "any"}`;
        const cached = deps.cache.get(cacheKey) as ConnectorResult | undefined;
        if (cached) {
          cacheHits += 1;
          return {
            items: cached.items,
            health: {
              platform: connector.platform,
              status: cached.status ?? ("ok" as const),
              itemCount: cached.items.length,
              latencyMs: 0,
              message: cached.message ?? "cache_hit",
            },
          };
        }

        const connStart = Date.now();
        try {
          const result = await connector.search(params, {
            env: deps.env,
            http: deps.http,
            cache: deps.cache,
            signal: globalController.signal,
          });
          const latencyMs = Date.now() - connStart;
          const status = result.status ?? "ok";

          if (status === "ok" || status === "degraded") {
            deps.cache.set(cacheKey, result);
          }

          return {
            items: result.items,
            health: {
              platform: connector.platform,
              status,
              itemCount: result.items.length,
              latencyMs,
              message: result.message,
            },
          };
        } catch (err) {
          const latencyMs = Date.now() - connStart;
          const classified = classifyConnectorError(err, globalController.signal.aborted);
          logger.warn("Connector search failed", {
            platform: connector.platform,
            status: classified.status,
            latencyMs,
            error: classified.message,
          });
          return {
            items: [] as EvidenceItem[],
            health: {
              platform: connector.platform,
              status: classified.status,
              itemCount: 0,
              latencyMs,
              message: classified.message,
            },
          };
        }
      }),
    );

    const items: EvidenceItem[] = [];
    const platformHealth: PlatformHealthEntry[] = [];

    for (const entry of settled) {
      if (entry.status === "fulfilled") {
        items.push(...entry.value.items);
        platformHealth.push(entry.value.health);
      }
    }

    return {
      items,
      platformHealth,
      cacheHits,
      totalLatencyMs: Date.now() - start,
    };
  } finally {
    clearTimeout(deadlineTimer);
  }
}

function classifyConnectorError(
  err: unknown,
  globalAborted: boolean,
): { status: PlatformHealthEntry["status"]; message: string } {
  if (err instanceof HttpStatusError) {
    if (err.status === 429 || err.status === 403) {
      return { status: "rate_limited", message: err.message };
    }
    return { status: "error", message: err.message };
  }
  if (err instanceof CircuitOpenError) {
    return { status: "degraded", message: err.message };
  }
  if (
    globalAborted ||
    (err instanceof Error &&
      (err.name === "AbortError" || /abort|timeout/i.test(err.message)))
  ) {
    return {
      status: "timeout",
      message: err instanceof Error ? err.message : "Request timed out",
    };
  }
  return {
    status: "error",
    message: err instanceof Error ? err.message : String(err),
  };
}
