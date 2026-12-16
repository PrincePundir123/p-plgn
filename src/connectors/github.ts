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

const GitHubRepoItemSchema = z.object({
  id: z.number(),
  full_name: z.string(),
  html_url: z.string().url(),
  description: z.string().nullable().optional(),
  stargazers_count: z.number().default(0),
  open_issues_count: z.number().default(0),
  archived: z.boolean().default(false),
  pushed_at: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  owner: z.object({ login: z.string() }).optional(),
});

const GitHubRepoSearchSchema = z.object({
  items: z.array(GitHubRepoItemSchema).default([]),
});

const GitHubIssueItemSchema = z.object({
  id: z.number(),
  title: z.string(),
  html_url: z.string().url(),
  body: z.string().nullable().optional(),
  state: z.string().optional(),
  comments: z.number().default(0),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
  reactions: z.object({ total_count: z.number().default(0) }).optional(),
});

const GitHubIssueSearchSchema = z.object({
  items: z.array(GitHubIssueItemSchema).default([]),
});

export class GitHubConnector implements PlatformConnector {
  readonly platform = "github" as const;

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (ctx.env.GITHUB_TOKEN) {
      headers["Authorization"] = `Bearer ${ctx.env.GITHUB_TOKEN}`;
    }

    const perBucket = Math.max(2, Math.ceil(params.maxResults / 2));
    const encodedQuery = encodeURIComponent(params.query);

    const repoUrl = `https://api.github.com/search/repositories?q=${encodedQuery}&sort=stars&order=desc&per_page=${perBucket}`;
    const issueUrl = `https://api.github.com/search/issues?q=${encodedQuery}&sort=comments&order=desc&per_page=${perBucket}`;

    const [reposRes, issuesRes] = await Promise.allSettled([
      ctx.http.fetchJson<unknown>(repoUrl, { headers, signal: ctx.signal }),
      ctx.http.fetchJson<unknown>(issueUrl, { headers, signal: ctx.signal }),
    ]);

    if (reposRes.status === "rejected" && issuesRes.status === "rejected") {
      throw reposRes.reason;
    }

    const items: EvidenceItem[] = [];
    let degraded = false;

    if (reposRes.status === "fulfilled") {
      const parsed = GitHubRepoSearchSchema.safeParse(reposRes.value.data);
      if (parsed.success) {
        for (const repo of parsed.data.items) {
          const daysSincePush = repo.pushed_at
            ? Math.max(
                0,
                Math.floor(
                  (Date.now() - Date.parse(repo.pushed_at)) / 86_400_000,
                ),
              )
            : null;
          const starIssueRatio =
            repo.open_issues_count > 0
              ? Number((repo.stargazers_count / repo.open_issues_count).toFixed(2))
              : repo.stargazers_count;

          items.push({
            id: `gh-repo-${repo.id}`,
            platform: "github",
            sourceType: "primary_code",
            title: repo.full_name,
            url: repo.html_url,
            canonicalUrl: repo.html_url,
            domain: extractDomain(repo.html_url),
            author: repo.owner?.login,
            publishedAt: repo.pushed_at ?? repo.updated_at ?? undefined,
            snippet:
              (repo.description ?? "").slice(0, 600) ||
              `GitHub repository ${repo.full_name} (${repo.stargazers_count} stars, ${repo.open_issues_count} open issues).`,
            engagement: {
              stars: repo.stargazers_count,
              comments: repo.open_issues_count,
            },
            scores: makeDefaultScores({
              authority: repo.archived ? 0.45 : 0.85,
              humanSignal: 0.7,
            }),
            metadata: {
              archived: repo.archived,
              daysSinceLastPush: daysSincePush,
              starIssueRatio,
              openIssues: repo.open_issues_count,
            },
            duplicateCount: 0,
          });
        }
      }
    } else {
      degraded = true;
    }

    if (issuesRes.status === "fulfilled") {
      const parsed = GitHubIssueSearchSchema.safeParse(issuesRes.value.data);
      if (parsed.success) {
        for (const issue of parsed.data.items) {
          const bodySnippet = (issue.body ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 700);
          items.push({
            id: `gh-issue-${issue.id}`,
            platform: "github",
            sourceType: "issue_thread",
            title: issue.title,
            url: issue.html_url,
            canonicalUrl: issue.html_url,
            domain: extractDomain(issue.html_url),
            author: issue.user?.login,
            publishedAt: issue.updated_at ?? issue.created_at,
            snippet: bodySnippet || issue.title,
            engagement: {
              comments: issue.comments,
              score: issue.reactions?.total_count ?? 0,
            },
            scores: makeDefaultScores({
              authority: 0.8,
              humanSignal: 0.8,
            }),
            metadata: {
              state: issue.state ?? "unknown",
            },
            duplicateCount: 0,
          });
        }
      }
    } else {
      degraded = true;
    }

    return {
      items: items.slice(0, params.maxResults),
      status: degraded ? "degraded" : "ok",
      message: degraded ? "One of GitHub repo/issue sub-searches failed" : undefined,
    };
  }
}
