import { describe, expect, it } from "vitest";
import {
  buildResearchPlan,
  classifyIntent,
  generateSubQueries,
} from "../../src/core/planner.js";

describe("Query Planner & Intent Classifier", () => {
  it("classifies intents deterministically", () => {
    expect(classifyIntent("Node.js ECONNREFUSED error in Docker")).toBe(
      "troubleshooting",
    );
    expect(classifyIntent("Bun vs Deno 2 benchmark comparison")).toBe(
      "tool_comparison",
    );
    expect(classifyIntent("Is Tailwind v4 worth it in production?")).toBe(
      "community_sentiment",
    );
    expect(classifyIntent("Did Python 3.14 remove the GIL?")).toBe(
      "fact_check",
    );
    expect(classifyIntent("SQLite WAL mode architecture overview")).toBe(
      "deep_research",
    );
  });

  it("generates complementary sub-queries including real-world caveats", () => {
    const subQueries = generateSubQueries(
      "Bun vs Deno 2",
      "tool_comparison",
    );
    expect(subQueries.length).toBeGreaterThanOrEqual(2);
    expect(subQueries[0]).toBe("Bun vs Deno 2");
    expect(subQueries[1]).toContain("drawbacks");
  });

  it("orders platforms by intent weight and respects requested platform subsets", () => {
    const troubleshootingPlan = buildResearchPlan("React hydration error fix");
    expect(troubleshootingPlan.platformWeights[0]?.platform).toBe("github");
    expect(troubleshootingPlan.platformWeights[1]?.platform).toBe(
      "stackexchange",
    );

    const subsetPlan = buildResearchPlan("React 19", ["github", "hackernews"], 10);
    expect(subsetPlan.platformWeights.map((p) => p.platform).sort()).toEqual([
      "github",
      "hackernews",
    ]);
  });
});
