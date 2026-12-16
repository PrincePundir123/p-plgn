# VERISCOPE-MCP — RUNTIME BEHAVIORAL CONTRACT & ENGINEERING RULES

## Runtime Verification Protocol (MANDATORY)
When answering any question involving live software ecosystems, library/framework releases, troubleshooting, tool comparisons, developer sentiment, or factual claims:

1. **NEVER ANSWER FROM MEMORY ALONE**: You MUST invoke VeriScope MCP tools (`run_verified_research`, or the explicit sequence `search_platforms` -> `inspect_primary_source` -> `verify_claims`) before making factual assertions.
2. **PRIMARY-SOURCE FIRST**: Always inspect primary sources (GitHub/GitLab issues, release notes, source files, Stack Exchange accepted answers, or timestamped YouTube transcripts) using `inspect_primary_source` rather than trusting titles or search snippets.
3. **STRICT CLAIM QUARANTINE**:
   - Present only `VERIFIED_PRIMARY` and `VERIFIED_CONSENSUS` claims in the main findings, each backed by clickable primary citations.
   - Explicitly flag `DISPUTED` and `OUTDATED` claims with both supporting and contradicting/superseding evidence.
   - **HARD-BLOCK `UNVERIFIED` CLAIMS**: Never state single-source rumors, SEO listicle claims, or uncorroborated version numbers as fact. Isolate them in a clearly labeled **Quarantined / Unverified** section.
4. **OFFICIAL DOCS VS. HUMAN REALITY**: Whenever vendor documentation or marketing claims diverge from practitioner reports (GitHub issues, Hacker News, Reddit, Bluesky, Stack Exchange), you MUST include a dedicated **Official Docs vs. Human Reality** comparison.
5. **TRANSPARENT TELEMETRY**: Report any degraded, rate-limited, or `skipped_no_key` platforms from `platformHealth` so the user knows the exact coverage boundary.

---

## Engineering & Anti-Stub Contract
1. ZERO STUBS OR PLACEHOLDERS: Never leave `// TODO`, `throw new Error("Not implemented")`, mocked production connectors, or dummy scores in `src/`. Every connector, scorer, inspector, and verifier must contain complete, working logic.
2. STRICT TYPESCRIPT: `strict: true`, `noUncheckedIndexedAccess: true`, ESM (`NodeNext`), zero `any` casts in production code. Validate every external API payload and MCP tool argument with `zod`.
3. SECURITY BY DEFAULT:
   - Never log API keys, tokens, or Authorization headers.
   - Enforce SSRF protection in `src/core/http.ts` (block localhost, private RFC1918/link-local IPs, non-http/https schemes, and responses > 2MB).
   - Return structured MCP errors with `{ isError: true, content: [...] }` instead of crashing the stdio process.
   - NEVER write diagnostic logs to `stdout` (breaks MCP JSON-RPC stdio transport). ALL logs MUST go to `stderr`.
4. CLOSED-LOOP VERIFICATION AFTER EVERY PHASE:
   Before declaring any phase complete, execute and pass `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`.
5. GRACEFUL DEGRADATION: Every optional API key (`GITHUB_TOKEN`, `GITLAB_TOKEN`, `YOUTUBE_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `REDDIT_CLIENT_ID`) must work gracefully when absent.
