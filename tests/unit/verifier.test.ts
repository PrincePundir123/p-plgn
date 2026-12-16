import { describe, expect, it } from "vitest";
import {
  buildOfficialVsHumanDiff,
  splitIntoAtomicClaims,
  verifyAtomicClaims,
} from "../../src/core/verifier.js";
import type { EvidenceItem } from "../../src/types/schema.js";

function ev(overrides: Partial<EvidenceItem>): EvidenceItem {
  return {
    id: overrides.id ?? "ev-1",
    platform: overrides.platform ?? "github",
    sourceType: overrides.sourceType ?? "primary_code",
    title: overrides.title ?? "Test Evidence",
    url: overrides.url ?? "https://github.com/org/repo",
    canonicalUrl: overrides.canonicalUrl ?? "https://github.com/org/repo",
    domain: overrides.domain ?? "github.com",
    author: overrides.author ?? "maintainer",
    publishedAt: overrides.publishedAt ?? "2026-12-01T00:00:00Z",
    snippet: overrides.snippet ?? "Default snippet",
    fullText: overrides.fullText,
    engagement: overrides.engagement ?? {},
    scores: overrides.scores ?? {
      freshness: 0.9,
      humanSignal: 0.8,
      authority: 0.85,
      spamRisk: 0.05,
      relevance: 0.85,
    },
    metadata: overrides.metadata ?? {},
    duplicateCount: overrides.duplicateCount ?? 0,
  };
}

describe("Atomic Claim Verifier & Official-vs-Human Diff", () => {
  it("assigns VERIFIED_PRIMARY when backed by primary evidence with no contradictions", () => {
    const claims = splitIntoAtomicClaims([
      "Node.js 22 supports native TypeScript type stripping via experimental flags.",
    ]);
    const evidence: EvidenceItem[] = [
      ev({
        id: "gh-node",
        sourceType: "official_doc",
        platform: "web",
        domain: "nodejs.org",
        url: "https://nodejs.org/docs/latest-v22.x/api/typescript.html",
        title: "Node.js 22 TypeScript Support",
        snippet:
          "Node.js 22 supports native TypeScript type stripping via experimental flags for .ts files.",
      }),
    ];

    const results = verifyAtomicClaims(claims, evidence);
    expect(results[0]?.status).toBe("VERIFIED_PRIMARY");
    expect(results[0]?.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("assigns VERIFIED_CONSENSUS when corroborated across 2+ independent domains/platforms", () => {
    const claims = splitIntoAtomicClaims([
      "SQLite WAL mode improves concurrent read throughput significantly.",
    ]);
    const evidence: EvidenceItem[] = [
      ev({
        id: "hn-1",
        platform: "hackernews",
        sourceType: "community_post",
        domain: "news.ycombinator.com",
        url: "https://news.ycombinator.com/item?id=100",
        author: "alice_db",
        snippet:
          "In our service, SQLite WAL mode improves concurrent read throughput significantly under heavy reads.",
      }),
      ev({
        id: "reddit-1",
        platform: "reddit",
        sourceType: "community_post",
        domain: "reddit.com",
        url: "https://www.reddit.com/r/sqlite/comments/101",
        author: "bob_sre",
        snippet:
          "Enabling SQLite WAL mode improves concurrent read throughput significantly without blocking readers.",
      }),
    ];

    const results = verifyAtomicClaims(claims, evidence);
    expect(results[0]?.status).toBe("VERIFIED_CONSENSUS");
    expect(results[0]?.independentPlatformCount).toBe(2);
  });

  it("assigns OUTDATED when a newer primary source deprecates or removes the feature", () => {
    const claims = splitIntoAtomicClaims([
      "Legacy AuthToken v1 endpoint is supported for API requests.",
    ]);
    const evidence: EvidenceItem[] = [
      ev({
        id: "old-blog",
        platform: "web",
        sourceType: "article",
        domain: "oldblog.example.com",
        url: "https://oldblog.example.com/auth-v1",
        publishedAt: "2023-05-01T00:00:00Z",
        snippet: "Legacy AuthToken v1 endpoint is supported for API requests.",
      }),
      ev({
        id: "new-docs",
        platform: "github",
        sourceType: "official_doc",
        domain: "github.com",
        url: "https://github.com/acme/api/releases/tag/v4.0",
        publishedAt: "2026-10-01T00:00:00Z",
        snippet:
          "Breaking change: Legacy AuthToken v1 endpoint has been deprecated and removed in v4.0 for API requests.",
      }),
    ];

    const results = verifyAtomicClaims(claims, evidence);
    expect(results[0]?.status).toBe("OUTDATED");
  });

  it("surfaces Official Docs vs Human Reality divergence when practitioners report issues", () => {
    const evidence: EvidenceItem[] = [
      ev({
        id: "official",
        platform: "web",
        sourceType: "official_doc",
        domain: "docs.fastdb.dev",
        url: "https://docs.fastdb.dev/overview",
        title: "FastDB Zero-Config Clustering",
        snippet: "FastDB provides seamless zero-config clustering with instant failover.",
        scores: { freshness: 0.9, humanSignal: 0.4, authority: 0.9, spamRisk: 0.05, relevance: 0.9 },
      }),
      ev({
        id: "issue-1",
        platform: "github",
        sourceType: "issue_thread",
        domain: "github.com",
        url: "https://github.com/fastdb/fastdb/issues/412",
        title: "Split-brain bug during failover in FastDB cluster",
        snippet:
          "We hit a split-brain regression in production clustering failover. Workaround requires manual quorum reset.",
        scores: { freshness: 0.95, humanSignal: 0.9, authority: 0.85, spamRisk: 0.05, relevance: 0.9 },
      }),
    ];

    const diffs = buildOfficialVsHumanDiff("FastDB clustering", evidence);
    expect(diffs.length).toBe(1);
    expect(diffs[0]?.humanSources.length).toBe(1);
    expect(diffs[0]?.officialSources.length).toBe(1);
  });
});
