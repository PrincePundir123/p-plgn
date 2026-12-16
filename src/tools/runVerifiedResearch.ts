import type { AppEnv } from "../config/env.js";
import type { LruTtlCache } from "../core/cache.js";
import type { SafeHttpClient } from "../core/http.js";
import { rankByHumanSignal } from "../core/humanRanker.js";
import { inspectPrimarySource } from "../core/inspector.js";
import { synthesizeReport } from "../core/synthesizer.js";
import {
  autoExtractCandidateClaims,
  buildOfficialVsHumanDiff,
  splitIntoAtomicClaims,
  verifyAtomicClaims,
} from "../core/verifier.js";
import type { PlatformConnector } from "../connectors/base.js";
import type {
  EvidenceItem,
  PlatformId,
  RunVerifiedResearchInput,
  VerificationReport,
} from "../types/schema.js";
import { executeSearchPlatforms } from "./searchPlatforms.js";

export async function executeRunVerifiedResearch(
  input: RunVerifiedResearchInput,
  deps: {
    env: AppEnv;
    http: SafeHttpClient;
    cache: LruTtlCache<unknown>;
    connectors: Map<PlatformId, PlatformConnector>;
  },
): Promise<VerificationReport> {
  const start = Date.now();

  // 1. Federated search + pre-filter + human-signal ranking
  const searchResult = await executeSearchPlatforms(
    {
      query: input.query,
      platforms: input.platforms,
      maxResultsPerPlatform: input.maxResultsPerPlatform,
      freshnessDays: input.freshnessDays,
    },
    deps,
  );

  // 2. Deep-inspect top primary sources (bounded concurrency & count)
  const enrichedItems: EvidenceItem[] = [...searchResult.items];
  const inspectCandidates = enrichedItems
    .filter(
      (item) =>
        !item.fullText &&
        (item.sourceType === "issue_thread" ||
          item.sourceType === "primary_code" ||
          item.sourceType === "official_doc" ||
          item.sourceType === "video_transcript" ||
          item.platform === "github" ||
          item.platform === "gitlab" ||
          item.platform === "youtube"),
    )
    .slice(0, input.maxPrimaryInspections);

  let inspectedCount = enrichedItems.filter((i) => Boolean(i.fullText)).length;

  if (inspectCandidates.length > 0) {
    const inspectController = new AbortController();
    const inspectTimer = setTimeout(() => inspectController.abort(), 5000);
    try {
      const settled = await Promise.allSettled(
        inspectCandidates.map(async (item) => {
          const inspected = await inspectPrimarySource(
            item.url,
            { http: deps.http, env: deps.env },
            {
              query: input.query,
              maxChars: 6000,
              signal: inspectController.signal,
            },
          );
          return { id: item.id, inspected };
        }),
      );

      for (const outcome of settled) {
        if (outcome.status === "fulfilled") {
          const idx = enrichedItems.findIndex(
            (e) => e.id === outcome.value.id,
          );
          const existing = enrichedItems[idx];
          if (idx !== -1 && existing) {
            enrichedItems[idx] = {
              ...existing,
              fullText: outcome.value.inspected.extractedText,
              url: outcome.value.inspected.deepLinkUrl ?? existing.url,
              sourceType: outcome.value.inspected.sourceType,
            };
            inspectedCount += 1;
          }
        }
      }
    } finally {
      clearTimeout(inspectTimer);
    }
  }

  // Re-rank after deep inspection enriched fullText
  const finalRanked = rankByHumanSignal(enrichedItems);

  // 3. Extract & verify atomic claims
  const atomicClaims =
    input.candidateClaims && input.candidateClaims.length > 0
      ? splitIntoAtomicClaims(input.candidateClaims)
      : autoExtractCandidateClaims(input.query, finalRanked);

  const verifiedResults = verifyAtomicClaims(atomicClaims, finalRanked);
  const officialVsHuman = buildOfficialVsHumanDiff(input.query, finalRanked);

  // 4. Synthesize structured JSON + Markdown report
  return synthesizeReport({
    query: input.query,
    intent: searchResult.intent,
    allVerifiedResults: verifiedResults,
    officialVsHumanReality: officialVsHuman,
    totalCollected: searchResult.totalCollected,
    filteredEvidence: finalRanked,
    inspectedPrimarySources: inspectedCount,
    platformHealth: searchResult.platformHealth,
    totalLatencyMs: Date.now() - start,
    cacheHits: searchResult.telemetry.cacheHits,
    subQueriesExecuted: searchResult.subQueries,
  });
}
