import { describe, expect, it } from "vitest";
import {
  assertSafeUrl,
  CircuitOpenError,
  HttpStatusError,
  isBlockedIp,
  redactUrlSecrets,
  ResponseTooLargeError,
  SafeHttpClient,
  SsrfBlockedError,
} from "../../src/core/http.js";

describe("HTTP SSRF Protection", () => {
  it("blocks private, loopback, link-local, and reserved IPv4 addresses", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "10.255.0.5",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "192.168.1.100",
      "169.254.169.254",
      "0.0.0.0",
      "100.64.0.1",
      "224.0.0.1",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }
  });

  it("allows public IPv4 addresses", () => {
    const allowed = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1"];
    for (const ip of allowed) {
      expect(isBlockedIp(ip), `Expected ${ip} to be allowed`).toBe(false);
    }
  });

  it("blocks loopback, link-local, ULA, and IPv4-mapped private IPv6 addresses", () => {
    const blocked = [
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }
  });

  it("rejects non-http/https schemes and embedded credentials", async () => {
    await expect(assertSafeUrl("file:///etc/passwd")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(assertSafeUrl("ftp://example.com/file")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(assertSafeUrl("gopher://127.0.0.1:6379/")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(
      assertSafeUrl("https://user:pass@example.com/"),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it("rejects localhost, internal hostnames, and DNS rebinding to private IPs", async () => {
    await expect(assertSafeUrl("http://localhost:8080/admin")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(
      assertSafeUrl("http://metadata.google.internal/computeMetadata/v1/"),
    ).rejects.toThrow(SsrfBlockedError);
    await expect(
      assertSafeUrl("http://169.254.169.254/latest/meta-data/"),
    ).rejects.toThrow(SsrfBlockedError);

    // Simulated DNS rebinding attack
    const maliciousDns = async () => [{ address: "127.0.0.1", family: 4 }];
    await expect(
      assertSafeUrl("https://evil-rebind.example.com/", maliciousDns),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it("blocks SSRF via HTTP redirect to private IPs (169.254.169.254, 127.0.0.1, ::1)", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    const targets = [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080/admin",
      "http://[::1]:3000/internal",
    ];

    for (const target of targets) {
      const mockFetch: typeof fetch = async () =>
        new Response(null, {
          status: 302,
          headers: { Location: target },
        });

      const client = new SafeHttpClient({
        dnsResolver: publicDns,
        fetchImpl: mockFetch,
        maxRetries: 0,
      });

      await expect(
        client.request("https://public.example.com/redirect"),
      ).rejects.toThrow(SsrfBlockedError);
    }
  });

  it("redacts API keys and tokens from URLs and HttpStatusError messages", () => {
    const secretUrl =
      "https://www.googleapis.com/youtube/v3/search?q=test&key=AIzaSuperSecret123&token=ghp_abc";
    const redacted = redactUrlSecrets(secretUrl);
    expect(redacted).not.toContain("AIzaSuperSecret123");
    expect(redacted).not.toContain("ghp_abc");

    const err = new HttpStatusError(403, secretUrl);
    expect(err.message).not.toContain("AIzaSuperSecret123");
    expect(err.url).not.toContain("AIzaSuperSecret123");
  });

  it("rejects responses larger than the configured byte limit", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    const oversizedPayload = "x".repeat(2048);
    const mockFetch: typeof fetch = async () =>
      new Response(oversizedPayload, { status: 200 });

    const client = new SafeHttpClient({
      dnsResolver: publicDns,
      fetchImpl: mockFetch,
      maxBytes: 1024,
      maxRetries: 0,
    });

    await expect(
      client.request("https://public.example.com/large"),
    ).rejects.toThrow(ResponseTooLargeError);
  });

  it("opens the per-host circuit breaker after 3 consecutive failures", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    const mockFetch: typeof fetch = async () =>
      new Response("Internal Server Error", { status: 500 });

    const client = new SafeHttpClient({
      dnsResolver: publicDns,
      fetchImpl: mockFetch,
      maxRetries: 0,
      circuitFailureThreshold: 3,
      circuitOpenDurationMs: 60_000,
    });

    for (let i = 0; i < 3; i += 1) {
      await expect(
        client.request("https://flaky.example.com/api"),
      ).rejects.toThrow("HTTP 500");
    }

    expect(client.getCircuitState("flaky.example.com").isOpen).toBe(true);
    await expect(
      client.request("https://flaky.example.com/api"),
    ).rejects.toThrow(CircuitOpenError);
  });
});
