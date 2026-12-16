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

const StackExchangeItemSchema = z.object({
  question_id: z.number(),
  title: z.string(),
  link: z.string().url(),
  is_answered: z.boolean().default(false),
  accepted_answer_id: z.number().optional(),
  score: z.number().default(0),
  answer_count: z.number().default(0),
  view_count: z.number().default(0),
  creation_date: z.number().optional(),
  last_activity_date: z.number().optional(),
  tags: z.array(z.string()).default([]),
  owner: z.object({ display_name: z.string().optional() }).optional(),
});

const StackExchangeResponseSchema = z.object({
  items: z.array(StackExchangeItemSchema).default([]),
});

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export class StackExchangeConnector implements PlatformConnector {
  readonly platform = "stackexchange" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const encoded = encodeURIComponent(params.query);
    const pagesize = Math.min(25, params.maxResults);
    const keyParam = ctx.env.STACKEXCHANGE_KEY
      ? `&key=${encodeURIComponent(ctx.env.STACKEXCHANGE_KEY)}`
      : "";

    const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=votes&q=${encoded}&site=stackoverflow&pagesize=${pagesize}${keyParam}`;

    const res = await ctx.http.fetchJson<unknown>(url, { signal: ctx.signal });
    const parsed = StackExchangeResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      return {
        items: [],
        status: "degraded",
        message: "Unexpected Stack Exchange payload",
      };
    }

    const items: EvidenceItem[] = parsed.data.items.map((q) => {
      const title = decodeHtmlEntities(q.title);
      const hasAccepted = typeof q.accepted_answer_id === "number";
      const timestampSec = q.last_activity_date ?? q.creation_date;
      const publishedAt = timestampSec
        ? new Date(timestampSec * 1000).toISOString()
        : undefined;

      return {
        id: `se-${q.question_id}`,
        platform: "stackexchange",
        sourceType: "qa_answer",
        title,
        url: q.link,
        canonicalUrl: q.link,
        domain: extractDomain(q.link),
        author: q.owner?.display_name,
        publishedAt,
        snippet: `${title} — ${q.score} votes, ${q.answer_count} answers${hasAccepted ? " (accepted answer)" : ""}. Tags: ${q.tags.join(", ")}.`,
        engagement: {
          score: q.score,
          comments: q.answer_count,
          views: q.view_count,
          accepted: hasAccepted,
        },
        scores: makeDefaultScores({
          authority: hasAccepted ? 0.86 : 0.72,
          humanSignal: 0.82,
        }),
        metadata: {
          isAnswered: q.is_answered,
          acceptedAnswerId: q.accepted_answer_id ?? null,
          tags: q.tags.join(","),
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
