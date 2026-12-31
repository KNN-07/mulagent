import { BranchId, ResearchRunId, WorkflowNodeId } from "@t3tools/contracts/research";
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
    const decision = snapshot.gates.find((gate) => gate.kind === "claims")!;
    expect(model.nodes.find((node) => node.workflowNodeId === decision.nodeId)?.gateId).toBe(
      decision.id,
    );
    const claim = snapshot.findings[0]!;
    const secondBranchRun = snapshot.runs.find((run) => run.branchId === snapshot.branches[1]!.id)!;
    const comparison = buildResearchMap({
      ...snapshot,
      findings: [{ ...claim, evidenceRunIds: [...claim.evidenceRunIds, secondBranchRun.id] }],
    });
    const sources = comparison.edges
      .filter((edge) => edge.toId === `finding:${claim.id}`)
      .map((edge) => edge.fromId);
    expect(sources).toContain(`wf:${secondBranchRun.nodeId}`);
    const firstRun = snapshot.runs.find((run) => run.id === claim.evidenceRunIds[0]);
    expect(sources).toContain(`wf:${firstRun?.nodeId}`);

    const position = (id: string) => model.nodes.find((node) => node.id === id)!;
    const backward = model.edges.filter((edge) => position(edge.toId).x < position(edge.fromId).x);
    expect(backward).toEqual([]);
    expect(new Set(model.nodes.map((node) => `${node.x},${node.y}`)).size).toBe(model.nodes.length);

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

  it("counts a step running on a promoted branch once and leaves a paused loop out", () => {
    const [promoted, paused, looping] = snapshot.branches;
    const step = snapshot.nodes.find((node) => node.branchId === promoted!.id)!;
    const model = buildResearchMap({
      ...snapshot,
      branches: [
        { ...promoted!, status: "promoted" },
        { ...paused!, status: "running", paused: true },
        { ...looping!, status: "running" },
      ],
      nodes: [
        { ...step, status: "running" },
        {
          ...step,
          id: WorkflowNodeId.make("formalize"),
          key: "formalize",
          kind: "custom",
          branchId: undefined,
          summary: undefined,
          verdict: undefined,
          parentIds: [],
        },
      ],
    });
    expect(model.counts.running).toBe(2);
    expect(model.nodes.find((node) => node.id === "wf:formalize")?.subtitle).toBe("formalize");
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
