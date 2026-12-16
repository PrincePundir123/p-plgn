import { lookup as dnsLookupNative } from "node:dns/promises";
import net from "node:net";
import { logger } from "./logger.js";

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2MB
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_RETRIES = 2;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_DURATION_MS = 60_000;
const MAX_REDIRECTS = 3;

export class SsrfBlockedError extends Error {
  readonly code = "SSRF_BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

export class ResponseTooLargeError extends Error {
  readonly code = "RESPONSE_TOO_LARGE";
  constructor(message: string) {
    super(message);
    this.name = "ResponseTooLargeError";
  }
}

export class CircuitOpenError extends Error {
  readonly code = "CIRCUIT_OPEN";
  readonly host: string;
  constructor(host: string) {
    super(`Circuit breaker is open for host: ${host}`);
    this.name = "CircuitOpenError";
    this.host = host;
  }
}

const SENSITIVE_QUERY_PARAM_RE =
  /^(key|api[_-]?key|token|access[_-]?token|secret|client[_-]?secret|password|auth)$/i;

export function redactUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const param of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_RE.test(param)) {
        parsed.searchParams.set(param, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(
      /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|client[_-]?secret)=)[^&\s]+/gi,
      "$1[REDACTED]",
    );
  }
}

export class HttpStatusError extends Error {
  readonly status: number;
  readonly url: string;
  readonly retryAfterMs?: number;

  constructor(status: number, url: string, retryAfterMs?: number) {
    const safeUrl = redactUrlSecrets(url);
    super(`HTTP ${status} for ${safeUrl}`);
    this.name = "HttpStatusError";
    this.status = status;
    this.url = safeUrl;
    this.retryAfterMs = retryAfterMs;
  }
}

export type DnsResolver = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  const c = parts[2] ?? 0;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split("%")[0] ?? ip.toLowerCase();
  if (normalized === "::" || normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") {
    return true;
  }
  // IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (normalized.startsWith("::ffff:")) {
    const tail = normalized.slice("::ffff:".length);
    if (net.isIPv4(tail)) {
      return isPrivateIpv4(tail);
    }
    const hexParts = tail.split(":");
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0] ?? "0", 16);
      const lo = Number.parseInt(hexParts[1] ?? "0", 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpv4(ipv4);
      }
    }
  }
  // Unique local fc00::/7 (fc.. or fd..)
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]/i.test(normalized)) {
    return true;
  }
  // Multicast ff00::/8
  if (normalized.startsWith("ff")) {
    return true;
  }
  return false;
}

export function isBlockedIp(address: string): boolean {
  const cleaned = address.replace(/^\[|\]$/g, "");
  if (net.isIPv4(cleaned)) {
    return isPrivateIpv4(cleaned);
  }
  if (net.isIPv6(cleaned)) {
    return isPrivateIpv6(cleaned);
  }
  return true;
}

export async function assertSafeUrl(
  rawUrl: string,
  resolver: DnsResolver = defaultDnsResolver,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Disallowed URL scheme "${parsed.protocol}". Only http: and https: are permitted.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("URLs containing embedded credentials are blocked.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    throw new SsrfBlockedError("URL must contain a valid hostname.");
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new SsrfBlockedError(`Blocked local/internal hostname: ${hostname}`);
  }

  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(unbracketed) !== 0) {
    if (isBlockedIp(unbracketed)) {
      throw new SsrfBlockedError(`Blocked private/loopback IP address: ${unbracketed}`);
    }
    return parsed;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await resolver(hostname);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SsrfBlockedError(`DNS resolution failed for ${hostname}: ${message}`);
  }

  if (addresses.length === 0) {
    throw new SsrfBlockedError(`DNS returned no addresses for ${hostname}`);
  }

  for (const record of addresses) {
    if (isBlockedIp(record.address)) {
      throw new SsrfBlockedError(
        `Hostname ${hostname} resolved to blocked IP address ${record.address}`,
      );
    }
  }

  return parsed;
}

