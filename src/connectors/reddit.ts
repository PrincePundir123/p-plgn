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

const RedditPostDataSchema = z.object({
  id: z.string(),
  title: z.string(),
  selftext: z.string().optional().default(""),
  permalink: z.string(),
  subreddit: z.string().optional(),
  author: z.string().optional(),
  score: z.number().default(0),
  num_comments: z.number().default(0),
  upvote_ratio: z.number().min(0).max(1).optional(),
  created_utc: z.number().optional(),
});

const RedditSearchResponseSchema = z.object({
  data: z
    .object({
      children: z
        .array(
          z.object({
            data: RedditPostDataSchema,
          }),
        )
        .default([]),
    })
    .optional(),
});

export class RedditConnector implements PlatformConnector {
  readonly platform = "reddit" as const;

  private async getOAuthToken(ctx: ConnectorContext): Promise<string | null> {
    if (!ctx.env.REDDIT_CLIENT_ID || !ctx.env.REDDIT_CLIENT_SECRET) {
      return null;
    }
    const cacheKey = "reddit:oauth_token";
    const cached = ctx.cache.get(cacheKey);
    if (typeof cached === "string") return cached;

    const creds = Buffer.from(
      `${ctx.env.REDDIT_CLIENT_ID}:${ctx.env.REDDIT_CLIENT_SECRET}`,
    ).toString("base64");

    const res = await ctx.http.fetchJson<{ access_token?: string; expires_in?: number }>(
      "https://www.reddit.com/api/v1/access_token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${creds}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": ctx.env.REDDIT_USER_AGENT,
        },
        body: "grant_type=client_credentials",
        signal: ctx.signal,
      },
    );

    if (res.data.access_token) {
      const ttlMs = Math.max(60_000, ((res.data.expires_in ?? 3600) - 60) * 1000);
      ctx.cache.set(cacheKey, res.data.access_token, ttlMs);
      return res.data.access_token;
    }
    return null;
  }

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const encoded = encodeURIComponent(params.query);
    const limit = Math.min(25, params.maxResults);
    const timeFilter =
      params.freshnessDays && params.freshnessDays <= 30
        ? "month"
        : params.freshnessDays && params.freshnessDays <= 365
          ? "year"
          : "all";

    let token: string | null = null;
    try {
      token = await this.getOAuthToken(ctx);
    } catch {
      token = null;
    }

    const baseHost = token ? "https://oauth.reddit.com" : "https://www.reddit.com";
    const url = `${baseHost}/search.json?q=${encoded}&sort=relevance&t=${timeFilter}&limit=${limit}&raw_json=1`;

    const headers: Record<string, string> = {
      "User-Agent": ctx.env.REDDIT_USER_AGENT,
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const res = await ctx.http.fetchJson<unknown>(url, {
      headers,
      signal: ctx.signal,
    });

    const parsed = RedditSearchResponseSchema.safeParse(res.data);
    if (!parsed.success || !parsed.data.data) {
      return { items: [], status: "degraded", message: "Unexpected Reddit payload" };
    }

    const items: EvidenceItem[] = parsed.data.data.children.map(({ data }) => {
      const postUrl = `https://www.reddit.com${data.permalink}`;
      const publishedAt = data.created_utc
        ? new Date(data.created_utc * 1000).toISOString()
        : undefined;
      const snippet =
        data.selftext.replace(/\s+/g, " ").trim().slice(0, 700) ||
        `${data.title} (r/${data.subreddit ?? "unknown"}, ${data.score} upvotes, ${data.num_comments} comments).`;

      return {
        id: `reddit-${data.id}`,
        platform: "reddit",
        sourceType: "community_post",
        title: data.title,
        url: postUrl,
        canonicalUrl: postUrl,
        domain: extractDomain(postUrl),
        author: data.author,
        publishedAt,
        snippet,
        engagement: {
          score: data.score,
          comments: data.num_comments,
          upvoteRatio: data.upvote_ratio,
        },
        scores: makeDefaultScores({
          authority: 0.65,
          humanSignal: 0.78,
        }),
        metadata: {
          subreddit: data.subreddit ?? "unknown",
        },
        duplicateCount: 0,
      };
    });

    return {
      items: items.slice(0, params.maxResults),
      status: "ok",
    };
  }
}
