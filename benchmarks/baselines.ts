import { preFilterEvidence } from "../src/core/filter.js";
import { rankByHumanSignal, scoreHumanSignal } from "../src/core/humanRanker.js";
import {
  extractSignificantTerms,
  splitIntoAtomicClaims,
  verifyAtomicClaims,
} from "../src/core/verifier.js";
import type { EvidenceItem } from "../src/types/schema.js";

export interface BenchmarkClaimSpec {
  statement: string;
  expectedVerdict: "SUPPORTED" | "CONTRADICTED" | "UNSUPPORTED";
}

export interface BenchmarkCase {
  id: string;
  category: string;
  query: string;
  claims: BenchmarkClaimSpec[];
  fixtures: EvidenceItem[];
}

export interface SystemClaimDecision {
  statement: string;
  emittedAsSupported: boolean;
  flaggedAsContradicted: boolean;
}

export interface SystemRunResult {
  caseId: string;
  latencyMs: number;
  returnedEvidence: EvidenceItem[];
  decisions: SystemClaimDecision[];
}

function naiveSnippetMatch(statement: string, items: EvidenceItem[]): boolean {
  const terms = extractSignificantTerms(statement);
  if (terms.length === 0) return false;

  return items.some((item) => {
    const text = `${item.title} ${item.snippet}`.toLowerCase();
    let hits = 0;
    for (const t of terms) {
      if (text.includes(t)) hits += 1;
    }
    return hits / terms.length >= 0.4;
  });
}

/**
 * Baseline A: Single Web Search MCP
 * Only searches open web snippets (no GitHub/HN/Reddit/YT/SE), no SEO filtering,
 * no primary inspection, no claim verification.
 */
export function runBaselineA_SingleWeb(testCase: BenchmarkCase): SystemRunResult {
  const start = performance.now();
  const webOnly = testCase.fixtures.filter((f) => f.platform === "web");
  const decisions = testCase.claims.map((c) => ({
    statement: c.statement,
    emittedAsSupported: naiveSnippetMatch(c.statement, webOnly),
    flaggedAsContradicted: false,
  }));
  return {
    caseId: testCase.id,
    latencyMs: performance.now() - start,
    returnedEvidence: webOnly.slice(0, 5),
    decisions,
  };
}

/**
 * Baseline B: Semantic Snippet MCP
 * Uses web + community/video snippets (title + snippet only, ignoring fullText inspection),
 * no SEO filtering, no independent-domain or contradiction auditing.
 */
export function runBaselineB_SemanticSnippet(
  testCase: BenchmarkCase,
): SystemRunResult {
  const start = performance.now();
  const snippetOnly = testCase.fixtures
    .filter((f) => f.platform === "web" || f.platform === "reddit" || f.platform === "youtube")
    .map((f) => ({ ...f, fullText: undefined }));

  const decisions = testCase.claims.map((c) => ({
    statement: c.statement,
    emittedAsSupported: naiveSnippetMatch(c.statement, snippetOnly),
    flaggedAsContradicted: false,
  }));

  return {
    caseId: testCase.id,
    latencyMs: performance.now() - start,
    returnedEvidence: snippetOnly.slice(0, 5),
    decisions,
  };
}

/**
 * Baseline C: Unfiltered Multi-Platform Dump
 * All connectors enabled, but pre-filter, human ranker, and claim verifier are disabled.
 */
export function runBaselineC_UnfilteredDump(
  testCase: BenchmarkCase,
): SystemRunResult {
  const start = performance.now();
  const raw = [...testCase.fixtures];
  const decisions = testCase.claims.map((c) => ({
    statement: c.statement,
    emittedAsSupported: naiveSnippetMatch(c.statement, raw),
    flaggedAsContradicted: false,
  }));

  return {
    caseId: testCase.id,
    latencyMs: performance.now() - start,
    returnedEvidence: raw.slice(0, 5),
    decisions,
  };
}

/**
 * VeriScope Full Pipeline
 * Multi-platform federated retrieval + pre-filter (URL norm, Jaccard dedupe, SEO slop block)
 * + HumanSignal ranker + primary inspection (fullText) + 5-state atomic claim verifier.
 */
export function runVeriScopePipeline(testCase: BenchmarkCase): SystemRunResult {
  const start = performance.now();
  const filtered = preFilterEvidence(testCase.fixtures);
  const ranked = rankByHumanSignal(filtered.items);
  const atomic = splitIntoAtomicClaims(testCase.claims.map((c) => c.statement));
  const verified = verifyAtomicClaims(atomic, ranked);

  const decisions: SystemClaimDecision[] = testCase.claims.map((c, idx) => {
    const v = verified[idx];
    const status = v?.status ?? "UNVERIFIED";
    return {
      statement: c.statement,
      emittedAsSupported:
        status === "VERIFIED_PRIMARY" || status === "VERIFIED_CONSENSUS",
      flaggedAsContradicted: status === "DISPUTED" || status === "OUTDATED",
    };
  });

  return {
    caseId: testCase.id,
    latencyMs: performance.now() - start,
    returnedEvidence: ranked.slice(0, 5),
    decisions,
  };
}

export function computeHumanSignalAverage(items: EvidenceItem[]): number {
  if (items.length === 0) return 0;
  const total = items.reduce((acc, item) => acc + scoreHumanSignal(item).score, 0);
  return total / items.length;
}
