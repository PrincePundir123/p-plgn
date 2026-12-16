import { z } from "zod";
import {
  extractDomain,
  makeDefaultScores,
  type ConnectorContext,
  type ConnectorResult,
  type ConnectorSearchParams,
  type PlatformConnector,
} from "./base.js";
import type { EvidenceItem, SourceType } from "../types/schema.js";

const TavilyResponseSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string(),
        url: z.string().url(),
        content: z.string().default(""),
        score: z.number().optional(),
        published_date: z.string().optional(),
      }),
    )
    .default([]),
});

const BraveResponseSchema = z.object({
  web: z
    .object({
      results: z
        .array(
          z.object({
            title: z.string(),
            url: z.string().url(),
            description: z.string().default(""),
            age: z.string().optional(),
          }),
        )
        .default([]),
    })
    .optional(),
});

const ExaResponseSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string().nullable().optional(),
        url: z.string().url(),
        text: z.string().optional(),
        highlights: z.array(z.string()).optional(),
        publishedDate: z.string().optional(),
        author: z.string().optional(),
      }),
    )
    .default([]),
});

const SearxngResponseSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string(),
        url: z.string().url(),
        content: z.string().optional(),
        publishedDate: z.string().optional(),
      }),
    )
    .default([]),
});

function inferWebSourceType(url: string): SourceType {
  const domain = extractDomain(url);
  if (
    domain.startsWith("docs.") ||
    url.includes("/docs/") ||
    domain.endsWith(".gov") ||
    domain.endsWith(".edu")
  ) {
    return "official_doc";
  }
  if (
    domain === "x.com" ||
    domain === "twitter.com" ||
    domain === "linkedin.com" ||
    domain === "lobste.rs"
  ) {
    return "community_post";
  }
  return "article";
}

export class WebAggregatorConnector implements PlatformConnector {
  readonly platform = "web" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const tasks: Array<Promise<EvidenceItem[]>> = [];

    if (ctx.env.TAVILY_API_KEY) {
      tasks.push(this.searchTavily(params, ctx, ctx.env.TAVILY_API_KEY));
    }
    if (ctx.env.BRAVE_API_KEY) {
      tasks.push(this.searchBrave(params, ctx, ctx.env.BRAVE_API_KEY));
    }
    if (ctx.env.EXA_API_KEY) {
      tasks.push(this.searchExa(params, ctx, ctx.env.EXA_API_KEY));
    }
    if (ctx.env.SEARXNG_URL) {
      tasks.push(this.searchSearxng(params, ctx, ctx.env.SEARXNG_URL));
    }

    if (tasks.length === 0) {
      return {
        items: [],
        status: "skipped_no_key",
        message:
          "No web aggregator configured (set TAVILY_API_KEY, BRAVE_API_KEY, EXA_API_KEY, or SEARXNG_URL).",
      };
    }

