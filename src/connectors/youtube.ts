import { YoutubeTranscript } from "youtube-transcript";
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

const YouTubeSearchItemSchema = z.object({
  id: z.object({
    videoId: z.string().optional(),
  }),
  snippet: z.object({
    title: z.string(),
    description: z.string().default(""),
    channelTitle: z.string().optional(),
    publishedAt: z.string().optional(),
  }),
});

const YouTubeSearchResponseSchema = z.object({
  items: z.array(YouTubeSearchItemSchema).default([]),
});

export interface TranscriptSegment {
  text: string;
  offsetSec: number;
  durationSec: number;
}

export async function fetchYouTubeTranscript(
  videoId: string,
  transcriptFetcher: (id: string) => Promise<TranscriptSegment[]> = defaultTranscriptFetcher,
): Promise<TranscriptSegment[]> {
  try {
    return await transcriptFetcher(videoId);
  } catch {
    return [];
  }
}

async function defaultTranscriptFetcher(
  videoId: string,
): Promise<TranscriptSegment[]> {
  const raw = await YoutubeTranscript.fetchTranscript(videoId);
  return raw.map((seg) => ({
    text: seg.text,
    offsetSec: Math.floor(seg.offset > 10_000 ? seg.offset / 1000 : seg.offset),
    durationSec: Math.ceil(
      seg.duration > 10_000 ? seg.duration / 1000 : seg.duration,
    ),
  }));
}

export function extractMatchingTranscriptWindow(
  segments: TranscriptSegment[],
  query: string,
  maxChars = 1200,
): { excerpt: string; timestampSec: number } {
  if (segments.length === 0) {
    return { excerpt: "", timestampSec: 0 };
  }

  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  let bestIndex = 0;
  let bestScore = -1;

  for (let i = 0; i < segments.length; i += 1) {
    const windowText = segments
      .slice(i, Math.min(segments.length, i + 5))
      .map((s) => s.text.toLowerCase())
      .join(" ");
    let score = 0;
    for (const token of tokens) {
      if (windowText.includes(token)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  const start = Math.max(0, bestIndex - 1);
  const startSec = segments[start]?.offsetSec ?? 0;
  let excerpt = "";
  for (let i = start; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) break;
    const cleanText = seg.text.replace(/\s+/g, " ").trim();
    const candidate = `[${formatSeconds(seg.offsetSec)}] ${cleanText} `;
    if (excerpt.length + candidate.length > maxChars) break;
    excerpt += candidate;
  }

  return {
    excerpt: excerpt.trim(),
    timestampSec: startSec,
  };
}

export function formatSeconds(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export class YouTubeConnector implements PlatformConnector {
  readonly platform = "youtube" as const;
  private readonly transcriptFetcher: (id: string) => Promise<TranscriptSegment[]>;

  constructor(
    transcriptFetcher: (id: string) => Promise<TranscriptSegment[]> = defaultTranscriptFetcher,
  ) {
    this.transcriptFetcher = transcriptFetcher;
  }

  async search(
    params: ConnectorSearchParams,
    ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    if (!ctx.env.YOUTUBE_API_KEY) {
      return {
        items: [],
        status: "skipped_no_key",
        message: "YOUTUBE_API_KEY not set; direct URL transcript inspection remains available.",
      };
    }

    const encoded = encodeURIComponent(params.query);
    const maxResults = Math.min(10, params.maxResults);
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=${maxResults}&q=${encoded}&key=${encodeURIComponent(ctx.env.YOUTUBE_API_KEY)}`;

    const res = await ctx.http.fetchJson<unknown>(url, { signal: ctx.signal });
    const parsed = YouTubeSearchResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      return {
        items: [],
        status: "degraded",
        message: "Unexpected YouTube API payload",
      };
    }

    const videos = parsed.data.items.filter(
      (item): item is z.infer<typeof YouTubeSearchItemSchema> & { id: { videoId: string } } =>
        typeof item.id.videoId === "string" && item.id.videoId.length > 0,
    );

    const items: EvidenceItem[] = await Promise.all(
      videos.map(async (video, index) => {
        const videoId = video.id.videoId;
        const baseUrl = `https://www.youtube.com/watch?v=${videoId}`;

        // Fetch transcripts for top 3 videos to keep latency bounded
        let transcriptExcerpt = "";
        let timestampSec = 0;
        let hasTranscript = false;

        if (index < 3 && !ctx.signal.aborted) {
          const segments = await fetchYouTubeTranscript(
            videoId,
            this.transcriptFetcher,
          );
          if (segments.length > 0) {
            const win = extractMatchingTranscriptWindow(segments, params.query);
            transcriptExcerpt = win.excerpt;
            timestampSec = win.timestampSec;
            hasTranscript = transcriptExcerpt.length > 0;
          }
        }

        const deepLinkUrl =
          hasTranscript && timestampSec > 0
            ? `${baseUrl}&t=${timestampSec}`
            : baseUrl;

        return {
          id: `yt-${videoId}`,
          platform: "youtube",
          sourceType: hasTranscript ? "video_transcript" : "article",
          title: video.snippet.title,
          url: deepLinkUrl,
          canonicalUrl: baseUrl,
          domain: extractDomain(baseUrl),
          author: video.snippet.channelTitle,
          publishedAt: video.snippet.publishedAt,
          snippet: hasTranscript
            ? transcriptExcerpt
            : video.snippet.description.slice(0, 600) || video.snippet.title,
          fullText: hasTranscript ? transcriptExcerpt : undefined,
          engagement: {},
          scores: makeDefaultScores({
            authority: hasTranscript ? 0.72 : 0.45,
            humanSignal: hasTranscript ? 0.8 : 0.5,
          }),
          metadata: {
            videoId,
            hasTranscript,
            timestampSec,
          },
          duplicateCount: 0,
        };
      }),
    );

    return {
      items: items.slice(0, params.maxResults),
      status: "ok",
    };
  }
}
