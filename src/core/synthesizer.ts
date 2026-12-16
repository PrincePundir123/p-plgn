import { extractRootDomain } from "./filter.js";
import type {
  EvidenceItem,
  OfficialVsHumanReality,
  PlatformHealthEntry,
  PlatformId,
  ResearchIntent,
  VerificationReport,
  VerifiedClaim,
} from "../types/schema.js";

export interface SynthesizeParams {
  query: string;
  intent: ResearchIntent;
  allVerifiedResults: VerifiedClaim[];
  officialVsHumanReality: OfficialVsHumanReality[];
  totalCollected: number;
  filteredEvidence: EvidenceItem[];
  inspectedPrimarySources: number;
  platformHealth: PlatformHealthEntry[];
  totalLatencyMs: number;
  cacheHits: number;
  subQueriesExecuted: string[];
}

export function synthesizeReport(params: SynthesizeParams): VerificationReport {
  const verifiedClaims = params.allVerifiedResults.filter(
    (c) =>
      c.status === "VERIFIED_PRIMARY" || c.status === "VERIFIED_CONSENSUS",
  );
  const disputedClaims = params.allVerifiedResults.filter(
    (c) => c.status === "DISPUTED",
  );
  const outdatedClaims = params.allVerifiedResults.filter(
    (c) => c.status === "OUTDATED",
  );
  const droppedUnverifiedClaims = params.allVerifiedResults.filter(
    (c) => c.status === "UNVERIFIED",
  );

  const uniqueDomains = new Set(
    params.filteredEvidence.map((e) => extractRootDomain(e.domain)),
  ).size;
  const platformsRepresented = Array.from(
    new Set(params.filteredEvidence.map((e) => e.platform)),
  ) as PlatformId[];

  const md: string[] = [];
  md.push(`# VeriScope Audit Report: ${params.query}`);
  md.push(
    `**Intent:** \`${params.intent}\` | **Evidence:** ${params.filteredEvidence.length} filtered (from ${params.totalCollected} raw) across ${platformsRepresented.length} platform(s) & ${uniqueDomains} domain(s) | **Latency:** ${params.totalLatencyMs}ms`,
  );
  md.push("");

  md.push("## Verified Findings");
  if (verifiedClaims.length === 0) {
    md.push(
      "_No claims met the strict VERIFIED_PRIMARY or VERIFIED_CONSENSUS threshold._",
    );
  } else {
    for (const vc of verifiedClaims) {
      const citations = vc.supportingSources
        .slice(0, 3)
        .map((s) => `[${s.platform}:${s.domain}](${s.url})`)
        .join(", ");
      md.push(
        `- **[${vc.status} | conf ${(vc.confidence * 100).toFixed(0)}%]** ${vc.claim.statement} — ${citations}`,
      );
    }
  }
  md.push("");

  if (disputedClaims.length > 0) {
    md.push("## Disputed Claims");
    for (const dc of disputedClaims) {
      const contra = dc.contradictingSources
        .slice(0, 2)
        .map((s) => `[${s.platform}](${s.url})`)
        .join(", ");
      md.push(
        `- **[DISPUTED]** ${dc.claim.statement} — _${dc.rationale}_ Contradicting: ${contra}`,
      );
    }
    md.push("");
  }

  if (outdatedClaims.length > 0) {
    md.push("## Outdated / Superseded Claims");
    for (const oc of outdatedClaims) {
      md.push(`- **[OUTDATED]** ${oc.claim.statement} — _${oc.rationale}_`);
    }
    md.push("");
  }

  if (params.officialVsHumanReality.length > 0) {
    md.push("## Official Docs vs. Human Reality");
    for (const diff of params.officialVsHumanReality) {
      md.push(`- **Divergence (${diff.divergenceSeverity.toUpperCase()}):** ${diff.topic}`);
      md.push(`  - **Official Position:** ${diff.officialPosition}`);
      md.push(`  - **Human Reality:** ${diff.humanReality}`);
    }
    md.push("");
  }

  if (droppedUnverifiedClaims.length > 0) {
    md.push("## Quarantined Unverified Claims (Excluded from Main Answer)");
    for (const uc of droppedUnverifiedClaims) {
      md.push(`- **[UNVERIFIED]** ${uc.claim.statement} — _${uc.rationale}_`);
    }
    md.push("");
  }

  md.push("## Platform Health");
  for (const h of params.platformHealth) {
    md.push(
      `- \`${h.platform}\`: **${h.status}** (${h.itemCount} items, ${h.latencyMs}ms)${h.message ? ` — ${h.message}` : ""}`,
    );
  }

  return {
    query: params.query,
    intent: params.intent,
    generatedAt: new Date().toISOString(),
    verifiedClaims,
    disputedClaims,
    outdatedClaims,
    droppedUnverifiedClaims,
    officialVsHumanReality: params.officialVsHumanReality,
    evidenceSummary: {
      totalCollected: params.totalCollected,
      afterDedupeAndFilter: params.filteredEvidence.length,
      inspectedPrimarySources: params.inspectedPrimarySources,
      uniqueDomains,
      platformsRepresented,
    },
    platformHealth: params.platformHealth,
    telemetry: {
      totalLatencyMs: params.totalLatencyMs,
      cacheHits: params.cacheHits,
      subQueriesExecuted: params.subQueriesExecuted,
    },
    markdownSummary: md.join("\n"),
  };
}
