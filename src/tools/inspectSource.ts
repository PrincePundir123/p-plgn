import type { AppEnv } from "../config/env.js";
import type { LruTtlCache } from "../core/cache.js";
import type { SafeHttpClient } from "../core/http.js";
import {
  inspectPrimarySource,
  type InspectedSource,
} from "../core/inspector.js";
import type { InspectPrimarySourceInput } from "../types/schema.js";

export async function executeInspectPrimarySource(
  input: InspectPrimarySourceInput,
  deps: {
    env: AppEnv;
    http: SafeHttpClient;
    cache: LruTtlCache<unknown>;
  },
): Promise<InspectedSource> {
  const cacheKey = `inspect:${input.url}:${input.query ?? ""}:${input.maxChars}`;
  const cached = deps.cache.get(cacheKey) as InspectedSource | undefined;
  if (cached) {
    return cached;
  }

  const inspected = await inspectPrimarySource(
    input.url,
    { http: deps.http, env: deps.env },
    { query: input.query, maxChars: input.maxChars },
  );

  deps.cache.set(cacheKey, inspected);
  return inspected;
}
