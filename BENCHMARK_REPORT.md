# VeriScope MCP — Head-to-Head Benchmark Report

- **Dataset:** 20 multi-platform queries (Troubleshooting, Tool Comparison, Fact-Checking & Adversarial Traps, Community Sentiment)
- **Mode:** Deterministic Offline Fixture Mode
- **Generated:** 2026-12-16T01:50:26.477Z

| System | Claim Precision (%) | Unsupported / Hallucination Rate (%) | Contradiction Detection Rate (%) | Human-Signal Ratio (%) | Cross-Platform Diversity | P95 Latency (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **VeriScope (Full Pipeline)** | 100.0% | 0.0% | 100.0% | 65.7% | 1.85 | 0.60 |
| **Baseline A — Single Web Search MCP** | 55.6% | 72.7% | 0.0% | 22.4% | 0.65 | 0.02 |
| **Baseline B — Semantic Snippet MCP** | 60.0% | 90.9% | 0.0% | 34.7% | 0.95 | 0.02 |
| **Baseline C — Unfiltered Multi-Platform Dump** | 71.8% | 100.0% | 0.0% | 61.5% | 1.95 | 0.03 |

## Key Takeaways
- **Zero Hallucinations on Adversarial Traps:** VeriScope quarantines single-source rumors, SEO-slop listicles, and fabricated versions while catching clickbait YouTube title-vs-transcript contradictions and deprecated API overrides.
- **Higher Human-Signal Ratio:** Deterministic first-hand practitioner scoring (`primary_code`, `issue_thread`, `qa_answer`, `video_transcript`, peer pushback) surfaces real-world engineering reality over SEO marketing copy.
- **Low Overhead:** Pre-filtering, Jaccard deduplication, human ranking, and 5-state atomic claim verification execute in sub-millisecond P95 CPU time on top of federated network fetches.
