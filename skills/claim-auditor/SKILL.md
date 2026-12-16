---
name: claim-auditor
description: Structured deep verification rubric for auditing technical, release, pricing, and sentiment claims using VeriScope MCP tools.
---

# Claim Auditor Skill

Use this rubric whenever auditing claims, comparing tools, or investigating breaking changes across live multi-platform sources.

## Step 1: Decompose Into Atomic Claims
Break compound statements into single, falsifiable atomic claims. Preserve exact version numbers, dates, and performance metrics.

## Step 2: Gather Multi-Platform Evidence
Call `search_platforms` (or `run_verified_research`) across primary technical platforms (GitHub, GitLab, Stack Exchange) and human practitioner forums (Hacker News, Reddit, Bluesky, YouTube).

## Step 3: Deep-Inspect Primary Sources
Never rely on titles or search snippets alone. Call `inspect_primary_source` on:
- GitHub/GitLab issue threads and release tags
- YouTube videos (verify the timestamped transcript body, not the clickbait title)
- Official documentation pages

## Step 4: Apply the 5-State Verification Rubric
Call `verify_claims` and enforce strict status boundaries:
- **VERIFIED_PRIMARY**: Directly confirmed by primary code, release notes, official docs, accepted Q&A, or timestamped transcript with zero contradictions.
- **VERIFIED_CONSENSUS**: Corroborated by at least 2 independent root domains/platforms (same author or mirror never counts twice).
- **DISPUTED**: Contradicted by credible primary or community evidence.
- **OUTDATED**: Previously true, but deprecated, removed, or superseded by newer primary evidence.
- **UNVERIFIED**: Backed only by SEO spam, a single non-primary post, or referencing a non-existent version/entity. MUST be quarantined and never stated as fact.
