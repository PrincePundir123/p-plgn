import { z } from "zod";

export const PlatformIdSchema = z.enum([
  "github",
  "gitlab",
  "youtube",
  "hackernews",
  "reddit",
  "bluesky",
  "stackexchange",
  "web",
]);
export type PlatformId = z.infer<typeof PlatformIdSchema>;

export const SourceTypeSchema = z.enum([
  "primary_code",
  "issue_thread",
  "video_transcript",
  "community_post",
  "official_doc",
  "qa_answer",
  "article",
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const ResearchIntentSchema = z.enum([
  "fact_check",
  "troubleshooting",
  "tool_comparison",
  "community_sentiment",
  "deep_research",
]);
export type ResearchIntent = z.infer<typeof ResearchIntentSchema>;

export const EngagementSchema = z.object({
  score: z.number().optional(),
  comments: z.number().optional(),
  upvoteRatio: z.number().min(0).max(1).optional(),
  stars: z.number().optional(),
  views: z.number().optional(),
  accepted: z.boolean().optional(),
});
export type Engagement = z.infer<typeof EngagementSchema>;

export const EvidenceScoresSchema = z.object({
  freshness: z.number().min(0).max(1),
  humanSignal: z.number().min(0).max(1),
  authority: z.number().min(0).max(1),
  spamRisk: z.number().min(0).max(1),
  relevance: z.number().min(0).max(1).default(0.5),
});
export type EvidenceScores = z.infer<typeof EvidenceScoresSchema>;

export const EvidenceItemSchema = z.object({
  id: z.string().min(1),
  platform: PlatformIdSchema,
  sourceType: SourceTypeSchema,
  title: z.string(),
  url: z.string().url(),
  canonicalUrl: z.string().url(),
  domain: z.string(),
  author: z.string().optional(),
  publishedAt: z.string().optional(),
  snippet: z.string(),
  fullText: z.string().optional(),
  engagement: EngagementSchema.default({}),
  scores: EvidenceScoresSchema,
  metadata: z
    .record(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .default({}),
  duplicateCount: z.number().int().min(0).default(0),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const ClaimCategorySchema = z.enum([
  "technical",
  "performance",
  "pricing",
  "compatibility",
  "security",
  "sentiment",
  "release",
  "general",
]);
export type ClaimCategory = z.infer<typeof ClaimCategorySchema>;

export const TemporalScopeSchema = z.enum([
  "current",
  "historical",
  "versioned",
  "timeless",
]);
export type TemporalScope = z.infer<typeof TemporalScopeSchema>;

export const AtomicClaimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(3),
  category: ClaimCategorySchema,
  temporalScope: TemporalScopeSchema,
});
export type AtomicClaim = z.infer<typeof AtomicClaimSchema>;

export const ClaimStatusSchema = z.enum([
  "VERIFIED_PRIMARY",
  "VERIFIED_CONSENSUS",
  "DISPUTED",
  "OUTDATED",
  "UNVERIFIED",
]);
export type ClaimStatus = z.infer<typeof ClaimStatusSchema>;

export const SourceReferenceSchema = z.object({
  url: z.string().url(),
  title: z.string(),
  platform: PlatformIdSchema,
  domain: z.string(),
  sourceType: SourceTypeSchema,
  publishedAt: z.string().optional(),
  excerpt: z.string().optional(),
});
export type SourceReference = z.infer<typeof SourceReferenceSchema>;

export const VerifiedClaimSchema = z.object({
  claim: AtomicClaimSchema,
  status: ClaimStatusSchema,
  confidence: z.number().min(0).max(1),
  supportingSources: z.array(SourceReferenceSchema),
  contradictingSources: z.array(SourceReferenceSchema),
  independentDomainCount: z.number().int().min(0),
  independentPlatformCount: z.number().int().min(0),
  rationale: z.string(),
});
export type VerifiedClaim = z.infer<typeof VerifiedClaimSchema>;

export const OfficialVsHumanRealitySchema = z.object({
  topic: z.string(),
  officialPosition: z.string(),
  humanReality: z.string(),
  officialSources: z.array(SourceReferenceSchema),
  humanSources: z.array(SourceReferenceSchema),
  divergenceSeverity: z.enum(["low", "medium", "high"]),
});
export type OfficialVsHumanReality = z.infer<
  typeof OfficialVsHumanRealitySchema
>;

export const PlatformHealthStatusSchema = z.enum([
  "ok",
  "degraded",
  "skipped_no_key",
  "timeout",
  "rate_limited",
  "error",
]);
export type PlatformHealthStatus = z.infer<typeof PlatformHealthStatusSchema>;

export const PlatformHealthEntrySchema = z.object({
  platform: PlatformIdSchema,
  status: PlatformHealthStatusSchema,
  itemCount: z.number().int().min(0),
  latencyMs: z.number().min(0),
  message: z.string().optional(),
});
export type PlatformHealthEntry = z.infer<typeof PlatformHealthEntrySchema>;

export const VerificationReportSchema = z.object({
  query: z.string(),
  intent: ResearchIntentSchema,
  generatedAt: z.string(),
  verifiedClaims: z.array(VerifiedClaimSchema),
  disputedClaims: z.array(VerifiedClaimSchema),
  outdatedClaims: z.array(VerifiedClaimSchema),
  droppedUnverifiedClaims: z.array(VerifiedClaimSchema),
  officialVsHumanReality: z.array(OfficialVsHumanRealitySchema),
  evidenceSummary: z.object({
    totalCollected: z.number().int().min(0),
    afterDedupeAndFilter: z.number().int().min(0),
    inspectedPrimarySources: z.number().int().min(0),
    uniqueDomains: z.number().int().min(0),
    platformsRepresented: z.array(PlatformIdSchema),
  }),
  platformHealth: z.array(PlatformHealthEntrySchema),
  telemetry: z.object({
    totalLatencyMs: z.number().min(0),
    cacheHits: z.number().int().min(0),
    subQueriesExecuted: z.array(z.string()),
  }),
  markdownSummary: z.string(),
});
export type VerificationReport = z.infer<typeof VerificationReportSchema>;

// MCP Tool Input Schemas
export const SearchPlatformsInputSchema = z.object({
  query: z.string().min(2).max(500).describe("The research question or search query."),
  platforms: z
    .array(PlatformIdSchema)
    .optional()
    .describe("Optional subset of platforms to query. Defaults to intent-weighted selection."),
  maxResultsPerPlatform: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .default(8)
    .describe("Maximum results per platform connector (1-25)."),
  freshnessDays: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional()
    .describe("Optional recency window in days."),
});
export type SearchPlatformsInput = z.infer<typeof SearchPlatformsInputSchema>;

export const InspectPrimarySourceInputSchema = z.object({
  url: z.string().url().describe("Primary source URL to inspect (GitHub, GitLab, YouTube, or Web)."),
  query: z
    .string()
    .max(500)
    .optional()
    .describe("Optional query keywords used to focus transcript windows or excerpts."),
  maxChars: z
    .number()
    .int()
    .min(500)
    .max(12000)
    .optional()
    .default(12000)
    .describe("Maximum extracted text length (capped at 12,000 characters)."),
});
export type InspectPrimarySourceInput = z.infer<
  typeof InspectPrimarySourceInputSchema
>;

export const VerifyClaimsInputSchema = z.object({
  query: z.string().min(2).max(500).describe("The overarching research query or topic."),
  claims: z
    .array(z.string().min(3).max(500))
    .min(1)
    .max(30)
    .describe("Candidate claims or statements to verify against evidence."),
  evidence: z
    .array(EvidenceItemSchema)
    .min(1)
    .max(200)
    .describe("Collected and optionally inspected EvidenceItems."),
});
export type VerifyClaimsInput = z.infer<typeof VerifyClaimsInputSchema>;

export const RunVerifiedResearchInputSchema = z.object({
  query: z.string().min(2).max(500).describe("The research question, claim, or tool to audit."),
  platforms: z
    .array(PlatformIdSchema)
    .optional()
    .describe("Optional subset of platforms to search."),
  candidateClaims: z
    .array(z.string().min(3).max(500))
    .max(20)
    .optional()
    .describe("Optional explicit claims to verify in addition to auto-extracted claims."),
  maxResultsPerPlatform: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .default(8),
  maxPrimaryInspections: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .default(4)
    .describe("Number of top primary sources to deeply inspect."),
  freshnessDays: z.number().int().min(1).max(3650).optional(),
});
export type RunVerifiedResearchInput = z.infer<
  typeof RunVerifiedResearchInputSchema
>;
