import type { EvidenceItem, SourceType } from "../types/schema.js";

const FIRST_HAND_RE =
  /\b(in production|we migrated|we switched|switched from|our team|we hit|repro|reproduction|stack trace|benchmark|measured|profiling|latency|p99|p95|memory leak|workaround|after upgrading|upgraded to|on linux|on windows|docker compose|my experience)\b/gi;

const CODE_OR_TECH_MARKER_RE =
  /(`[^`]+`|```|error:|exception:|enoent|econnrefused|segfault|v\d+\.\d+(\.\d+)?|\b\d+(\.\d+)?\s*(ms|mb|gb|kb|rps|req\/s|%)\b)/gi;

const DISSENT_PUSHBACK_RE =
  /\b(however|caveat|actually|disagree|not true|misleading|regression|broken|breaks|deprecated|stopped working|overhyped|watch out|pitfall|gotcha|downside|drawback|tradeoff|trade-off)\b/gi;

const PROMO_BUZZWORD_RE =
  /\b(game[- ]?changer|revolutionary|seamless|unlock the power|supercharge|next[- ]?gen|cutting[- ]?edge|10x your|elevate your|sign up today|book a demo|enterprise[- ]?grade solution|best[- ]?in[- ]?class)\b/gi;

const SOURCE_TYPE_BASE: Record<SourceType, number> = {
  primary_code: 0.72,
  issue_thread: 0.78,
  video_transcript: 0.74,
  qa_answer: 0.76,
  community_post: 0.62,
  official_doc: 0.48,
  article: 0.35,
};

export interface HumanSignalBreakdown {
  score: number;
  firstHandBonus: number;
  discussionDepthBonus: number;
  sourceTypeBase: number;
  promoPenalty: number;
}

export function scoreHumanSignal(item: EvidenceItem): HumanSignalBreakdown {
  const text = `${item.title}\n${item.snippet}\n${item.fullText ?? ""}`;

  const sourceTypeBase = SOURCE_TYPE_BASE[item.sourceType];

  // 1. First-hand practitioner evidence
  const firstHandMatches = text.match(FIRST_HAND_RE) ?? [];
  const techMatches = text.match(CODE_OR_TECH_MARKER_RE) ?? [];
  const firstHandBonus = Math.min(
    0.25,
    firstHandMatches.length * 0.06 + techMatches.length * 0.04,
  );

  // 2. Discussion depth & peer pushback
  const comments = item.engagement.comments ?? 0;
  const upvotes = Math.max(1, item.engagement.score ?? 1);
  const commentRatio = comments / upvotes;

  let discussionDepthBonus = 0;
  if (comments >= 10) discussionDepthBonus += 0.06;
  if (comments >= 40) discussionDepthBonus += 0.04;
  if (commentRatio >= 0.35 && comments >= 5) discussionDepthBonus += 0.05;
  if (item.engagement.accepted) discussionDepthBonus += 0.08;

  const dissentMatches = text.match(DISSENT_PUSHBACK_RE) ?? [];
  discussionDepthBonus += Math.min(0.1, dissentMatches.length * 0.035);
  discussionDepthBonus = Math.min(0.22, discussionDepthBonus);

  // 3. Promo / marketing / SEO penalty
  const promoMatches = text.match(PROMO_BUZZWORD_RE) ?? [];
  const promoPenalty = Math.min(
    0.45,
    promoMatches.length * 0.1 + item.scores.spamRisk * 0.4,
  );

  const rawScore =
    sourceTypeBase + firstHandBonus + discussionDepthBonus - promoPenalty;
  const clamped = Number(Math.max(0, Math.min(1, rawScore)).toFixed(4));

  return {
    score: clamped,
    firstHandBonus: Number(firstHandBonus.toFixed(4)),
    discussionDepthBonus: Number(discussionDepthBonus.toFixed(4)),
    sourceTypeBase,
    promoPenalty: Number(promoPenalty.toFixed(4)),
  };
}

export function rankByHumanSignal(items: EvidenceItem[]): EvidenceItem[] {
  return items
    .map((item) => {
      const breakdown = scoreHumanSignal(item);
      return {
        ...item,
        scores: {
          ...item.scores,
          humanSignal: breakdown.score,
        },
      };
    })
    .sort((a, b) => {
      const compositeA =
        a.scores.humanSignal * 0.5 +
        a.scores.authority * 0.25 +
        a.scores.freshness * 0.15 +
        a.scores.relevance * 0.1 -
        a.scores.spamRisk * 0.3;
      const compositeB =
        b.scores.humanSignal * 0.5 +
        b.scores.authority * 0.25 +
        b.scores.freshness * 0.15 +
        b.scores.relevance * 0.1 -
        b.scores.spamRisk * 0.3;
      return compositeB - compositeA;
    });
}
