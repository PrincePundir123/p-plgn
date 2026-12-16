import type { EvidenceItem } from "../types/schema.js";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "ref",
  "ref_src",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "si",
  "feature",
  "source",
]);

const CONTENT_FARM_DOMAINS = new Set([
  "medium-seo-farm.example.com",
  "top10devtools.example.com",
  "bestaiapps.example.com",
  "techradar-clone.example.com",
  "buzzfeed.com",
  "ehow.com",
  "wikihow.com",
  "quora.com",
  "pinterest.com",
  "slideshare.net",
  "geeksforgeeks.org",
  "w3schools.com",
  "javatpoint.com",
  "tutorialspoint.com",
]);

const CLICKBAIT_SUPERLATIVE_RE =
  /\b(10x|mind[- ]?blowing|game[- ]?changer|revolutionary|ultimate guide|you won't believe|shocking|best ever|top \d+ reasons|destroy|insane|secret trick|guaranteed|must[- ]?have|number \d+ will)\b/gi;

const AFFILIATE_PROMO_RE =
  /\b(use code|promo code|affiliate link|sponsored post|sign up today|free trial|limited time offer|click here to buy|partner link|coupon)\b/gi;

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);

    // Normalize youtu.be/<id> -> youtube.com/watch?v=<id>
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be" && parsed.pathname.length > 1) {
      const videoId = parsed.pathname.slice(1).split("/")[0] ?? "";
      if (videoId) {
        return `https://www.youtube.com/watch?v=${videoId}`;
      }
    }

    // Normalize mobile & old reddit subdomains
    if (host === "m.youtube.com" || host === "music.youtube.com") {
      parsed.hostname = "www.youtube.com";
    } else if (host === "old.reddit.com" || host === "np.reddit.com" || host === "m.reddit.com") {
      parsed.hostname = "www.reddit.com";
    } else if (host.startsWith("m.") && host.split(".").length >= 3) {
      parsed.hostname = host.slice(2);
    } else if (host.startsWith("mobile.") && host.split(".").length >= 3) {
      parsed.hostname = host.slice(7);
    }

    // Strip tracking params
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) {
        parsed.searchParams.delete(key);
      }
    }

    // Normalize trailing slash on non-root paths
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    parsed.hash = "";
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function extractRootDomain(domainOrUrl: string): string {
  let host = domainOrUrl.toLowerCase();
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      // keep raw
    }
  }
  host = host.replace(/^www\./, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;

  // Handle common two-part public suffixes like co.uk, com.au, org.uk
  const lastTwo = parts.slice(-2).join(".");
  if (
    lastTwo === "co.uk" ||
    lastTwo === "org.uk" ||
    lastTwo === "com.au" ||
    lastTwo === "co.jp"
  ) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

export function buildTokenShingles(text: string, k = 3): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return new Set();
  if (tokens.length <= k) return new Set([tokens.join(" ")]);

  const shingles = new Set<string>();
  for (let i = 0; i <= tokens.length - k; i += 1) {
    shingles.add(tokens.slice(i, i + k).join(" "));
  }
  return shingles;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;

  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function computeFreshnessScore(
  publishedAt: string | undefined,
  halfLifeDays = 270,
  nowMs = Date.now(),
): number {
  if (!publishedAt) return 0.35;
  const parsed = Date.parse(publishedAt);
  if (Number.isNaN(parsed)) return 0.35;

  const ageDays = Math.max(0, (nowMs - parsed) / 86_400_000);
  const score = Math.exp((-Math.LN2 * ageDays) / Math.max(1, halfLifeDays));
  return Number(Math.max(0.05, Math.min(1, score)).toFixed(4));
}

export function computeSpamRisk(item: EvidenceItem): number {
  let risk = 0;
  const rootDomain = extractRootDomain(item.domain);
  const fullDomain = item.domain.toLowerCase().replace(/^www\./, "");

  if (
    CONTENT_FARM_DOMAINS.has(fullDomain) ||
    CONTENT_FARM_DOMAINS.has(rootDomain)
  ) {
    risk += 0.55;
  }

  // Domain pattern heuristics for SEO slop
  if (
    /^(best|top\d+|ultimate|cheap|free-?download|ai-?tools-?list)/i.test(
      rootDomain,
    )
  ) {
    risk += 0.35;
  }

  const combinedText = `${item.title} ${item.snippet}`;
  const clickbaitMatches = combinedText.match(CLICKBAIT_SUPERLATIVE_RE) ?? [];
  risk += Math.min(0.4, clickbaitMatches.length * 0.14);

  const promoMatches = combinedText.match(AFFILIATE_PROMO_RE) ?? [];
  risk += Math.min(0.45, promoMatches.length * 0.22);

  // Listicle title pattern like "Top 15 Best X Tools in 2026"
  if (/^\s*(top\s+\d+|best\s+\d+|\d+\s+best)\b/i.test(item.title)) {
    risk += 0.25;
  }

  // Missing date & author penalty for generic web articles
  if (item.sourceType === "article") {
    if (!item.publishedAt) risk += 0.12;
    if (!item.author) risk += 0.08;
  }

  // Primary code/issues/qa have lower baseline spam risk
  if (
    item.sourceType === "primary_code" ||
    item.sourceType === "issue_thread" ||
    item.sourceType === "qa_answer"
  ) {
    risk = Math.max(0, risk - 0.15);
  }

  return Number(Math.max(0, Math.min(1, risk)).toFixed(4));
}

export interface FilterOptions {
  jaccardThreshold?: number;
  maxSpamRisk?: number;
  halfLifeDays?: number;
  nowMs?: number;
}

export interface FilterResult {
  items: EvidenceItem[];
  removedDuplicates: number;
  removedSpam: number;
}

export function preFilterEvidence(
  rawItems: EvidenceItem[],
  options: FilterOptions = {},
): FilterResult {
  const jaccardThreshold = options.jaccardThreshold ?? 0.82;
  const maxSpamRisk = options.maxSpamRisk ?? 0.68;
  const halfLifeDays = options.halfLifeDays ?? 270;
  const nowMs = options.nowMs ?? Date.now();

  let removedSpam = 0;
  const scored: EvidenceItem[] = [];

  for (const item of rawItems) {
    const canonicalUrl = normalizeUrl(item.url);
    const spamRisk = computeSpamRisk(item);
    if (spamRisk >= maxSpamRisk) {
      removedSpam += 1;
      continue;
    }

    const freshness = computeFreshnessScore(
      item.publishedAt,
      halfLifeDays,
      nowMs,
    );

    scored.push({
      ...item,
      canonicalUrl,
      scores: {
        ...item.scores,
        freshness,
        spamRisk,
      },
    });
  }

  // Sort highest authority first so canonical winner is preserved during deduplication
  scored.sort((a, b) => {
    const scoreA = a.scores.authority * 0.6 + a.scores.freshness * 0.4;
    const scoreB = b.scores.authority * 0.6 + b.scores.freshness * 0.4;
    return scoreB - scoreA;
  });

  const kept: EvidenceItem[] = [];
  const keptShingles: Array<Set<string>> = [];
  const urlMap = new Map<string, number>();
  let removedDuplicates = 0;

  for (const item of scored) {
    const existingByUrl = urlMap.get(item.canonicalUrl);
    if (existingByUrl !== undefined) {
      const target = kept[existingByUrl];
      if (target) {
        target.duplicateCount += 1;
      }
      removedDuplicates += 1;
      continue;
    }

    const shingles = buildTokenShingles(`${item.title} ${item.snippet}`);
    let matchedIndex = -1;
    for (let i = 0; i < keptShingles.length; i += 1) {
      const existingShingles = keptShingles[i];
      if (
        existingShingles &&
        jaccardSimilarity(shingles, existingShingles) >= jaccardThreshold
      ) {
        matchedIndex = i;
        break;
      }
    }

    if (matchedIndex !== -1) {
      const target = kept[matchedIndex];
      if (target) {
        target.duplicateCount += 1;
      }
      removedDuplicates += 1;
      continue;
    }

    urlMap.set(item.canonicalUrl, kept.length);
    kept.push({ ...item });
    keptShingles.push(shingles);
  }

  return {
    items: kept,
    removedDuplicates,
    removedSpam,
  };
}
