import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { http, HttpResponse, delay as mswDelay } from "msw";
import { setupServer } from "msw/node";
import { loadEnv } from "../../src/config/env.js";
import { LruTtlCache } from "../../src/core/cache.js";
import { SafeHttpClient } from "../../src/core/http.js";
import {
  runFederatedSearch,
  type ConnectorSearchParams,
} from "../../src/connectors/base.js";
import { GitHubConnector } from "../../src/connectors/github.js";
import { HackerNewsConnector } from "../../src/connectors/hackernews.js";
import { BlueskyConnector } from "../../src/connectors/bluesky.js";
import { YouTubeConnector } from "../../src/connectors/youtube.js";
import { WebAggregatorConnector } from "../../src/connectors/webAggregator.js";
import type { PlatformId } from "../../src/types/schema.js";

const mockServer = setupServer();
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

beforeAll(() => {
  mockServer.listen({ onUnhandledRequest: "error" });
});

afterEach(() => {
  mockServer.resetHandlers();
});

afterAll(() => {
  mockServer.close();
});

describe("Chaos Resilience & Connector Fault Isolation (MSW)", () => {
  it("retries 429 rate-limit responses and succeeds on retry", async () => {
    let attempts = 0;
    mockServer.use(
      http.get("https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts", () => {
        attempts += 1;
        if (attempts === 1) {
          return new HttpResponse("Rate limited", {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }
        return HttpResponse.json({
          posts: [
            {
              uri: "at://did:plc:abc/app.bsky.feed.post/123",
              cid: "cid-1",
              author: { handle: "dev.bsky.social" },
              record: {
                text: "Testing retry recovery on Bluesky",
                createdAt: "2026-12-01T00:00:00Z",
              },
              replyCount: 3,
              repostCount: 5,
              likeCount: 12,
            },
          ],
        });
      }),
    );

    const httpClient = new SafeHttpClient({
      dnsResolver: publicDns,
      baseBackoffMs: 10,
      maxRetries: 2,
    });
    const env = loadEnv({});
    const cache = new LruTtlCache<unknown>(50, 60_000);
    const paramsMap = new Map<PlatformId, ConnectorSearchParams>([
      [
        "bluesky",
        { query: "veriscope", subQueries: ["veriscope"], maxResults: 5 },
      ],
    ]);

    const res = await runFederatedSearch([new BlueskyConnector()], paramsMap, {
      env,
      http: httpClient,
      cache,
    });

    expect(attempts).toBe(2);
    expect(res.items.length).toBe(1);
    expect(res.platformHealth[0]?.status).toBe("ok");
  });

  it("isolates a failing platform (500) and trips circuit breaker after 3 failures", async () => {
    let ghCalls = 0;
    mockServer.use(
      http.get("https://api.github.com/search/repositories", () => {
        ghCalls += 1;
        return new HttpResponse("Internal Server Error", { status: 500 });
      }),
      http.get("https://api.github.com/search/issues", () => {
        return new HttpResponse("Internal Server Error", { status: 500 });
      }),
      http.get("https://hn.algolia.com/api/v1/search", () => {
        return HttpResponse.json({
          hits: [
            {
              objectID: "42001",
              title: "Production postmortem on database pooling",
              points: 180,
              num_comments: 65,
              author: "pg_engineer",
              created_at: "2026-12-01T10:00:00Z",
            },
          ],
        });
      }),
    );

    const httpClient = new SafeHttpClient({
      dnsResolver: publicDns,
      maxRetries: 0,
      circuitFailureThreshold: 3,
      circuitOpenDurationMs: 60_000,
    });
    const env = loadEnv({});
    const cache = new LruTtlCache<unknown>(50, 60_000);
    const paramsMap = new Map<PlatformId, ConnectorSearchParams>([
      ["github", { query: "pgpool", subQueries: ["pgpool"], maxResults: 4 }],
      [
        "hackernews",
        { query: "pgpool", subQueries: ["pgpool"], maxResults: 4 },
      ],
    ]);

    // Run 3 times with fresh cache for github to trigger circuit breaker
    for (let i = 0; i < 3; i += 1) {
      cache.clear();
      const out = await runFederatedSearch(
        [new GitHubConnector(), new HackerNewsConnector()],
        paramsMap,
        { env, http: httpClient, cache },
      );
      expect(out.items.length).toBeGreaterThan(0);
      expect(
        out.platformHealth.find((h) => h.platform === "hackernews")?.status,
      ).toBe("ok");
    }

    expect(httpClient.getCircuitState("api.github.com").isOpen).toBe(true);
    const callsBeforeShortCircuit = ghCalls;

    cache.clear();
    const afterOpen = await runFederatedSearch(
      [new GitHubConnector()],
      paramsMap,
      { env, http: httpClient, cache },
    );
    expect(ghCalls).toBe(callsBeforeShortCircuit);
    expect(afterOpen.platformHealth[0]?.status).toBe("degraded");
  });

  it("enforces global deadline and isolates timed-out connectors", async () => {
    mockServer.use(
      http.get("https://hn.algolia.com/api/v1/search", async () => {
        await mswDelay(2000);
        return HttpResponse.json({ hits: [] });
      }),
      http.get("https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts", () => {
        return HttpResponse.json({
          posts: [
            {
              uri: "at://did:plc:fast/app.bsky.feed.post/99",
              cid: "cid-fast",
              author: { handle: "fast.bsky.social" },
              record: { text: "Fast response", createdAt: "2026-12-10T00:00:00Z" },
              replyCount: 1,
              repostCount: 2,
              likeCount: 5,
            },
          ],
        });
      }),
    );

    const httpClient = new SafeHttpClient({
      dnsResolver: publicDns,
      timeoutMs: 2500,
      maxRetries: 0,
    });
    const env = loadEnv({});
    const cache = new LruTtlCache<unknown>(50, 60_000);
    const paramsMap = new Map<PlatformId, ConnectorSearchParams>([
      ["hackernews", { query: "rust", subQueries: ["rust"], maxResults: 4 }],
      ["bluesky", { query: "rust", subQueries: ["rust"], maxResults: 4 }],
    ]);

    const res = await runFederatedSearch(
      [new HackerNewsConnector(), new BlueskyConnector()],
      paramsMap,
      { env, http: httpClient, cache, globalDeadlineMs: 250 },
    );

    expect(res.items.length).toBe(1);
    expect(
      res.platformHealth.find((h) => h.platform === "bluesky")?.status,
    ).toBe("ok");
    expect(
      res.platformHealth.find((h) => h.platform === "hackernews")?.status,
    ).toBe("timeout");
  });

  it("gracefully marks connectors skipped_no_key when optional API keys are absent", async () => {
    const httpClient = new SafeHttpClient({ dnsResolver: publicDns });
    const env = loadEnv({}); // No YOUTUBE_API_KEY, no TAVILY/BRAVE/EXA/SEARXNG
    const cache = new LruTtlCache<unknown>(50, 60_000);
    const paramsMap = new Map<PlatformId, ConnectorSearchParams>([
      ["youtube", { query: "bun vs deno", subQueries: ["bun vs deno"], maxResults: 4 }],
      ["web", { query: "bun vs deno", subQueries: ["bun vs deno"], maxResults: 4 }],
    ]);

    const res = await runFederatedSearch(
      [new YouTubeConnector(), new WebAggregatorConnector()],
      paramsMap,
      { env, http: httpClient, cache },
    );

    expect(res.items).toEqual([]);
    expect(
      res.platformHealth.find((h) => h.platform === "youtube")?.status,
    ).toBe("skipped_no_key");
    expect(
      res.platformHealth.find((h) => h.platform === "web")?.status,
    ).toBe("skipped_no_key");
  });
});
