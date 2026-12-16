import { describe, expect, it } from "vitest";
import { rankByHumanSignal, scoreHumanSignal } from "../../src/core/humanRanker.js";
import type { EvidenceItem } from "../../src/types/schema.js";

describe("HumanSignal Ranker", () => {
  it("ranks first-hand practitioner issue threads above promotional marketing articles", () => {
    const practitionerIssue: EvidenceItem = {
      id: "gh-issue-1",
      platform: "github",
      sourceType: "issue_thread",
      title: "Memory leak in worker pool v2.4.1 under Linux production load",
      url: "https://github.com/acme/runtime/issues/881",
      canonicalUrl: "https://github.com/acme/runtime/issues/881",
      domain: "github.com",
      author: "sre_dan",
      publishedAt: "2026-12-01T00:00:00Z",
      snippet:
        "We hit a memory leak in production after upgrading to v2.4.1. Repro steps: run `runtime serve` at 1500 req/s and RSS grows by 400 MB over 30ms p99 spikes. However, pinning to v2.3.9 is a reliable workaround.",
      engagement: { comments: 48, score: 90 },
      scores: { freshness: 0.95, humanSignal: 0.5, authority: 0.85, spamRisk: 0.05, relevance: 0.9 },
      metadata: {},
      duplicateCount: 0,
    };

    const marketingBlog: EvidenceItem = {
      id: "promo-1",
      platform: "web",
      sourceType: "article",
      title: "Acme Runtime is a Revolutionary Game-Changer for Teams",
      url: "https://marketing.example.com/acme-runtime",
      canonicalUrl: "https://marketing.example.com/acme-runtime",
      domain: "marketing.example.com",
      publishedAt: "2026-12-01T00:00:00Z",
      snippet:
        "Unlock the power of seamless next-gen workflows and 10x your team velocity. Book a demo or sign up today for this best-in-class enterprise-grade solution!",
      engagement: {},
      scores: { freshness: 0.95, humanSignal: 0.5, authority: 0.5, spamRisk: 0.5, relevance: 0.8 },
      metadata: {},
      duplicateCount: 0,
    };

    const issueBreakdown = scoreHumanSignal(practitionerIssue);
    const promoBreakdown = scoreHumanSignal(marketingBlog);

    expect(issueBreakdown.score).toBeGreaterThan(0.85);
    expect(promoBreakdown.score).toBeLessThan(0.25);

    const ranked = rankByHumanSignal([marketingBlog, practitionerIssue]);
    expect(ranked[0]?.id).toBe("gh-issue-1");
  });
});
