import { Readability } from "@mozilla/readability";
import * as cheerio from "cheerio";
import { parseHTML } from "linkedom";
import { z } from "zod";
import type { AppEnv } from "../config/env.js";
import type { SafeHttpClient } from "./http.js";
import {
  extractMatchingTranscriptWindow,
  fetchYouTubeTranscript,
  type TranscriptSegment,
} from "../connectors/youtube.js";
import type { PlatformId, SourceType } from "../types/schema.js";

const MAX_EXTRACTED_CHARS = 12_000;

export interface InspectedSource {
  url: string;
  platform: PlatformId;
  sourceType: SourceType;
  title: string;
  author?: string;
  publishedAt?: string;
  extractedText: string;
  deepLinkUrl?: string;
  metadata: Record<string, string | number | boolean | null>;
}

const GitHubIssueDetailSchema = z.object({
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.string().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  comments: z.number().optional(),
});

const GitHubCommentSchema = z.object({
  user: z.object({ login: z.string() }).nullable().optional(),
  body: z.string().nullable().optional(),
  created_at: z.string().optional(),
});

const GitLabIssueDetailSchema = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  state: z.string().optional(),
  author: z.object({ username: z.string() }).optional(),
  updated_at: z.string().optional(),
});

const GitLabNoteSchema = z.object({
  author: z.object({ username: z.string() }).optional(),
  body: z.string().optional(),
  created_at: z.string().optional(),
});

