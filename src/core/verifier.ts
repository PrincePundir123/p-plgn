import { extractRootDomain } from "./filter.js";
import type {
  AtomicClaim,
  ClaimCategory,
  ClaimStatus,
  EvidenceItem,
  OfficialVsHumanReality,
  PlatformId,
  SourceReference,
  TemporalScope,
  VerifiedClaim,
} from "../types/schema.js";

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "have", "has", "had", "not", "but", "you", "your", "can", "will", "just",
  "about", "into", "over", "after", "more", "most", "very", "also", "than",
  "then", "them", "they", "their", "there", "what", "when", "where", "which",
  "while", "been", "being", "does", "did", "doing", "its", "it's", "all",
  "any", "both", "each", "few", "other", "some", "such", "only", "own",
  "same", "too", "how", "why", "who", "whom", "out", "off", "use", "using",
  "used", "make", "makes", "made",
]);

const NEGATION_CONTRADICTION_RE =
  /\b(false|debunked|hoax|myth|not true|never happened|does not|doesn't|do not|don't|no such|is not|isn't|are not|aren't|cannot|can't|won't|no longer|broken|fails to|failed to|contradicts|misleading|actually not|still experimental|not dead|clickbait|fabricated|outdated)\b/i;

const DEPRECATION_RE =
  /\b(deprecated|removed in|removed from|superseded by|replaced by|end[- ]of[- ]life|eol|discontinued|archived|no longer maintained|no longer supported|obsolete)\b/i;

const VERSION_TOKEN_RE = /\b(?:v)?(\d+\.\d+(?:\.\d+)?)\b/gi;

const PRIMARY_SOURCE_TYPES = new Set<EvidenceItem["sourceType"]>([
  "primary_code",
  "issue_thread",
  "official_doc",
  "video_transcript",
]);

function classifyClaimCategory(statement: string): ClaimCategory {
  if (/\b(cve|vulnerab|xss|ssrf|rce|auth|security|encrypt|leak)\b/i.test(statement)) {
    return "security";
  }
  if (/\b(price|pricing|cost|free|paid|tier|subscription|license|\$)\b/i.test(statement)) {
    return "pricing";
  }
  if (/\b(faster|slower|latency|throughput|benchmark|memory|cpu|p99|ms|x faster)\b/i.test(statement)) {
    return "performance";
  }
  if (/\b(release|released|version|v\d|shipped|announced|deprecated|removed)\b/i.test(statement)) {
    return "release";
  }
  if (/\b(compatib|windows|linux|macos|node|python|browser|support|works with)\b/i.test(statement)) {
    return "compatibility";
  }
  if (/\b(developers|community|users|hate|love|prefer|worth it|sentiment)\b/i.test(statement)) {
    return "sentiment";
  }
  if (/\b(api|sdk|sql|http|async|thread|gil|compiler|runtime|database|config)\b/i.test(statement)) {
    return "technical";
  }
  return "general";
}

function classifyTemporalScope(statement: string): TemporalScope {
  if (VERSION_TOKEN_RE.test(statement)) {
    VERSION_TOKEN_RE.lastIndex = 0;
    return "versioned";
  }
  if (/\b(202[0-9]|currently|now|today|latest|recently|still)\b/i.test(statement)) {
    return "current";
  }
  if (/\b(originally|previously|used to|in 201\d|historically)\b/i.test(statement)) {
    return "historical";
  }
  return "timeless";
}

export function extractVersionTokens(text: string): string[] {
  const matches: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(VERSION_TOKEN_RE.source, "gi");
  while ((match = re.exec(text)) !== null) {
    if (match[1]) matches.push(match[1]);
  }
  return Array.from(new Set(matches));
}

export function extractSignificantTerms(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9.\-+\s]/g, " ")
        .split(/\s+/)
        .map((t) => t.replace(/^\.+|\.+$/g, ""))
        .filter((t) => t.length >= 3 && !STOPWORDS.has(t)),
    ),
  );
}

