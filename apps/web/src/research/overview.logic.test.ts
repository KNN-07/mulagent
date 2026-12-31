import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BackendId,
  BranchId,
  FindingId,
  ResearchRunId,
  type BackendDescription,
  type ResearchActivity,
  ResearchProjectId,
  GateId,
} from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import {
  deriveBranchBestResult,
  deriveNeedsYouItems,
  deriveProjectComputeBreakdown,
  deriveProjectOverviewStats,
  deriveRecentActivityFeed,
  deriveThreadLiveRuns,
  deriveThreadNeedsYou,
  isDormantResearchProject,
  resolveProjectStatus,
} from "./overview.logic";
import { computeGpuCapacitySummary, resolveResearchThreadSubtitle } from "./researchPresentation";

describe("overview.logic", () => {
  const snapshot = createInitialSeedSnapshots().find(
    (s) => s.project.id === WORLD_MODEL_PROJECT_ID,
  )!;

  it("detects dormant vs active projects and resolves review-gate status", () => {
    expect(isDormantResearchProject(snapshot.project)).toBe(false);
    expect(isDormantResearchProject({ goal: "   " })).toBe(true);
    expect(resolveProjectStatus(snapshot)).toBe("review-gate");
    expect(
      resolveProjectStatus({
        ...snapshot,
        project: { ...snapshot.project, goal: "" },
      }),
    ).toBe("dormant");
  });

  it("derives Needs You items, stats, and branch best result with lower-is-better and missing metrics", () => {
    const finding = { ...snapshot.findings[0]!, status: "critic-broken" } as const;
    const review = { ...snapshot, findings: [finding], gates: [] };
    expect(resolveProjectStatus(review)).toBe("review-gate");
    expect(deriveNeedsYouItems(review)).toMatchObject([{ kind: "finding-review", finding }]);
    expect(deriveProjectOverviewStats(review)).toMatchObject({
      claimsRejected: 0,
      claimsAtGate: 1,
    });

    const stats = deriveProjectOverviewStats(snapshot);
    expect(stats.branchesTotal).toBe(snapshot.branches.length);
    expect(stats.spentGpuHours).toBe(snapshot.project.spent.gpuHours);

    const branchA = snapshot.branches.find((b) => b.label === "A")!;
    const bestA = deriveBranchBestResult(snapshot, branchA.id);
    expect(bestA?.bestValue).toBe(0.776);
    expect(bestA?.bestRun?.id).toBe(ResearchRunId.make("run-a-15"));

    // Lower-is-better spec chooses the minimum measured metric and ignores missing measurements.
    const lowerBetterBranch = {
      ...branchA,
      id: BranchId.make("branch-lower"),
      spec: {
        ...branchA.spec!,
        metric: "val_bpb",
        higherIsBetter: false,
        baseline: 1.0,
      },
    };
    const lowerSnapshot = {
      ...snapshot,
      branches: [lowerBetterBranch],
      runs: [
        {
          ...snapshot.runs[0]!,
          id: ResearchRunId.make("r-1"),
          branchId: lowerBetterBranch.id,
          number: 1,
        },
        {
          ...snapshot.runs[0]!,
          id: ResearchRunId.make("r-2"),
          branchId: lowerBetterBranch.id,
          number: 2,
        },
        {
          ...snapshot.runs[0]!,
          id: ResearchRunId.make("r-3"),
          branchId: lowerBetterBranch.id,
          number: 3,
        },
      ],
      metrics: [
        { runId: ResearchRunId.make("r-1"), name: "val_bpb", value: 0.995 },
        { runId: ResearchRunId.make("r-2"), name: "val_bpb", value: 0.989 },
        // r-3 has no measurement
      ],
    };
    const bestLower = deriveBranchBestResult(lowerSnapshot, lowerBetterBranch.id);
    expect(bestLower?.bestValue).toBe(0.989);
    expect(bestLower?.bestRun?.id).toBe(ResearchRunId.make("r-2"));
    expect(bestLower?.deltaVsBaseline).toBeCloseTo(-0.011, 5);
    expect(bestLower?.measuredRunsCount).toBe(2);
    for (const change of [
      { verdict: "discard" },
      { integrity: "rejected" },
      { status: "running" },
    ] as const) {
      const runs = lowerSnapshot.runs.map((run) =>
        run.number === 2 ? { ...run, ...change } : run,
      );
      expect(
        deriveBranchBestResult({ ...lowerSnapshot, runs }, lowerBetterBranch.id)?.bestValue,
      ).toBe(0.995);
    }
    const publish = snapshot.gates.find((gate) => gate.kind === "claims")!;
    expect(deriveNeedsYouItems({ ...snapshot, findings: [], gates: [publish] })).toMatchObject([
      { kind: "gate-question", gate: publish },
    ]);
  });

  it("attributes what waits on a branch's thread, and leaves an unmatched budget gate unattributed", () => {
    const [a, b] = snapshot.branches;
    const template = snapshot.runs[0]!;
    const inputs = { seed: 1, change: "wider net", sourceCommit: "abc123" };
    const held = (id: string, branchId: BranchId) => ({
      ...template,
      ...inputs,
      id: ResearchRunId.make(id),
      branchId,
      specHash: "spec",
      status: "queued" as const,
    });
    const budget = {
      ...snapshot.gates.find((gate) => gate.kind === "question")!,
      id: GateId.make("budget"),
      kind: "budget" as const,
      nodeId: undefined,
      status: "open" as const,
      body: JSON.stringify({ ...inputs, spec: { specHash: "spec" }, gpuHours: 4 }),
    };
    const onB = (runs: typeof snapshot.runs, body = budget.body) =>
      deriveThreadNeedsYou(
        { ...snapshot, findings: [], gates: [{ ...budget, body }], runs },
        { branchId: b!.id },
      ).map((item) => item.branch?.id ?? null);
    expect(onB([held("run-a", a!.id)])).toEqual([a!.id]);
    expect(onB([held("run-b", b!.id), { ...held("run-a", a!.id), seed: 2 }])).toEqual([b!.id]);
    expect(
      deriveThreadNeedsYou(
        {
          ...snapshot,
          findings: [],
          gates: [{ ...budget, branchId: b!.id }],
          runs: [held("run-a", a!.id)],
        },
        { branchId: b!.id },
      )[0]?.branch?.id,
    ).toBe(b!.id);
    // Legacy gates cannot distinguish identical inputs on two branches or a body in another form.
    expect(onB([held("run-a", a!.id), held("run-b", b!.id)])).toEqual([null]);
    expect(onB([held("run-a", a!.id)], "Approve 4 GPU-hours")).toEqual([null]);

    const review = { ...snapshot.findings[0]!, status: "critic-passed" as const };
    const cites = (id: string, runs: ReadonlyArray<string>) => ({
      ...review,
      id: FindingId.make(id),
      evidenceRunIds: runs.map((run) => ResearchRunId.make(run)),
    });
    expect(
      deriveThreadNeedsYou(
        {
          ...snapshot,
          gates: [],
          findings: [cites("only-a", ["run-a"]), cites("both", ["run-a", "run-b"])],
          runs: [held("run-a", a!.id), held("run-b", b!.id)],
        },
        { branchId: b!.id },
      ).map((item) => [item.id, item.branch?.id]),
    ).toEqual([
      ["finding:both", b!.id],
      ["finding:only-a", a!.id],
    ]);
  });

  it("follows a branch's own active runs, then the project's, with queued runs only when none run", () => {
    const [a, b, c] = snapshot.branches;
    const run = (id: string, branchId: BranchId, status: "running" | "queued") => ({
      ...snapshot.runs[0]!,
      id: ResearchRunId.make(id),
      branchId,
      status,
    });
    const runs = [
      run("a-running", a!.id, "running"),
      run("a-queued", a!.id, "queued"),
      run("b-queued", b!.id, "queued"),
    ];
    const live = (branchId: BranchId | null) =>
      deriveThreadLiveRuns({ ...snapshot, runs }, branchId).map((entry) => entry.run.id);
    expect(live(a!.id)).toEqual(["a-running"]);
    expect(live(b!.id)).toEqual(["b-queued"]);
    expect(live(c!.id)).toEqual(["a-running"]);
    expect(live(null)).toEqual(["a-running"]);
  });

  it("groups per-run GPU hours by backend and omits untimestamped activity items", () => {
    const breakdown = deriveProjectComputeBreakdown(snapshot, snapshot.backends);
    expect(breakdown.length).toBeGreaterThan(0);
    const totalFromRuns = snapshot.runs.reduce((sum, run) => sum + run.gpuHours, 0);
    const totalFromBreakdown = breakdown.reduce((sum, row) => sum + row.gpuHours, 0);
    expect(totalFromBreakdown).toBeCloseTo(totalFromRuns, 1);

    const untimestampedNode = {
      ...snapshot.nodes[0]!,
      id: snapshot.nodes[0]!.id,
      startedAt: undefined,
      endedAt: undefined,
    };
    const feed = deriveRecentActivityFeed(
      { ...snapshot, nodes: [untimestampedNode], gates: [], runs: [], messages: [] },
      10,
    );
    expect(feed).toEqual([]);
  });

  it("distinguishes 0 free GPUs from unknown free capacity and prioritizes sidebar thread subtitles", () => {
    const fullBackends: BackendDescription[] = [
      {
        id: BackendId.make("b1"),
        kind: "ssh",
        label: "gpu-node-1",
        gpusTotal: 4,
        gpusFree: 0,
        preemptible: false,
        usdPerGpuHour: 0,
        healthy: true,
      },
      {
        id: BackendId.make("b2"),
        kind: "cloud",
        label: "modal",
        gpusTotal: 4,
        gpusFree: 2,
        preemptible: true,
        usdPerGpuHour: 2.5,
        healthy: true,
      },
    ];
    expect(computeGpuCapacitySummary(fullBackends)).toMatchObject({
      allKnown: true,
      gpusTotal: 8,
      gpusInUse: 6,
      unknownBackends: 0,
    });

    const partialUnknown: BackendDescription[] = [
      fullBackends[0]!,
      { ...fullBackends[1]!, gpusFree: undefined },
    ];
    expect(computeGpuCapacitySummary(partialUnknown)).toMatchObject({
      allKnown: false,
      gpusTotal: 8,
      gpusInUse: 4,
      unknownBackends: 1,
    });

    const baseThread: ResearchActivity["threads"][number] = {
      researchProjectId: ResearchProjectId.make("p1"),
      threadId: ThreadId.make("t1"),
      status: "running",
      runNumber: 19,
      metric: { runId: ResearchRunId.make("r19"), name: "val_bpb", value: 0.9929 },
    };
    // Question gate beats active run.
    const questionSub = resolveResearchThreadSubtitle({
      ...baseThread,
      gateId: GateId.make("g1"),
      gateKind: "question",
    });
    expect(questionSub?.tone).toBe("warning");
    expect(questionSub?.text).toContain("Waiting");

    // Claims review gate beats active run and includes measured metric.
    const claimsSub = resolveResearchThreadSubtitle({
      ...baseThread,
      gateId: GateId.make("g2"),
      gateKind: "claims",
    });
    expect(claimsSub?.tone).toBe("success");
    expect(claimsSub?.text).toContain("Ready for review");
    expect(claimsSub?.text).toContain("0.9929");

    // Active run beats plain node status.
    const runSub = resolveResearchThreadSubtitle(baseThread);
    expect(runSub?.tone).toBe("info");
    expect(runSub?.text).toContain("Run 19");
  });
});
