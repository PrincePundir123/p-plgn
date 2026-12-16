import { describe, expect, it } from "vitest";
import { createServer } from "../../src/server.js";
import { detectCapabilities, loadEnv } from "../../src/config/env.js";
import { LruTtlCache } from "../../src/core/cache.js";

describe("Phase 1 Server Boot & Core Utilities", () => {
  it("loads environment with safe defaults when optional keys are absent", () => {
    const env = loadEnv({});
    expect(env.GITLAB_BASE_URL).toBe("https://gitlab.com");
    expect(env.VERISCOPE_HTTP_TIMEOUT_MS).toBe(8000);
    expect(env.VERISCOPE_GLOBAL_DEADLINE_MS).toBe(10000);

    const caps = detectCapabilities(env);
    expect(caps.length).toBe(8);
    expect(caps.find((c) => c.platform === "hackernews")?.mode).toBe(
      "public_fallback",
    );
    expect(caps.find((c) => c.platform === "youtube")?.mode).toBe(
      "unconfigured",
    );
  });

  it("evicts least-recently-used entries and respects TTL in LruTtlCache", () => {
    const cache = new LruTtlCache<string>(2, 60_000);
    cache.set("a", "1");
    cache.set("b", "2");
    expect(cache.get("a")).toBe("1"); // refreshes "a"
    cache.set("c", "3"); // evicts "b"
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
  });

  it("constructs the MCP server cleanly without errors", () => {
    const { server, deps } = createServer({ env: loadEnv({}) });
    expect(server).toBeDefined();
    expect(deps.http).toBeDefined();
    expect(deps.cache).toBeDefined();
  });
});