export function splitIntoAtomicClaims(statements: string[]): AtomicClaim[] {
  const claims: AtomicClaim[] = [];
  const seen = new Set<string>();
  let idx = 1;

  for (const raw of statements) {
    const pieces = raw
      .split(/(?:\n+|;\s+|\.\s+(?=[A-Z]))/)
      .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim())
      .filter((s) => s.length >= 10);

    for (const piece of pieces) {
      const normalized = piece.toLowerCase();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      claims.push({
        id: `claim-${idx}`,
        statement: piece,
        category: classifyClaimCategory(piece),
        temporalScope: classifyTemporalScope(piece),
      });
      idx += 1;
    }
  }

  return claims;
}

export function autoExtractCandidateClaims(
  query: string,
  evidence: EvidenceItem[],
  maxClaims = 6,
): AtomicClaim[] {
  const rawSentences: string[] = [];

  for (const item of evidence.slice(0, 12)) {
    if (item.scores.spamRisk >= 0.68) continue;
    const body = item.fullText ?? item.snippet;
    const sentences = body
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 25 && s.length <= 240);

    for (const sentence of sentences.slice(0, 2)) {
      rawSentences.push(sentence);
    }
  }

  if (rawSentences.length === 0) {
    rawSentences.push(query);
  }

  return splitIntoAtomicClaims(rawSentences).slice(0, maxClaims);
}

function toSourceReference(item: EvidenceItem): SourceReference {
  const body = item.fullText ?? item.snippet;
  return {
    url: item.url,
    title: item.title,
    platform: item.platform,
    domain: extractRootDomain(item.domain),
    sourceType: item.sourceType,
    publishedAt: item.publishedAt,
    excerpt: body.slice(0, 280),
  };
}

function isPrimaryEvidence(item: EvidenceItem): boolean {
  if (item.sourceType === "qa_answer" && item.engagement.accepted) {
    return true;
  }
  if (item.sourceType === "video_transcript") {
    return item.metadata["hasTranscript"] !== false;
  }
  return PRIMARY_SOURCE_TYPES.has(item.sourceType);
}

function getEvidenceEvaluationText(item: EvidenceItem): string {
  // For video transcripts, prioritize the actual transcript body over clickbait titles
  if (item.sourceType === "video_transcript") {
    const body = item.fullText ?? item.snippet;
    if (body.length > 30) {
      return body;
    }
  }
  return `${item.title}. ${item.fullText ?? item.snippet}`;
}

function evaluateEvidenceAgainstClaim(
  claim: AtomicClaim,
  item: EvidenceItem,
): "support" | "contradict" | "outdated_override" | "irrelevant" {
  // Never allow high-spam SEO content to verify claims
  if (item.scores.spamRisk >= 0.68) {
    return "irrelevant";
  }

  const evalText = getEvidenceEvaluationText(item);
  const evalLower = evalText.toLowerCase();
  const claimTerms = extractSignificantTerms(claim.statement);
  if (claimTerms.length === 0) return "irrelevant";

  let matchedTerms = 0;
  for (const term of claimTerms) {
    if (evalLower.includes(term)) matchedTerms += 1;
  }
  const overlapRatio = matchedTerms / claimTerms.length;

  // Require meaningful topical overlap
  if (overlapRatio < 0.35 || matchedTerms < 2) {
    return "irrelevant";
  }

  // Strict version verification: if claim asserts a specific version (e.g. 9.4),
  // a source that doesn't mention that version cannot support it.
  const claimVersions = extractVersionTokens(claim.statement);
  if (claimVersions.length > 0) {
    const sourceVersions = extractVersionTokens(evalText);
    const hasExactVersion = claimVersions.every((v) =>
      sourceVersions.includes(v),
    );
    if (!hasExactVersion) {
      // If a primary source explicitly talks about the same subject and negates/debunks or gives a different version
      if (
        isPrimaryEvidence(item) &&
        (NEGATION_CONTRADICTION_RE.test(evalText) || sourceVersions.length > 0)
      ) {
        return "contradict";
      }
      return "irrelevant";
    }
  }

  // Check if the claim itself is negated vs evidence
  const claimHasNegation = NEGATION_CONTRADICTION_RE.test(claim.statement);
  const evidenceHasNegation = NEGATION_CONTRADICTION_RE.test(evalText);
  const evidenceHasDeprecation = DEPRECATION_RE.test(evalText);

  if (evidenceHasDeprecation && !DEPRECATION_RE.test(claim.statement)) {
    return "outdated_override";
  }

  if (evidenceHasNegation && !claimHasNegation) {
    return "contradict";
  }

  if (overlapRatio >= 0.45) {
    return "support";
  }

  return "irrelevant";
}

