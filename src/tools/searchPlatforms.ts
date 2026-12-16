import type { AppEnv } from "../config/env.js";
import type { LruTtlCache } from "../core/cache.js";
import { preFilterEvidence } from "../core/filter.js";
import type { SafeHttpClient } from "../core/http.js";
import { rankByHumanSignal } from "../core/humanRanker.js";
import { buildResearchPlan } from "../core/planner.js";
import {
  runFederatedSearch,
  type ConnectorSearchParams,
  type PlatformConnector,
} from "../connectors/base.js";
import type {
  EvidenceItem,
  PlatformHealthEntry,
  PlatformId,
  ResearchIntent,
  SearchPlatformsInput,
} from "../types/schema.js";

export interface SearchPlatformsResult {
  query: string;
  intent: ResearchIntent;
  subQueries: string[];
  totalCollected: number;
  removedDuplicates: number;
  removedSpam: number;
  items: EvidenceItem[];
  platformHealth: PlatformHealthEntry[];
  telemetry: {
    totalLatencyMs: number;
    cacheHits: number;
  };
}

export async function executeSearchPlatforms(
  input: SearchPlatformsInput,
  deps: {
    env: AppEnv;
    http: SafeHttpClient;
    cache: LruTtlCache<unknown>;
    connectors: Map<PlatformId, PlatformConnector>;
  },
): Promise<SearchPlatformsResult> {
  const plan = buildResearchPlan(
    input.query,
    input.platforms,
    input.maxResultsPerPlatform,
  );

  const selectedConnectors: PlatformConnector[] = [];
  const paramsByPlatform = new Map<PlatformId, ConnectorSearchParams>();

  for (const pw of plan.platformWeights) {
    const connector = deps.connectors.get(pw.platform);
    if (!connector) continue;
    selectedConnectors.push(connector);
    paramsByPlatform.set(pw.platform, {
      query: plan.query,
      subQueries: plan.subQueries,
      maxResults: pw.maxResults,
      freshnessDays: input.freshnessDays,
    });
  }

  const federated = await runFederatedSearch(selectedConnectors, paramsByPlatform, {
    env: deps.env,
    http: deps.http,
    cache: deps.cache,
  });

  const filtered = preFilterEvidence(federated.items, {
    halfLifeDays: plan.freshnessHalfLifeDays,
  });
  const ranked = rankByHumanSignal(filtered.items);

  return {
    query: plan.query,
    intent: plan.intent,
    subQueries: plan.subQueries,
    totalCollected: federated.items.length,
    removedDuplicates: filtered.removedDuplicates,
    removedSpam: filtered.removedSpam,
    items: ranked,
    platformHealth: federated.platformHealth,
    telemetry: {
      totalLatencyMs: federated.totalLatencyMs,
      cacheHits: federated.cacheHits,
    },
  };
}
