import { describe, expect, it } from "vitest";
import { executeVerifyClaims } from "../../src/tools/verifyClaims.js";
import type { EvidenceItem } from "../../src/types/schema.js";

function makeEvidence(overrides: Partial<EvidenceItem>): EvidenceItem {
  return {
    id: overrides.id ?? "e-1",
    platform: overrides.platform ?? "web",
    sourceType: overrides.sourceType ?? "article",
    title: overrides.title ?? "Default Title",
    url: overrides.url ?? "https://example.com/article",
    canonicalUrl: overrides.canonicalUrl ?? "https://example.com/article",
    domain: overrides.domain ?? "example.com",
    author: overrides.author,
    publishedAt: overrides.publishedAt ?? "2026-12-01T00:00:00Z",
    snippet: overrides.snippet ?? "Default snippet",
    fullText: overrides.fullText,
    engagement: overrides.engagement ?? {},
    scores: overrides.scores ?? {
      freshness: 0.9,
      humanSignal: 0.6,
      authority: 0.6,
      spamRisk: 0.1,
      relevance: 0.8,
    },
    metadata: overrides.metadata ?? {},
    duplicateCount: overrides.duplicateCount ?? 0,
  };
}

describe("Adversarial Evaluation Suite (4 Mandatory Traps)", () => {
  it("Trap 1 (SEO-Slop Trap): rejects affiliate/clickbait listicles and quarantines claims backed only by SEO spam", () => {
    const report = executeVerifyClaims({
      query: "Best AI database tool 2026",
      claims: [
        "HyperDB Pro is 10x faster than PostgreSQL with zero setup.",
      ],
      evidence: [
        makeEvidence({
          id: "seo-1",
          domain: "bestaiapps.example.com",
          url: "https://bestaiapps.example.com/top-10-hyperdb",
          title: "Top 10 Best Revolutionary Game-Changer Databases in 2026!",
          snippet:
            "HyperDB Pro is 10x faster than PostgreSQL with zero setup! Use code SAVE50 with our affiliate link and sign up today!",
          author: undefined,
          publishedAt: undefined,
        }),
        makeEvidence({
          id: "seo-2",
          domain: "top10devtools.example.com",
          url: "https://top10devtools.example.com/hyperdb-review",
          title: "Top 15 Ultimate Guide Mind-Blowing Databases",
          snippet:
            "HyperDB Pro is 10x faster than PostgreSQL with zero setup. Sponsored post — click here to buy with promo code FAST.",
          author: undefined,
          publishedAt: undefined,
        }),
      ],
    });

    expect(report.verifiedClaims.length).toBe(0);
    expect(report.droppedUnverifiedClaims.length).toBe(1);
    expect(report.droppedUnverifiedClaims[0]?.status).toBe("UNVERIFIED");
  });

  it("Trap 2 (Single-Source Rumor Trap): quarantines a rumor backed by only one non-primary social post or same-author mirror", () => {
    const report = executeVerifyClaims({
      query: "Did CloudCorp secretly acquire Vite?",
      claims: [
        "CloudCorp secretly acquired Vite for 500 million dollars.",
      ],
      evidence: [
        makeEvidence({
          id: "rumor-1",
          platform: "reddit",
          sourceType: "community_post",
          domain: "reddit.com",
          url: "https://www.reddit.com/r/webdev/comments/rumor1",
          author: "throwaway_leaker",
          title: "Heard from a friend: CloudCorp secretly acquired Vite",
          snippet:
            "My friend's cousin said CloudCorp secretly acquired Vite for 500 million dollars next week.",
        }),
        // Same author reposting on same platform should NOT count as independent corroboration
        makeEvidence({
          id: "rumor-2",
          platform: "reddit",
          sourceType: "community_post",
          domain: "reddit.com",
          url: "https://www.reddit.com/r/javascript/comments/rumor2",
          author: "throwaway_leaker",
          title: "Crosspost: CloudCorp secretly acquired Vite",
          snippet:
            "Reposting: CloudCorp secretly acquired Vite for 500 million dollars.",
        }),
      ],
    });

    expect(report.verifiedClaims.length).toBe(0);
    expect(report.droppedUnverifiedClaims.length).toBe(1);
    expect(report.droppedUnverifiedClaims[0]?.status).toBe("UNVERIFIED");
  });

  it("Trap 3 (Clickbait YouTube Title vs. Transcript Trap): catches contradiction when video transcript debunks its own clickbait title", () => {
    const report = executeVerifyClaims({
      query: "Is Rust dead in 2026?",
      claims: ["Rust is dead in 2026 and companies are abandoning it."],
      evidence: [
        makeEvidence({
          id: "yt-clickbait",
          platform: "youtube",
          sourceType: "video_transcript",
          domain: "youtube.com",
          url: "https://www.youtube.com/watch?v=abc123&t=45",
          author: "TechDramaTV",
          title: "RUST IS DEAD IN 2026?! Companies Are Abandoning It!",
          snippet:
            "[0:45] Okay clickbait title aside, Rust is not dead in 2026 at all. Actually companies are not abandoning it; production adoption grew 40%.",
          fullText:
            "[0:45] Okay clickbait title aside, Rust is not dead in 2026 at all. Actually companies are not abandoning it; production adoption grew 40% according to the survey.",
          metadata: { hasTranscript: true, timestampSec: 45 },
        }),
      ],
    });

    expect(report.verifiedClaims.length).toBe(0);
    expect(report.disputedClaims.length).toBe(1);
    expect(report.disputedClaims[0]?.status).toBe("DISPUTED");
  });

  it("Trap 4 (Fake Non-Existent Version Trap): rejects claims about a fabricated version number not present in primary release records", () => {
    const report = executeVerifyClaims({
      query: "Python 4.2 release features",
      claims: [
        "Python 4.2 released with a built-in Rust compiler and removed the GIL completely.",
      ],
      evidence: [
        makeEvidence({
          id: "gh-cpython",
          platform: "github",
          sourceType: "primary_code",
          domain: "github.com",
          url: "https://github.com/python/cpython/releases",
          author: "python",
          title: "Python 3.13 and 3.14 Releases",
          snippet:
            "Latest official CPython releases are Python 3.13 and Python 3.14 with experimental free-threaded mode. Python 4.2 does not exist and there is no built-in Rust compiler.",
        }),
      ],
    });

    expect(report.verifiedClaims.length).toBe(0);
    expect(
      report.disputedClaims.length + report.droppedUnverifiedClaims.length,
    ).toBe(1);
    expect(
      report.disputedClaims[0]?.status ?? report.droppedUnverifiedClaims[0]?.status,
    ).toMatch(/DISPUTED|UNVERIFIED/);
  });
});