    const settled = await Promise.allSettled(tasks);
    const items: EvidenceItem[] = [];
    let failures = 0;

    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        items.push(...outcome.value);
      } else {
        failures += 1;
      }
    }

    if (items.length === 0 && failures === tasks.length) {
      const firstErr = settled.find((s) => s.status === "rejected");
      if (firstErr && firstErr.status === "rejected") {
        throw firstErr.reason;
      }
    }

    return {
      items: items.slice(0, params.maxResults),
      status: failures > 0 ? "degraded" : "ok",
    };
  }

  private async searchTavily(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
    apiKey: string,
  ): Promise<EvidenceItem[]> {
    const res = await ctx.http.fetchJson<unknown>(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query: params.query,
          max_results: Math.min(10, params.maxResults),
          search_depth: "basic",
        }),
        signal: ctx.signal,
      },
    );
    const parsed = TavilyResponseSchema.safeParse(res.data);
    if (!parsed.success) return [];

    return parsed.data.results.map((r, idx) => ({
      id: `web-tavily-${idx}-${Buffer.from(r.url).toString("base64url").slice(0, 12)}`,
      platform: "web",
      sourceType: inferWebSourceType(r.url),
      title: r.title,
      url: r.url,
      canonicalUrl: r.url,
      domain: extractDomain(r.url),
      publishedAt: r.published_date,
      snippet: r.content.slice(0, 700),
      engagement: {},
      scores: makeDefaultScores({
        authority: inferWebSourceType(r.url) === "official_doc" ? 0.85 : 0.6,
        relevance: r.score ?? 0.65,
      }),
      metadata: { provider: "tavily" },
      duplicateCount: 0,
    }));
  }

  private async searchBrave(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
    apiKey: string,
  ): Promise<EvidenceItem[]> {
    const encoded = encodeURIComponent(params.query);
    const count = Math.min(10, params.maxResults);
    const res = await ctx.http.fetchJson<unknown>(
      `https://api.search.brave.com/res/v1/web/search?q=${encoded}&count=${count}`,
      {
        headers: { "X-Subscription-Token": apiKey },
        signal: ctx.signal,
      },
    );
    const parsed = BraveResponseSchema.safeParse(res.data);
    if (!parsed.success || !parsed.data.web) return [];

    return parsed.data.web.results.map((r, idx) => ({
      id: `web-brave-${idx}-${Buffer.from(r.url).toString("base64url").slice(0, 12)}`,
      platform: "web",
      sourceType: inferWebSourceType(r.url),
      title: r.title,
      url: r.url,
      canonicalUrl: r.url,
      domain: extractDomain(r.url),
      snippet: r.description.slice(0, 700),
      engagement: {},
      scores: makeDefaultScores({
        authority: inferWebSourceType(r.url) === "official_doc" ? 0.85 : 0.58,
      }),
      metadata: { provider: "brave" },
      duplicateCount: 0,
    }));
  }

  private async searchExa(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
    apiKey: string,
  ): Promise<EvidenceItem[]> {
    const res = await ctx.http.fetchJson<unknown>("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        query: params.query,
        numResults: Math.min(10, params.maxResults),
        contents: { text: { maxCharacters: 700 } },
      }),
      signal: ctx.signal,
    });
    const parsed = ExaResponseSchema.safeParse(res.data);
    if (!parsed.success) return [];

    return parsed.data.results.map((r, idx) => ({
      id: `web-exa-${idx}-${Buffer.from(r.url).toString("base64url").slice(0, 12)}`,
      platform: "web",
      sourceType: inferWebSourceType(r.url),
      title: r.title ?? r.url,
      url: r.url,
      canonicalUrl: r.url,
      domain: extractDomain(r.url),
      author: r.author,
      publishedAt: r.publishedDate,
      snippet: (r.highlights?.join(" ") ?? r.text ?? "").slice(0, 700),
      engagement: {},
      scores: makeDefaultScores({
        authority: inferWebSourceType(r.url) === "official_doc" ? 0.85 : 0.62,
      }),
      metadata: { provider: "exa" },
      duplicateCount: 0,
    }));
  }

  private async searchSearxng(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
    baseUrl: string,
  ): Promise<EvidenceItem[]> {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const encoded = encodeURIComponent(params.query);
    const res = await ctx.http.fetchJson<unknown>(
      `${cleanBase}/search?q=${encoded}&format=json`,
      { signal: ctx.signal },
    );
    const parsed = SearxngResponseSchema.safeParse(res.data);
    if (!parsed.success) return [];

    return parsed.data.results.slice(0, params.maxResults).map((r, idx) => ({
      id: `web-searxng-${idx}-${Buffer.from(r.url).toString("base64url").slice(0, 12)}`,
      platform: "web",
      sourceType: inferWebSourceType(r.url),
      title: r.title,
      url: r.url,
      canonicalUrl: r.url,
      domain: extractDomain(r.url),
      publishedAt: r.publishedDate,
      snippet: (r.content ?? r.title).slice(0, 700),
      engagement: {},
      scores: makeDefaultScores({
        authority: inferWebSourceType(r.url) === "official_doc" ? 0.82 : 0.55,
      }),
      metadata: { provider: "searxng" },
      duplicateCount: 0,
    }));
  }
}