async function defaultDnsResolver(
  hostname: string,
): Promise<Array<{ address: string; family: number }>> {
  const results = await dnsLookupNative(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number.parseInt(headerValue, 10);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 15_000);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(diff, 15_000);
  }
  return undefined;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (!Number.isNaN(declared) && declared > maxBytes) {
      throw new ResponseTooLargeError(
        `Response Content-Length ${declared} exceeds limit of ${maxBytes} bytes.`,
      );
    }
  }

  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new ResponseTooLargeError(
            `Response body exceeded limit of ${maxBytes} bytes.`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

interface CircuitState {
  consecutiveFailures: number;
  openUntil: number;
}

export interface HttpFetchOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface HttpClientOptions {
  timeoutMs?: number;
  maxRetries?: number;
  maxBytes?: number;
  baseBackoffMs?: number;
  circuitFailureThreshold?: number;
  circuitOpenDurationMs?: number;
  dnsResolver?: DnsResolver;
  fetchImpl?: typeof fetch;
}

export interface HttpResponse {
  status: number;
  url: string;
  headers: Headers;
  text: string;
}

export class SafeHttpClient {
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxRetries: number;
  private readonly defaultMaxBytes: number;
  private readonly baseBackoffMs: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitOpenDurationMs: number;
  private readonly dnsResolver: DnsResolver;
  private readonly fetchImpl: typeof fetch;
  private readonly circuits = new Map<string, CircuitState>();

  constructor(options: HttpClientOptions = {}) {
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultMaxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.defaultMaxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;
    this.baseBackoffMs = options.baseBackoffMs ?? 300;
    this.circuitFailureThreshold =
      options.circuitFailureThreshold ?? CIRCUIT_FAILURE_THRESHOLD;
    this.circuitOpenDurationMs =
      options.circuitOpenDurationMs ?? CIRCUIT_OPEN_DURATION_MS;
    this.dnsResolver = options.dnsResolver ?? defaultDnsResolver;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  resetCircuit(host?: string): void {
    if (host) {
      this.circuits.delete(host.toLowerCase());
    } else {
      this.circuits.clear();
    }
  }

  getCircuitState(host: string): { isOpen: boolean; consecutiveFailures: number } {
    const state = this.circuits.get(host.toLowerCase());
    if (!state) return { isOpen: false, consecutiveFailures: 0 };
    const isOpen = state.openUntil > Date.now();
    return { isOpen, consecutiveFailures: state.consecutiveFailures };
  }

  private assertCircuitClosed(host: string): void {
    const key = host.toLowerCase();
    const state = this.circuits.get(key);
    if (!state) return;
    if (state.openUntil > Date.now()) {
      throw new CircuitOpenError(host);
    }
    if (state.openUntil > 0 && state.openUntil <= Date.now()) {
      // Half-open reset
      this.circuits.delete(key);
    }
  }

  private recordSuccess(host: string): void {
    this.circuits.delete(host.toLowerCase());
  }

  private recordFailure(host: string): void {
    const key = host.toLowerCase();
    const current = this.circuits.get(key) ?? {
      consecutiveFailures: 0,
      openUntil: 0,
    };
    current.consecutiveFailures += 1;
    if (current.consecutiveFailures >= this.circuitFailureThreshold) {
      current.openUntil = Date.now() + this.circuitOpenDurationMs;
      logger.warn("Circuit breaker opened for host", {
        host: key,
        consecutiveFailures: current.consecutiveFailures,
        openDurationMs: this.circuitOpenDurationMs,
      });
    }
    this.circuits.set(key, current);
  }

  async request(
    rawUrl: string,
    options: HttpFetchOptions = {},
  ): Promise<HttpResponse> {
    const parsedUrl = await assertSafeUrl(rawUrl, this.dnsResolver);
    const host = parsedUrl.hostname.toLowerCase();
    this.assertCircuitClosed(host);

    const maxRetries = options.maxRetries ?? this.defaultMaxRetries;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const maxBytes = options.maxBytes ?? this.defaultMaxBytes;

    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const res = await this.executeWithRedirects(
          parsedUrl.toString(),
          options,
          timeoutMs,
          maxBytes,
        );

        if (res.status === 429 || res.status === 503) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
          const err = new HttpStatusError(res.status, res.url, retryAfterMs);
          if (attempt < maxRetries) {
            const backoff =
              retryAfterMs ??
              this.baseBackoffMs * Math.pow(2, attempt) +
                Math.floor(Math.random() * 100);
            logger.debug("Retrying transient HTTP status", {
              host,
              status: res.status,
              attempt: attempt + 1,
              backoffMs: backoff,
            });
            await delay(backoff, options.signal);
            continue;
          }
          this.recordFailure(host);
          throw err;
        }

        if (res.status >= 500) {
          this.recordFailure(host);
          throw new HttpStatusError(res.status, res.url);
        }

        this.recordSuccess(host);
        return res;
      } catch (err) {
        if (
          err instanceof SsrfBlockedError ||
          err instanceof ResponseTooLargeError ||
          err instanceof CircuitOpenError
        ) {
          throw err;
        }
        lastError = err;
        if (err instanceof HttpStatusError) {
          throw err;
        }
        if (attempt < maxRetries && !options.signal?.aborted) {
          const backoff =
            this.baseBackoffMs * Math.pow(2, attempt) +
            Math.floor(Math.random() * 100);
          await delay(backoff, options.signal);
          continue;
        }
        this.recordFailure(host);
        throw err;
      }
    }

    this.recordFailure(host);
    throw lastError instanceof Error
      ? lastError
      : new Error(`Request failed for ${rawUrl}`);
  }

  async fetchJson<T>(
    rawUrl: string,
    options: HttpFetchOptions = {},
  ): Promise<{ status: number; data: T; headers: Headers; url: string }> {
    const res = await this.request(rawUrl, {
      ...options,
      headers: {
        Accept: "application/json",
        ...options.headers,
      },
    });

    if (res.status < 200 || res.status >= 300) {
      throw new HttpStatusError(res.status, res.url);
    }

    const parsed = JSON.parse(res.text) as T;
    return {
      status: res.status,
      data: parsed,
      headers: res.headers,
      url: res.url,
    };
  }

  private async executeWithRedirects(
    initialUrl: string,
    options: HttpFetchOptions,
    timeoutMs: number,
    maxBytes: number,
  ): Promise<HttpResponse> {
    let currentUrl = initialUrl;

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const onParentAbort = () => controller.abort();
      if (options.signal) {
        if (options.signal.aborted) {
          clearTimeout(timeoutId);
          throw new Error("Request aborted by caller signal");
        }
        options.signal.addEventListener("abort", onParentAbort, { once: true });
      }

      try {
        const response = await this.fetchImpl(currentUrl, {
          method: options.method ?? "GET",
          headers: {
            "User-Agent": "veriscope-mcp/1.0",
            ...options.headers,
          },
          body: options.body,
          redirect: "manual",
          signal: controller.signal,
        });

        if (
          response.status >= 300 &&
          response.status < 400 &&
          response.headers.get("location")
        ) {
          const location = response.headers.get("location") ?? "";
          const nextUrl = new URL(location, currentUrl).toString();
          await assertSafeUrl(nextUrl, this.dnsResolver);
          currentUrl = nextUrl;
          continue;
        }

        const text = await readBodyWithLimit(response, maxBytes);
        return {
          status: response.status,
          url: currentUrl,
          headers: response.headers,
          text,
        };
      } finally {
        clearTimeout(timeoutId);
        options.signal?.removeEventListener("abort", onParentAbort);
      }
    }

    throw new Error(`Exceeded maximum redirect depth (${MAX_REDIRECTS}) for ${initialUrl}`);
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted during retry backoff"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted during retry backoff"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
