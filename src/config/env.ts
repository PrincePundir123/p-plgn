import { z } from "zod";

const OptionalNonEmptyString = z
  .string()
  .optional()
  .transform((val) => (val && val.trim().length > 0 ? val.trim() : undefined));

export const EnvSchema = z.object({
  GITHUB_TOKEN: OptionalNonEmptyString,
  GITLAB_TOKEN: OptionalNonEmptyString,
  GITLAB_BASE_URL: z
    .string()
    .url()
    .optional()
    .default("https://gitlab.com"),
  YOUTUBE_API_KEY: OptionalNonEmptyString,
  REDDIT_CLIENT_ID: OptionalNonEmptyString,
  REDDIT_CLIENT_SECRET: OptionalNonEmptyString,
  REDDIT_USER_AGENT: z
    .string()
    .optional()
    .default("veriscope-mcp/1.0 (https://github.com/veriscope-mcp)"),
  TAVILY_API_KEY: OptionalNonEmptyString,
  BRAVE_API_KEY: OptionalNonEmptyString,
  EXA_API_KEY: OptionalNonEmptyString,
  SEARXNG_URL: OptionalNonEmptyString,
  STACKEXCHANGE_KEY: OptionalNonEmptyString,
  VERISCOPE_LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error"])
    .optional()
    .default("info"),
  VERISCOPE_HTTP_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(30000)
    .optional()
    .default(8000),
  VERISCOPE_GLOBAL_DEADLINE_MS: z.coerce
    .number()
    .int()
    .min(2000)
    .max(60000)
    .optional()
    .default(10000),
  VERISCOPE_CACHE_TTL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3600000)
    .optional()
    .default(300000),
  VERISCOPE_CACHE_MAX_ENTRIES: z.coerce
    .number()
    .int()
    .min(10)
    .max(10000)
    .optional()
    .default(500),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export interface PlatformCapability {
  platform: string;
  mode: "authenticated" | "public_fallback" | "unconfigured";
  configuredProviders?: string[];
  note: string;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Fall back safely with defaults if an optional env var is malformed
    const sanitized: Record<string, string | undefined> = { ...source };
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string") {
        delete sanitized[key];
      }
    }
    return EnvSchema.parse(sanitized);
  }
  return parsed.data;
}

export function detectCapabilities(env: AppEnv): PlatformCapability[] {
  const webProviders: string[] = [];
  if (env.TAVILY_API_KEY) webProviders.push("tavily");
  if (env.BRAVE_API_KEY) webProviders.push("brave");
  if (env.EXA_API_KEY) webProviders.push("exa");
  if (env.SEARXNG_URL) webProviders.push("searxng");

  return [
    {
      platform: "github",
      mode: env.GITHUB_TOKEN ? "authenticated" : "public_fallback",
      note: env.GITHUB_TOKEN
        ? "Authenticated REST v3 (5,000 req/hr)"
        : "Public unauthenticated REST v3 (rate-limited)",
    },
    {
      platform: "gitlab",
      mode: env.GITLAB_TOKEN ? "authenticated" : "public_fallback",
      note: env.GITLAB_TOKEN
        ? `Authenticated GitLab v4 (${env.GITLAB_BASE_URL})`
        : `Public GitLab v4 (${env.GITLAB_BASE_URL})`,
    },
    {
      platform: "youtube",
      mode: env.YOUTUBE_API_KEY ? "authenticated" : "unconfigured",
      note: env.YOUTUBE_API_KEY
        ? "YouTube Data API v3 + timestamped transcripts"
        : "Search skipped without YOUTUBE_API_KEY; direct URL transcript inspection still works",
    },
    {
      platform: "hackernews",
      mode: "public_fallback",
      note: "Algolia HN public API (no key required)",
    },
    {
      platform: "reddit",
      mode:
        env.REDDIT_CLIENT_ID && env.REDDIT_CLIENT_SECRET
          ? "authenticated"
          : "public_fallback",
      note:
        env.REDDIT_CLIENT_ID && env.REDDIT_CLIENT_SECRET
          ? "Reddit OAuth API"
          : "Reddit public JSON search endpoint",
    },
    {
      platform: "bluesky",
      mode: "public_fallback",
      note: "Bluesky AT Protocol public AppView search",
    },
    {
      platform: "stackexchange",
      mode: env.STACKEXCHANGE_KEY ? "authenticated" : "public_fallback",
      note: env.STACKEXCHANGE_KEY
        ? "Stack Exchange v2.3 with API key"
        : "Stack Exchange v2.3 public quota",
    },
    {
      platform: "web",
      mode: webProviders.length > 0 ? "authenticated" : "unconfigured",
      configuredProviders: webProviders,
      note:
        webProviders.length > 0
          ? `Configured web aggregators: ${webProviders.join(", ")}`
          : "Skipped without TAVILY_API_KEY, BRAVE_API_KEY, EXA_API_KEY, or SEARXNG_URL",
    },
  ];
}
