import { BranchId, ResearchRunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { buildResearchMap, resolveSelectedMapNodeId } from "./map.logic";

describe("map.logic", () => {
  const snapshot = createInitialSeedSnapshots().find(
    (s) => s.project.id === WORLD_MODEL_PROJECT_ID,
  )!;

  it("derives root question, branch lanes, workflow nodes, and claim diamonds with deterministic selection", () => {
    const model = buildResearchMap(snapshot, "all");
    expect(model.nodes[0]?.kind).toBe("question");
    expect(model.nodes[0]?.label).toBe(snapshot.project.goal);
    expect(model.counts.hypotheses).toBe(snapshot.branches.length);
    expect(model.nodes.some((node) => node.kind === "claim")).toBe(true);
    expect(model.edges.length).toBeGreaterThan(0);

    const claimsOnly = buildResearchMap(snapshot, "claims");
    expect(
      claimsOnly.nodes.every(
        (n) => n.kind === "question" || n.kind === "claim" || n.tone === "supported",
      ),
    ).toBe(true);

    // Preserves requested ID if still present; otherwise deterministically selects a waiting/first node.
    const selected = resolveSelectedMapNodeId(model.nodes, "missing-node-id");
    expect(selected).not.toBeNull();
    expect(model.nodes.some((n) => n.id === selected)).toBe(true);
    expect(resolveSelectedMapNodeId(model.nodes, model.nodes[0]!.id)).toBe(model.nodes[0]!.id);
  });

  it("keeps unassigned runs accessible without dropping them", () => {
    const orphanRun = {
      ...snapshot.runs[0]!,
      id: ResearchRunId.make("run-orphan"),
      branchId: BranchId.make("deleted-branch"),
    };
    const model = buildResearchMap({
      ...snapshot,
      runs: [...snapshot.runs, orphanRun],
    });
    expect(model.unassignedRunIds).toContain(orphanRun.id);
    expect(model.nodes.some((node) => node.kind === "unassigned")).toBe(true);
  });
});
