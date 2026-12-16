import { z } from "zod";
import {
  extractDomain,
  makeDefaultScores,
  type ConnectorContext,
  type ConnectorResult,
  type ConnectorSearchParams,
  type PlatformConnector,
} from "./base.js";
import type { EvidenceItem } from "../types/schema.js";

const HnHitSchema = z.object({
  objectID: z.string(),
  title: z.string().nullable().optional(),
  story_title: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  story_url: z.string().nullable().optional(),
  story_text: z.string().nullable().optional(),
  comment_text: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  points: z.number().nullable().optional(),
  num_comments: z.number().nullable().optional(),
  created_at: z.string().optional(),
  story_id: z.number().nullable().optional(),
});

const HnResponseSchema = z.object({
  hits: z.array(HnHitSchema).default([]),
});

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export class HackerNewsConnector implements PlatformConnector {
  readonly platform = "hackernews" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const encoded = encodeURIComponent(params.query);
    const perBucket = Math.max(2, Math.ceil(params.maxResults / 2));

    let numericFilter = "";
    if (params.freshnessDays) {
      const cutoffSec = Math.floor(
        (Date.now() - params.freshnessDays * 86_400_000) / 1000,
      );
      numericFilter = `&numericFilters=created_at_i>${cutoffSec}`;
    }

    const storiesUrl = `https://hn.algolia.com/api/v1/search?query=${encoded}&tags=story&hitsPerPage=${perBucket}${numericFilter}`;
    const commentsUrl = `https://hn.algolia.com/api/v1/search?query=${encoded}&tags=comment&hitsPerPage=${perBucket}${numericFilter}`;

    const [storiesRes, commentsRes] = await Promise.allSettled([
      ctx.http.fetchJson<unknown>(storiesUrl, { signal: ctx.signal }),
      ctx.http.fetchJson<unknown>(commentsUrl, { signal: ctx.signal }),
    ]);

    if (storiesRes.status === "rejected" && commentsRes.status === "rejected") {
      throw storiesRes.reason;
    }

    const items: EvidenceItem[] = [];

    if (storiesRes.status === "fulfilled") {
      const parsed = HnResponseSchema.safeParse(storiesRes.value.data);
      if (parsed.success) {
        for (const hit of parsed.data.hits) {
          const discussionUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
          const targetUrl =
            hit.url && /^https?:\/\//i.test(hit.url) ? hit.url : discussionUrl;
          const title = hit.title ?? "Hacker News Story";
          const snippet = hit.story_text
            ? stripHtmlTags(hit.story_text).slice(0, 700)
            : `${title} (${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments on HN).`;

          items.push({
            id: `hn-story-${hit.objectID}`,
            platform: "hackernews",
            sourceType: "community_post",
            title,
            url: discussionUrl,
            canonicalUrl: discussionUrl,
            domain: extractDomain(discussionUrl),
            author: hit.author ?? undefined,
            publishedAt: hit.created_at,
            snippet,
            engagement: {
              score: hit.points ?? 0,
              comments: hit.num_comments ?? 0,
            },
            scores: makeDefaultScores({
              authority: 0.72,
              humanSignal: 0.8,
            }),
            metadata: {
              linkedUrl: targetUrl,
              hnType: "story",
            },
            duplicateCount: 0,
          });
        }
      }
    }

    if (commentsRes.status === "fulfilled") {
      const parsed = HnResponseSchema.safeParse(commentsRes.value.data);
      if (parsed.success) {
        for (const hit of parsed.data.hits) {
          if (!hit.comment_text) continue;
          const commentUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
          const cleanText = stripHtmlTags(hit.comment_text).slice(0, 800);
          items.push({
            id: `hn-comment-${hit.objectID}`,
            platform: "hackernews",
            sourceType: "community_post",
            title: hit.story_title
              ? `HN Comment on: ${hit.story_title}`
              : "Hacker News Comment",
            url: commentUrl,
            canonicalUrl: commentUrl,
            domain: extractDomain(commentUrl),
            author: hit.author ?? undefined,
            publishedAt: hit.created_at,
            snippet: cleanText,
            engagement: {
              score: hit.points ?? 0,
            },
            scores: makeDefaultScores({
              authority: 0.68,
              humanSignal: 0.85,
            }),
            metadata: {
              hnType: "comment",
              storyId: hit.story_id ?? null,
            },
            duplicateCount: 0,
          });
        }
      }
    }

    return {
      items: items.slice(0, params.maxResults),
      status:
        storiesRes.status === "rejected" || commentsRes.status === "rejected"
          ? "degraded"
          : "ok",
    };
  }
}
