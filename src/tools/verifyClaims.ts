import { preFilterEvidence } from "../core/filter.js";
import { rankByHumanSignal } from "../core/humanRanker.js";
import { classifyIntent } from "../core/planner.js";
import { synthesizeReport } from "../core/synthesizer.js";
import {
  buildOfficialVsHumanDiff,
  splitIntoAtomicClaims,
  verifyAtomicClaims,
} from "../core/verifier.js";
import type { VerificationReport, VerifyClaimsInput } from "../types/schema.js";

export function executeVerifyClaims(
  input: VerifyClaimsInput,
): VerificationReport {
  const start = Date.now();
  const intent = classifyIntent(input.query);
  const filtered = preFilterEvidence(input.evidence);
  const ranked = rankByHumanSignal(filtered.items);

  const atomicClaims = splitIntoAtomicClaims(input.claims);
  const verifiedResults = verifyAtomicClaims(atomicClaims, ranked);
  const officialVsHuman = buildOfficialVsHumanDiff(input.query, ranked);

  return synthesizeReport({
    query: input.query,
    intent,
    allVerifiedResults: verifiedResults,
    officialVsHumanReality: officialVsHuman,
    totalCollected: input.evidence.length,
    filteredEvidence: ranked,
    inspectedPrimarySources: ranked.filter((e) => Boolean(e.fullText)).length,
    platformHealth: [],
    totalLatencyMs: Date.now() - start,
    cacheHits: 0,
    subQueriesExecuted: [input.query],
  });
}
