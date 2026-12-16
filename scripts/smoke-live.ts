import { loadEnv } from "../src/config/env.js";
import { createDefaultConnectors } from "../src/connectors/index.js";
import { LruTtlCache } from "../src/core/cache.js";
import { SafeHttpClient } from "../src/core/http.js";
import { inspectPrimarySource } from "../src/core/inspector.js";
import { executeRunVerifiedResearch } from "../src/tools/runVerifiedResearch.js";

async function main(): Promise<void> {
  // Strictly ZERO API keys in environment
  const env = loadEnv({
    VERISCOPE_LOG_LEVEL: "warn",
    VERISCOPE_HTTP_TIMEOUT_MS: "8000",
    VERISCOPE_GLOBAL_DEADLINE_MS: "12000",
  });
  const http = new SafeHttpClient({
    timeoutMs: env.VERISCOPE_HTTP_TIMEOUT_MS,
    maxRetries: 1,
  });
  const cache = new LruTtlCache<unknown>(200, 300_000);
  const connectors = createDefaultConnectors();

  const query = "Next.js App Router caching issues";
  console.log(`\n=== VeriScope Live Zero-Key Smoke Test ===`);
  console.log(`Query: "${query}"\n`);

  const report = await executeRunVerifiedResearch(
    {
      query,
      maxResultsPerPlatform: 5,
      maxPrimaryInspections: 2,
    },
    { env, http, cache, connectors },
  );

  console.log("--- Platform Health ---");
  for (const h of report.platformHealth) {
    console.log(
      `  ${h.platform.padEnd(14)} | status=${h.status.padEnd(14)} | items=${String(h.itemCount).padEnd(3)} | ${h.latencyMs}ms${h.message ? ` | ${h.message}` : ""}`,
    );
  }

  console.log("\n--- Evidence Summary ---");
  console.log(JSON.stringify(report.evidenceSummary, null, 2));

  console.log("\n--- Claim Audit Counts ---");
  console.log({
    verified: report.verifiedClaims.length,
    disputed: report.disputedClaims.length,
    outdated: report.outdatedClaims.length,
    quarantinedUnverified: report.droppedUnverifiedClaims.length,
    officialVsHumanDiffs: report.officialVsHumanReality.length,
  });

  // Live direct YouTube transcript inspection smoke test (known public technical talk)
  console.log("\n--- Live YouTube Transcript Inspection ---");
  const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const ytInspected = await inspectPrimarySource(
    ytUrl,
    { http, env },
    { query: "never gonna give", maxChars: 600 },
  );
  console.log({
    url: ytInspected.url,
    deepLinkUrl: ytInspected.deepLinkUrl,
    sourceType: ytInspected.sourceType,
    hasTranscript: ytInspected.metadata["hasTranscript"],
    segmentCount: ytInspected.metadata["segmentCount"] ?? 0,
    preview: ytInspected.extractedText.slice(0, 140),
  });

  const okPlatforms = report.platformHealth.filter((h) => h.status === "ok" && h.itemCount > 0);
  if (okPlatforms.length < 2) {
    console.error(
      `\nERROR: Expected at least 2 live zero-key platforms to return items, got ${okPlatforms.length}.`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `\nSUCCESS: ${okPlatforms.length} live zero-key platforms returned valid scored EvidenceItems.`,
  );
}

main().catch((err) => {
  console.error("Smoke test crashed:", err);
  process.exitCode = 1;
});