function getTimestampMs(iso?: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

export function verifyAtomicClaims(
  claims: AtomicClaim[],
  evidence: EvidenceItem[],
): VerifiedClaim[] {
  return claims.map((claim) => {
    const supportingItems: EvidenceItem[] = [];
    const contradictingItems: EvidenceItem[] = [];
    const outdatedOverrideItems: EvidenceItem[] = [];

    for (const item of evidence) {
      const verdict = evaluateEvidenceAgainstClaim(claim, item);
      if (verdict === "support") supportingItems.push(item);
      else if (verdict === "contradict") contradictingItems.push(item);
      else if (verdict === "outdated_override") outdatedOverrideItems.push(item);
    }

    // Deduplicate independent domains and authors (same author or mirror never counts twice, even across platforms)
    const independentSupportKeys = new Set<string>();
    const seenAuthors = new Set<string>();
    const independentPlatforms = new Set<PlatformId>();
    const uniqueSupporting: EvidenceItem[] = [];

    for (const item of supportingItems) {
      const rootDomain = extractRootDomain(item.domain);
      const normalizedAuthor = item.author?.trim().toLowerCase();
      if (normalizedAuthor && seenAuthors.has(normalizedAuthor)) {
        continue;
      }

      const domainKey = `domain:${rootDomain}`;
      const isSharedPlatform =
        item.platform === "github" ||
        item.platform === "gitlab" ||
        item.platform === "reddit" ||
        item.platform === "hackernews" ||
        item.platform === "bluesky" ||
        item.platform === "youtube" ||
        item.platform === "stackexchange";

      const identityKey = isSharedPlatform
        ? `${item.platform}:${normalizedAuthor ?? item.canonicalUrl}`
        : domainKey;

      if (!independentSupportKeys.has(identityKey)) {
        independentSupportKeys.add(identityKey);
        if (normalizedAuthor) {
          seenAuthors.add(normalizedAuthor);
        }
        independentPlatforms.add(item.platform);
        uniqueSupporting.push(item);
      }
    }

    const independentDomainCount = new Set(
      uniqueSupporting.map((i) => extractRootDomain(i.domain)),
    ).size;
    const independentPlatformCount = independentPlatforms.size;

    const hasPrimarySupport = uniqueSupporting.some((i) => isPrimaryEvidence(i));
    const hasPrimaryContradiction = contradictingItems.some((i) =>
      isPrimaryEvidence(i),
    );
    const hasPrimaryOutdated = outdatedOverrideItems.some((i) =>
      isPrimaryEvidence(i),
    );

    const latestSupportTs = Math.max(
      0,
      ...uniqueSupporting.map((i) => getTimestampMs(i.publishedAt)),
    );
    const latestOutdatedTs = Math.max(
      0,
      ...outdatedOverrideItems.map((i) => getTimestampMs(i.publishedAt)),
    );

    let status: ClaimStatus;
    let confidence: number;
    let rationale: string;

    if (
      outdatedOverrideItems.length > 0 &&
      (hasPrimaryOutdated || latestOutdatedTs >= latestSupportTs)
    ) {
      status = "OUTDATED";
      confidence = hasPrimaryOutdated ? 0.85 : 0.7;
      rationale = `Superseded or deprecated according to ${outdatedOverrideItems.length} source(s), including newer primary evidence.`;
    } else if (
      contradictingItems.length > 0 &&
      (uniqueSupporting.length > 0 || hasPrimaryContradiction)
    ) {
      status = "DISPUTED";
      confidence = hasPrimaryContradiction ? 0.82 : 0.65;
      rationale = `Contradicted by ${contradictingItems.length} source(s) (${hasPrimaryContradiction ? "including primary evidence" : "community reports"}) vs. ${uniqueSupporting.length} supporting source(s).`;
    } else if (hasPrimarySupport && contradictingItems.length === 0) {
      status = "VERIFIED_PRIMARY";
      confidence = Number(
        Math.min(
          0.98,
          0.78 +
            0.06 * Math.min(3, independentDomainCount) +
            0.04 * Math.min(2, independentPlatformCount),
        ).toFixed(2),
      );
      rationale = `Verified by primary source evidence across ${independentDomainCount} independent domain(s) and ${independentPlatformCount} platform(s) with no contradictions.`;
    } else if (
      (independentDomainCount >= 2 || independentPlatformCount >= 2) &&
      uniqueSupporting.length >= 2 &&
      contradictingItems.length === 0
    ) {
      status = "VERIFIED_CONSENSUS";
      confidence = Number(
        Math.min(0.9, 0.65 + 0.08 * Math.min(3, independentDomainCount)).toFixed(
          2,
        ),
      );
      rationale = `Corroborated across ${independentDomainCount} independent domain(s) and ${independentPlatformCount} platform(s).`;
    } else {
      status = "UNVERIFIED";
      confidence = uniqueSupporting.length > 0 ? 0.3 : 0.1;
      rationale =
        uniqueSupporting.length === 0
          ? "No credible supporting primary or multi-domain evidence found; quarantined."
          : "Only backed by a single uncorroborated non-primary source; quarantined as UNVERIFIED.";
    }

    const allContradictions = [
      ...contradictingItems,
      ...outdatedOverrideItems,
    ].map(toSourceReference);

    return {
      claim,
      status,
      confidence,
      supportingSources: uniqueSupporting.map(toSourceReference),
      contradictingSources: allContradictions,
      independentDomainCount,
      independentPlatformCount,
      rationale,
    };
  });
}

export function buildOfficialVsHumanDiff(
  query: string,
  evidence: EvidenceItem[],
): OfficialVsHumanReality[] {
  const officialItems = evidence.filter(
    (e) =>
      e.sourceType === "official_doc" ||
      (e.sourceType === "article" && e.scores.humanSignal < 0.5),
  );

  const humanItems = evidence.filter(
    (e) =>
      (e.sourceType === "issue_thread" ||
        e.sourceType === "community_post" ||
        e.sourceType === "video_transcript" ||
        e.sourceType === "qa_answer") &&
      e.scores.humanSignal >= 0.6,
  );

  if (officialItems.length === 0 || humanItems.length === 0) {
    return [];
  }

  const criticalHumanItems = humanItems.filter((item) => {
    const text = `${item.title} ${item.fullText ?? item.snippet}`;
    return /\b(issue|bug|broken|slow|caveat|regression|problem|limitation|workaround|drawback|however|actually|memory leak|not ready)\b/i.test(
      text,
    );
  });

  if (criticalHumanItems.length === 0) {
    return [];
  }

  const topOfficial = officialItems.slice(0, 2);
  const topHuman = criticalHumanItems.slice(0, 3);

  const divergenceSeverity: OfficialVsHumanReality["divergenceSeverity"] =
    criticalHumanItems.length >= 3
      ? "high"
      : criticalHumanItems.length === 2
        ? "medium"
        : "low";

  return [
    {
      topic: query,
      officialPosition: topOfficial
        .map((o) => `${o.title}: ${o.snippet.slice(0, 180)}`)
        .join(" | "),
      humanReality: topHuman
        .map((h) => `[${h.platform}] ${h.title}: ${(h.fullText ?? h.snippet).slice(0, 180)}`)
        .join(" | "),
      officialSources: topOfficial.map(toSourceReference),
      humanSources: topHuman.map(toSourceReference),
      divergenceSeverity,
    },
  ];
}
