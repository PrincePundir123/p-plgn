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

const GitLabProjectSchema = z.object({
  id: z.number(),
  path_with_namespace: z.string(),
  web_url: z.string().url(),
  description: z.string().nullable().optional(),
  star_count: z.number().default(0),
  open_issues_count: z.number().optional(),
  last_activity_at: z.string().optional(),
  archived: z.boolean().optional(),
});

const GitLabIssueSchema = z.object({
  id: z.number(),
  title: z.string(),
  web_url: z.string().url(),
  description: z.string().nullable().optional(),
  state: z.string().optional(),
  user_notes_count: z.number().default(0),
  upvotes: z.number().default(0),
  updated_at: z.string().optional(),
  created_at: z.string().optional(),
  author: z.object({ username: z.string() }).optional(),
});

export class GitLabConnector implements PlatformConnector {
  readonly platform = "gitlab" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const baseUrl = ctx.env.GITLAB_BASE_URL.replace(/\/$/, "");
    const headers: Record<string, string> = {};
    if (ctx.env.GITLAB_TOKEN) {
      headers["PRIVATE-TOKEN"] = ctx.env.GITLAB_TOKEN;
    }

    const perBucket = Math.max(2, Math.ceil(params.maxResults / 2));
    const encodedQuery = encodeURIComponent(params.query);

    const projectUrl = `${baseUrl}/api/v4/projects?search=${encodedQuery}&order_by=star_count&sort=desc&per_page=${perBucket}`;
    const issueUrl = `${baseUrl}/api/v4/issues?search=${encodedQuery}&scope=all&per_page=${perBucket}`;

    const [projRes, issueRes] = await Promise.allSettled([
      ctx.http.fetchJson<unknown>(projectUrl, { headers, signal: ctx.signal }),
      ctx.http.fetchJson<unknown>(issueUrl, { headers, signal: ctx.signal }),
    ]);

    if (projRes.status === "rejected" && issueRes.status === "rejected") {
      throw projRes.reason;
    }

    const items: EvidenceItem[] = [];
    let degraded = false;

    if (projRes.status === "fulfilled") {
      let parsed = z.array(GitLabProjectSchema).safeParse(projRes.value.data);
      // GitLab /api/v4/projects?search= matches all tokens in project name/description;
      // if a long multi-word query yields 0 projects, retry with the first 2 core terms.
      if (parsed.success && parsed.data.length === 0) {
        const words = params.query.trim().split(/\s+/).filter(Boolean);
        if (words.length > 2) {
          const fallbackQuery = encodeURIComponent(words[0] ?? params.query);
          const fallbackUrl = `${baseUrl}/api/v4/projects?search=${fallbackQuery}&order_by=star_count&sort=desc&per_page=${perBucket}`;
          try {
            const fbRes = await ctx.http.fetchJson<unknown>(fallbackUrl, {
              headers,
              signal: ctx.signal,
            });
            parsed = z.array(GitLabProjectSchema).safeParse(fbRes.data);
          } catch {
            // Keep empty result if fallback fails
          }
        }
      }
      if (parsed.success) {
        for (const proj of parsed.data) {
          items.push({
            id: `gl-proj-${proj.id}`,
            platform: "gitlab",
            sourceType: "primary_code",
            title: proj.path_with_namespace,
            url: proj.web_url,
            canonicalUrl: proj.web_url,
            domain: extractDomain(proj.web_url),
            publishedAt: proj.last_activity_at,
            snippet:
              (proj.description ?? "").slice(0, 600) ||
              `GitLab project ${proj.path_with_namespace} (${proj.star_count} stars).`,
            engagement: {
              stars: proj.star_count,
              comments: proj.open_issues_count ?? 0,
            },
            scores: makeDefaultScores({
              authority: proj.archived ? 0.45 : 0.8,
              humanSignal: 0.65,
            }),
            metadata: {
              archived: Boolean(proj.archived),
            },
            duplicateCount: 0,
          });
        }
      }
    } else {
      degraded = true;
    }

    if (issueRes.status === "fulfilled") {
      const parsed = z.array(GitLabIssueSchema).safeParse(issueRes.value.data);
      if (parsed.success) {
        for (const issue of parsed.data) {
          items.push({
            id: `gl-issue-${issue.id}`,
            platform: "gitlab",
            sourceType: "issue_thread",
            title: issue.title,
            url: issue.web_url,
            canonicalUrl: issue.web_url,
            domain: extractDomain(issue.web_url),
            author: issue.author?.username,
            publishedAt: issue.updated_at ?? issue.created_at,
            snippet:
              (issue.description ?? "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 700) || issue.title,
            engagement: {
              comments: issue.user_notes_count,
              score: issue.upvotes,
            },
            scores: makeDefaultScores({
              authority: 0.78,
              humanSignal: 0.78,
            }),
            metadata: {
              state: issue.state ?? "unknown",
            },
            duplicateCount: 0,
          });
        }
      }
    } else {
      // Public GitLab /api/v4/issues often requires auth; degrade gracefully
      degraded = items.length === 0;
    }

    return {
      items: items.slice(0, params.maxResults),
      status: degraded ? "degraded" : "ok",
    };
  }
}
