import { describe, expect, it } from "vitest";
import {
  computeFreshnessScore,
  computeSpamRisk,
  normalizeUrl,
  preFilterEvidence,
} from "../../src/core/filter.js";
import type { EvidenceItem } from "../../src/types/schema.js";

function makeItem(overrides: Partial<EvidenceItem> = {}): EvidenceItem {
  return {
    id: overrides.id ?? "item-1",
    platform: overrides.platform ?? "web",
    sourceType: overrides.sourceType ?? "article",
    title: overrides.title ?? "PostgreSQL connection pooling in production",
    url: overrides.url ?? "https://engineering.example.com/pg-pool",
    canonicalUrl:
      overrides.canonicalUrl ?? "https://engineering.example.com/pg-pool",
    domain: overrides.domain ?? "engineering.example.com",
    author: overrides.author ?? "alice",
    publishedAt: overrides.publishedAt ?? "2026-11-15T00:00:00Z",
    snippet:
      overrides.snippet ??
      "Measured PgBouncer transaction pooling reducing p99 latency from 45ms to 8ms under 2k RPS.",
    fullText: overrides.fullText,
    engagement: overrides.engagement ?? {},
    scores: overrides.scores ?? {
      freshness: 0.8,
      humanSignal: 0.7,
      authority: 0.8,
      spamRisk: 0.1,
      relevance: 0.8,
    },
    metadata: overrides.metadata ?? {},
    duplicateCount: overrides.duplicateCount ?? 0,
  };
}

describe("Pre-Filter, URL Normalizer & Deduplicator", () => {
  it("normalizes UTM tracking params, youtu.be links, and mobile/old reddit hosts", () => {
    expect(
      normalizeUrl(
        "https://example.com/post/?utm_source=twitter&utm_medium=social&ref=hn&id=42",
      ),
    ).toBe("https://example.com/post?id=42");

    expect(normalizeUrl("https://youtu.be/dQw4w9WgXcQ?si=xyz123")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );

    expect(
      normalizeUrl("https://old.reddit.com/r/rust/comments/abc/test/"),
    ).toBe("https://www.reddit.com/r/rust/comments/abc/test");
  });

  it("deduplicates near-identical items via Jaccard shingles and preserves highest-authority canonical source", () => {
    const highAuth = makeItem({
      id: "high",
      url: "https://docs.postgres.org/pooling",
      domain: "docs.postgres.org",
      sourceType: "official_doc",
      scores: { freshness: 0.9, humanSignal: 0.6, authority: 0.95, spamRisk: 0, relevance: 0.9 },
    });
    const mirror = makeItem({
      id: "mirror",
      url: "https://repost-blog.example.org/pooling-copy",
      domain: "repost-blog.example.org",
      sourceType: "article",
      scores: { freshness: 0.9, humanSignal: 0.5, authority: 0.4, spamRisk: 0.1, relevance: 0.8 },
    });

    const res = preFilterEvidence([mirror, highAuth]);
    expect(res.items.length).toBe(1);
    expect(res.items[0]?.id).toBe("high");
    expect(res.items[0]?.duplicateCount).toBe(1);
    expect(res.removedDuplicates).toBe(1);
  });

  it("filters out SEO slop and affiliate listicles", () => {
    const seoSlop = makeItem({
      id: "slop",
      domain: "bestaiapps.example.com",
      url: "https://bestaiapps.example.com/top-10-tools",
      title: "Top 10 Best Revolutionary Game-Changer AI Tools in 2026!",
      snippet:
        "Use code SAVE20 with our affiliate link! Sign up today for this mind-blowing ultimate guide!",
      author: undefined,
      publishedAt: undefined,
    });
    const realPost = makeItem({ id: "real" });

    expect(computeSpamRisk(seoSlop)).toBeGreaterThanOrEqual(0.68);
    const res = preFilterEvidence([seoSlop, realPost]);
    expect(res.removedSpam).toBe(1);
    expect(res.items.map((i) => i.id)).toEqual(["real"]);
  });

  it("applies exponential freshness decay by age", () => {
    const now = Date.parse("2026-12-16T00:00:00Z");
    const fresh = computeFreshnessScore("2026-12-10T00:00:00Z", 180, now);
    const halfLife = computeFreshnessScore("2026-06-19T00:00:00Z", 180, now);
    const old = computeFreshnessScore("2022-01-01T00:00:00Z", 180, now);

    expect(fresh).toBeGreaterThan(0.95);
    expect(halfLife).toBeGreaterThan(0.45);
    expect(halfLife).toBeLessThan(0.55);
    expect(old).toBeLessThan(0.1);
  });
});
