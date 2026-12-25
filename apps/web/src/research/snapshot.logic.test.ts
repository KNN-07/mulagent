import { ResearchRunId, WorkflowNodeId } from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots } from "./fixtures/mockSeedData";
import { comparisonTables, venueChecklist, workedDuration } from "./snapshot.logic";

describe("research snapshot summaries", () => {
  it("counts distinct work intervals and excludes idle gaps", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const { endedAt: _end, ...node } = snapshot.nodes[0]!;
    expect(
      workedDuration(
        {
          ...snapshot,
          nodes: [
            {
              ...node,
              status: "done",
              startedAt: "2026-01-01T00:00:00Z",
              endedAt: "2026-01-01T01:00:00Z",
            },
            {
              ...node,
              id: WorkflowNodeId.make("overlap"),
              status: "done",
              startedAt: "2026-01-01T00:45:00Z",
              endedAt: "2026-01-01T01:15:00Z",
            },
            {
              ...node,
              id: WorkflowNodeId.make("running"),
              status: "running",
              startedAt: "2026-01-01T02:00:00Z",
            },
          ],
        },
        Date.parse("2026-01-01T02:30:00Z"),
      ),
    ).toBe(105 * 60_000);
  });

  it("groups trusted results by the spec's axis and compares matched measurements", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const branch = snapshot.branches.find((candidate) => candidate.spec)!;
    const runs = [1, 2, 3].map((n) => ({
      ...snapshot.runs[0]!,
      id: ResearchRunId.make(`run-${n}`),
      branchId: branch.id,
      number: n,
      status: "finished" as const,
      integrity: n === 3 ? ("rejected" as const) : ("trusted" as const),
    }));
    expect(
      comparisonTables({
        ...snapshot,
        branches: [
          {
            ...branch,
            spec: {
              ...branch.spec!,
              metric: "latency",
              comparisonAxis: "batch_size",
              comparisonBaselineMetric: "baseline_latency",
            },
          },
        ],
        runs,
        metrics: runs.flatMap((run) => [
          { runId: run.id, name: "batch_size", value: 32 },
          { runId: run.id, name: "latency", value: 999, step: 99, split: "train" as const },
          {
            runId: run.id,
            name: "latency",
            value: 10 * run.number,
            step: 1,
            split: "holdout" as const,
          },
          { runId: run.id, name: "baseline_latency", value: 20 * run.number },
        ]),
      }),
    ).toEqual([
      {
        branchId: branch.id,
        axis: "batch_size",
        metric: "latency",
        rows: [{ axisValue: 32, treatmentValue: 15, baselineValue: 30 }],
      },
    ]);
  });

  it("requires ledger evidence for checklist items", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const finding = snapshot.findings[0]!;
    const run = snapshot.runs[0]!;
    const claim = {
      ...finding,
      evidenceRunIds: [run.id],
      caveats: ["Only validated on a small benchmark"],
      ciMetricRefs: {
        lower: { runId: run.id, name: "lower" },
        upper: { runId: run.id, name: "upper" },
      },
    };
    expect(
      venueChecklist(
        {
          ...snapshot,
          runs: [
            { ...run, backendId: snapshot.backends[0]!.id, endedAt: run.createdAt, gpuHours: 1 },
          ],
          metrics: [
            { runId: run.id, name: "lower", value: 1 },
            { runId: run.id, name: "upper", value: 2 },
          ],
        },
        claim,
      ),
    ).toEqual([
      { id: "error-bars", present: false },
      { id: "compute", present: true },
      { id: "limitations", present: true },
    ]);
  });
});
