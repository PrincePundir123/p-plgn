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

const BlueskyPostSchema = z.object({
  uri: z.string(),
  cid: z.string().optional(),
  author: z.object({
    handle: z.string(),
    displayName: z.string().optional(),
  }),
  record: z.object({
    text: z.string().default(""),
    createdAt: z.string().optional(),
  }),
  replyCount: z.number().default(0),
  repostCount: z.number().default(0),
  likeCount: z.number().default(0),
});

const BlueskySearchResponseSchema = z.object({
  posts: z.array(BlueskyPostSchema).default([]),
});

function atUriToWebUrl(uri: string, handle: string): string {
  // at://did:plc:.../app.bsky.feed.post/<rkey>
  const parts = uri.split("/");
  const rkey = parts[parts.length - 1] ?? "";
  return `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`;
}

export class BlueskyConnector implements PlatformConnector {
  readonly platform = "bluesky" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const encoded = encodeURIComponent(params.query);
    const limit = Math.min(25, params.maxResults);
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encoded}&limit=${limit}`;

    const res = await ctx.http.fetchJson<unknown>(url, { signal: ctx.signal });
    const parsed = BlueskySearchResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      return {
        items: [],
        status: "degraded",
        message: "Unexpected Bluesky search payload",
      };
    }

    const items: EvidenceItem[] = parsed.data.posts.map((post, idx) => {
      const webUrl = atUriToWebUrl(post.uri, post.author.handle);
      const text = post.record.text.replace(/\s+/g, " ").trim();
      return {
        id: `bsky-${post.cid ?? idx}`,
        platform: "bluesky",
        sourceType: "community_post",
        title: `@${post.author.handle}: ${text.slice(0, 90)}`,
        url: webUrl,
        canonicalUrl: webUrl,
        domain: extractDomain(webUrl),
        author: post.author.handle,
        publishedAt: post.record.createdAt,
        snippet: text.slice(0, 600),
        engagement: {
          score: post.likeCount + post.repostCount,
          comments: post.replyCount,
        },
        scores: makeDefaultScores({
          authority: 0.58,
          humanSignal: 0.72,
        }),
        metadata: {
          likes: post.likeCount,
          reposts: post.repostCount,
          replies: post.replyCount,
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
