import type { PlatformId, ResearchIntent } from "../types/schema.js";

export interface PlatformWeight {
  platform: PlatformId;
  weight: number;
  maxResults: number;
}

export interface ResearchPlan {
  query: string;
  intent: ResearchIntent;
  subQueries: string[];
  platformWeights: PlatformWeight[];
  maxConcurrency: number;
  freshnessHalfLifeDays: number;
}

const TROUBLESHOOTING_RE =
  /\b(error|exception|bug|crash|fix|broken|failing|fail|timeout|segfault|not working|workaround|stack trace|enoent|econnrefused|memory leak|regression)\b/i;

const COMPARISON_RE =
  /\b(vs\.?|versus|compare|comparison|alternative|alternatives|better than|switch from|migrate from|migration|benchmark)\b/i;

const SENTIMENT_RE =
  /\b(worth it|opinion|opinions|review|reviews|experience|production|hate|love|hype|overrated|underrated|sentiment|thoughts on|anyone using|honest)\b/i;

const FACT_CHECK_RE =
  /\b(is it true|did .* (release|deprecate|drop|remove|add|ship|support|acquire|replace)|does .* support|fact check|verify|rumor|released|version \d|announced|deprecated|removed)\b/i;

const INTENT_WEIGHTS: Record<ResearchIntent, Record<PlatformId, number>> = {
  troubleshooting: {
    github: 1.0,
    stackexchange: 0.95,
    gitlab: 0.75,
    reddit: 0.7,
    hackernews: 0.65,
    web: 0.6,
    youtube: 0.45,
    bluesky: 0.4,
  },
  tool_comparison: {
    hackernews: 0.95,
    reddit: 0.9,
    github: 0.9,
    youtube: 0.75,
    web: 0.75,
    bluesky: 0.65,
    stackexchange: 0.6,
    gitlab: 0.55,
  },
  community_sentiment: {
    hackernews: 1.0,
    reddit: 0.95,
    bluesky: 0.85,
    youtube: 0.8,
    github: 0.7,
    web: 0.6,
    stackexchange: 0.45,
    gitlab: 0.4,
  },
  fact_check: {
    github: 0.95,
    web: 0.95,
    gitlab: 0.8,
    hackernews: 0.8,
    stackexchange: 0.75,
    youtube: 0.7,
    reddit: 0.65,
    bluesky: 0.65,
  },
  deep_research: {
    github: 0.9,
    hackernews: 0.9,
    web: 0.85,
    reddit: 0.85,
    stackexchange: 0.8,
    youtube: 0.75,
    gitlab: 0.7,
    bluesky: 0.65,
  },
};

const HALF_LIFE_BY_INTENT: Record<ResearchIntent, number> = {
  fact_check: 180,
  troubleshooting: 365,
  tool_comparison: 270,
  community_sentiment: 180,
  deep_research: 365,
};

export function classifyIntent(query: string): ResearchIntent {
  const normalized = query.trim();
  if (TROUBLESHOOTING_RE.test(normalized)) return "troubleshooting";
  if (COMPARISON_RE.test(normalized)) return "tool_comparison";
  if (SENTIMENT_RE.test(normalized)) return "community_sentiment";
  if (FACT_CHECK_RE.test(normalized)) return "fact_check";
  return "deep_research";
}

export function generateSubQueries(
  query: string,
  intent: ResearchIntent,
): string[] {
  const base = query.trim().replace(/\s+/g, " ");
  const subQueries = [base];

  switch (intent) {
    case "troubleshooting":
      subQueries.push(`${base} issue workaround fix`);
      break;
    case "tool_comparison":
      subQueries.push(`${base} production issues drawbacks`);
      break;
    case "community_sentiment":
      subQueries.push(`${base} real world experience problems`);
      break;
    case "fact_check":
      subQueries.push(`${base} official release changelog issue`);
      break;
    case "deep_research":
      subQueries.push(`${base} limitations caveats production`);
      break;
  }

  return Array.from(new Set(subQueries));
}

export function buildResearchPlan(
  query: string,
  requestedPlatforms?: PlatformId[],
  maxResultsPerPlatform = 8,
): ResearchPlan {
  const intent = classifyIntent(query);
  const subQueries = generateSubQueries(query, intent);
  const weightsMap = INTENT_WEIGHTS[intent];

  const allPlatforms: PlatformId[] = requestedPlatforms?.length
    ? Array.from(new Set(requestedPlatforms))
    : (Object.keys(weightsMap) as PlatformId[]);

  const platformWeights: PlatformWeight[] = allPlatforms
    .map((platform) => {
      const weight = weightsMap[platform];
      const scaledLimit = Math.max(
        2,
        Math.min(25, Math.round(maxResultsPerPlatform * (0.6 + 0.4 * weight))),
      );
      return {
        platform,
        weight,
        maxResults: scaledLimit,
      };
    })
    .sort((a, b) => b.weight - a.weight);

  return {
    query: query.trim(),
    intent,
    subQueries,
    platformWeights,
    maxConcurrency: Math.min(8, platformWeights.length),
    freshnessHalfLifeDays: HALF_LIFE_BY_INTENT[intent],
  };
}