export function extractYouTubeVideoId(urlString: string): string | null {
  try {
    const parsed = new URL(urlString);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      return parsed.pathname.slice(1).split("/")[0] || null;
    }
    if (host.includes("youtube.com")) {
      const v = parsed.searchParams.get("v");
      if (v) return v;
      const match = parsed.pathname.match(/^\/(shorts|embed|live)\/([^/?#]+)/);
      return match?.[2] ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function inspectPrimarySource(
  rawUrl: string,
  deps: {
    http: SafeHttpClient;
    env: AppEnv;
    transcriptFetcher?: (videoId: string) => Promise<TranscriptSegment[]>;
  },
  options: { query?: string; maxChars?: number; signal?: AbortSignal } = {},
): Promise<InspectedSource> {
  const maxChars = Math.min(
    MAX_EXTRACTED_CHARS,
    Math.max(500, options.maxChars ?? MAX_EXTRACTED_CHARS),
  );
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();

  // 1. YouTube URL
  const videoId = extractYouTubeVideoId(rawUrl);
  if (videoId) {
    return inspectYouTube(videoId, rawUrl, options.query ?? "", maxChars, deps.transcriptFetcher);
  }

  // 2. GitHub Issue / PR / Blob URL
  if (host === "github.com" || host === "www.github.com") {
    const issueMatch = parsed.pathname.match(
      /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/,
    );
    if (issueMatch) {
      const owner = issueMatch[1] ?? "";
      const repo = issueMatch[2] ?? "";
      const number = issueMatch[4] ?? "";
      return inspectGitHubIssue(owner, repo, number, rawUrl, maxChars, deps, options.signal);
    }

    const blobMatch = parsed.pathname.match(
      /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/,
    );
    if (blobMatch) {
      const owner = blobMatch[1] ?? "";
      const repo = blobMatch[2] ?? "";
      const ref = blobMatch[3] ?? "";
      const filePath = blobMatch[4] ?? "";
      const rawFileUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
      const res = await deps.http.request(rawFileUrl, { signal: options.signal });
      return {
        url: rawUrl,
        platform: "github",
        sourceType: "primary_code",
        title: `${owner}/${repo}:${filePath}`,
        extractedText: res.text.slice(0, maxChars),
        metadata: { owner, repo, ref, filePath },
      };
    }
  }

  // 3. GitLab Issue / MR URL
  const gitlabHost = new URL(deps.env.GITLAB_BASE_URL).hostname.toLowerCase();
  if (host === gitlabHost) {
    const glMatch = parsed.pathname.match(
      /^\/(.+?)\/-\/(issues|merge_requests)\/(\d+)/,
    );
    if (glMatch) {
      const projectPath = glMatch[1] ?? "";
      const kind = glMatch[2] === "merge_requests" ? "merge_requests" : "issues";
      const iid = glMatch[3] ?? "";
      return inspectGitLabItem(
        projectPath,
        kind,
        iid,
        rawUrl,
        maxChars,
        deps,
        options.signal,
      );
    }
  }

  // 4. Generic Web URL -> SSRF-safe fetch + Readability + Cheerio fallback
  return inspectWebPage(rawUrl, maxChars, deps.http, options.signal);
}

async function inspectYouTube(
  videoId: string,
  rawUrl: string,
  query: string,
  maxChars: number,
  transcriptFetcher?: (id: string) => Promise<TranscriptSegment[]>,
): Promise<InspectedSource> {
  const segments = await fetchYouTubeTranscript(videoId, transcriptFetcher);
  if (segments.length === 0) {
    return {
      url: rawUrl,
      platform: "youtube",
      sourceType: "article",
      title: `YouTube Video (${videoId})`,
      extractedText:
        "Transcript unavailable for this video. Claims from the video title alone cannot be treated as primary-verified.",
      metadata: { videoId, hasTranscript: false },
    };
  }

  const win = extractMatchingTranscriptWindow(segments, query, maxChars);
  const deepLinkUrl =
    win.timestampSec > 0
      ? `https://www.youtube.com/watch?v=${videoId}&t=${win.timestampSec}`
      : `https://www.youtube.com/watch?v=${videoId}`;

  return {
    url: rawUrl,
    platform: "youtube",
    sourceType: "video_transcript",
    title: `YouTube Transcript (${videoId})`,
    extractedText: win.excerpt.slice(0, maxChars),
    deepLinkUrl,
    metadata: {
      videoId,
      hasTranscript: true,
      timestampSec: win.timestampSec,
      segmentCount: segments.length,
    },
  };
}

async function inspectGitHubIssue(
  owner: string,
  repo: string,
  number: string,
  rawUrl: string,
  maxChars: number,
  deps: { http: SafeHttpClient; env: AppEnv },
  signal?: AbortSignal,
): Promise<InspectedSource> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (deps.env.GITHUB_TOKEN) {
    headers["Authorization"] = `Bearer ${deps.env.GITHUB_TOKEN}`;
  }

  const issueApiUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${number}`;
  const commentsApiUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${number}/comments?per_page=15`;

  const [issueRes, commentsRes] = await Promise.allSettled([
    deps.http.fetchJson<unknown>(issueApiUrl, { headers, signal }),
    deps.http.fetchJson<unknown>(commentsApiUrl, { headers, signal }),
  ]);

  if (issueRes.status === "rejected") {
    throw issueRes.reason;
  }

  const issue = GitHubIssueDetailSchema.parse(issueRes.value.data);
  const parts: string[] = [
    `# ${issue.title} [${issue.state ?? "unknown"}]`,
    `Author: ${issue.user?.login ?? "unknown"}`,
    issue.body ?? "",
  ];

  let commentCount = 0;
  if (commentsRes.status === "fulfilled") {
    const parsedComments = z.array(GitHubCommentSchema).safeParse(commentsRes.value.data);
    if (parsedComments.success) {
      commentCount = parsedComments.data.length;
      for (const c of parsedComments.data) {
        parts.push(
          `\n--- Comment by ${c.user?.login ?? "unknown"} (${c.created_at ?? ""}) ---\n${c.body ?? ""}`,
        );
      }
    }
  }

  return {
    url: rawUrl,
    platform: "github",
    sourceType: "issue_thread",
    title: issue.title,
    author: issue.user?.login,
    publishedAt: issue.updated_at ?? issue.created_at,
    extractedText: parts.join("\n").slice(0, maxChars),
    metadata: {
      owner,
      repo,
      issueNumber: number,
      state: issue.state ?? "unknown",
      commentsFetched: commentCount,
    },
  };
}

async function inspectGitLabItem(
  projectPath: string,
  kind: "issues" | "merge_requests",
  iid: string,
  rawUrl: string,
  maxChars: number,
  deps: { http: SafeHttpClient; env: AppEnv },
  signal?: AbortSignal,
): Promise<InspectedSource> {
  const baseUrl = deps.env.GITLAB_BASE_URL.replace(/\/$/, "");
  const encodedProject = encodeURIComponent(projectPath);
  const headers: Record<string, string> = {};
  if (deps.env.GITLAB_TOKEN) {
    headers["PRIVATE-TOKEN"] = deps.env.GITLAB_TOKEN;
  }

  const itemUrl = `${baseUrl}/api/v4/projects/${encodedProject}/${kind}/${iid}`;
  const notesUrl = `${baseUrl}/api/v4/projects/${encodedProject}/${kind}/${iid}/notes?per_page=15`;

  const [itemRes, notesRes] = await Promise.allSettled([
    deps.http.fetchJson<unknown>(itemUrl, { headers, signal }),
    deps.http.fetchJson<unknown>(notesUrl, { headers, signal }),
  ]);

  if (itemRes.status === "rejected") {
    throw itemRes.reason;
  }

  const detail = GitLabIssueDetailSchema.parse(itemRes.value.data);
  const parts: string[] = [
    `# ${detail.title} [${detail.state ?? "unknown"}]`,
    detail.description ?? "",
  ];

  let notesFetched = 0;
  if (notesRes.status === "fulfilled") {
    const notes = z.array(GitLabNoteSchema).safeParse(notesRes.value.data);
    if (notes.success) {
      notesFetched = notes.data.length;
      for (const note of notes.data) {
        parts.push(
          `\n--- Note by ${note.author?.username ?? "unknown"} ---\n${note.body ?? ""}`,
        );
      }
    }
  }

  return {
    url: rawUrl,
    platform: "gitlab",
    sourceType: "issue_thread",
    title: detail.title,
    author: detail.author?.username,
    publishedAt: detail.updated_at,
    extractedText: parts.join("\n").slice(0, maxChars),
    metadata: {
      projectPath,
      kind,
      iid,
      notesFetched,
    },
  };
}

async function inspectWebPage(
  rawUrl: string,
  maxChars: number,
  http: SafeHttpClient,
  signal?: AbortSignal,
): Promise<InspectedSource> {
  const res = await http.request(rawUrl, {
    headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
    signal,
  });

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("html") && !res.text.trimStart().startsWith("<")) {
    return {
      url: res.url,
      platform: "web",
      sourceType: "article",
      title: res.url,
      extractedText: res.text.slice(0, maxChars),
      metadata: { contentType, extractor: "plain" },
    };
  }

  // Primary extraction via linkedom + @mozilla/readability
  let title = res.url;
  let text = "";
  let author: string | undefined;
  let extractor = "readability";

  try {
    const { document } = parseHTML(res.text);
    const reader = new Readability(document);
    const article = reader.parse();
    if (article && article.textContent && article.textContent.trim().length > 80) {
      title = article.title || title;
      author = article.byline ?? undefined;
      text = article.textContent.replace(/\s+/g, " ").trim();
    }
  } catch {
    // Fall through to cheerio
  }

  if (!text) {
    extractor = "cheerio";
    const $ = cheerio.load(res.text);
    $("script, style, nav, footer, aside, noscript").remove();
    title = $("title").first().text().trim() || title;
    text = $("body").text().replace(/\s+/g, " ").trim();
  }

  const domain = new URL(res.url).hostname.toLowerCase();
  const sourceType: SourceType =
    domain.startsWith("docs.") || res.url.includes("/docs/")
      ? "official_doc"
      : "article";

  return {
    url: res.url,
    platform: "web",
    sourceType,
    title,
    author,
    extractedText: text.slice(0, maxChars),
    metadata: { extractor, originalLength: text.length },
  };
}
