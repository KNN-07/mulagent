import { describe, expect, it } from "vite-plus/test";
import {
  BranchId,
  ResearchProjectId,
  ResearchRunId,
  type ResearchRunDetail,
} from "@t3tools/contracts/research";
import { comparisonMetricRows, compareResearchRuns } from "./researchCompare.ts";

function detail(id: string) {
  const runId = ResearchRunId.make(id);
  return {
    run: {
      id: runId,
      branchId: BranchId.make(id),
      researchProjectId: ResearchProjectId.make("project"),
      number: 1,
      change: "",
      status: "finished",
      verdict: "keep",
      integrity: "trusted",
      checks: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      dataHash: "dataset",
      specHash: "spec",
      gpuHours: 2,
      computeUsd: 0,
      llmUsd: 0,
      trackerUrls: [],
    },
    spec: {
      hypothesis: "test",
      metric: "loss",
      higherIsBetter: false,
      seeds: [1],
      editable: [],
      command: "train",
      resources: { gpus: 1, hours: 2 },
      lockedEval: { path: "eval", commit: "abcdef0" },
      splitId: "set-1",
      splitHash: "split",
      specHash: "spec",
    },
    params: {},
    artifacts: [],
    logAvailable: false,
    metrics: [{ runId, name: "loss", split: "holdout", value: 2 }],
  } satisfies ResearchRunDetail;
}

describe("research run comparisons", () => {
  const base = detail("base");
  const target = detail("target");
  const compare = (other: ResearchRunDetail) => compareResearchRuns(base, other).compatibility;
  it("keeps a row for each held-out primary score that has no delta", () => {
    const rows = (...metrics: readonly (readonly ["base" | "target", string, number])[]) => {
      const recorded = metrics.map(([id, split, value]) => ({
        runId: { base, target }[id].run.id,
        name: "loss",
        split: split as "train" | "holdout" | "test",
        value,
      }));
      const of = (run: ResearchRunDetail) => ({
        ...run,
        metrics: recorded.filter((metric) => metric.runId === run.run.id),
      });
      return comparisonMetricRows(
        compareResearchRuns(of(base), of(target)),
        recorded,
        new Set(["loss"]),
      ).map((row) => [row.split, row.base, row.target, row.delta]);
    };
    const train = [["base", "train", 3] as const, ["target", "train", 1] as const];
    expect(rows(...train, ["base", "holdout", 2])).toEqual([
      ["holdout", 2, undefined, undefined],
      ["train", 3, 1, -2],
    ]);
    expect(rows(...train, ["base", "test", 2], ["target", "test", Number.NaN])).toEqual([
      ["test", 2, Number.NaN, undefined],
      ["train", 3, 1, -2],
    ]);
    expect(rows(...train)[0]).toEqual(["holdout", undefined, undefined, undefined]);
  });

  it("requires matching protocols across branches and distinguishes incomplete evidence", () => {
    expect(compare(target)).toEqual({ status: "compatible", reasons: [] });
    expect(compare({ ...target, spec: undefined })).toEqual({
      status: "caution",
      reasons: ["missing-evidence"],
    });
    expect(
      compare({
        ...target,
        run: { ...target.run, specHash: "new" },
        spec: { ...target.spec, specHash: "new" },
      }),
    ).toEqual({ status: "caution", reasons: ["different-spec"] });
    expect(compare({ ...target, metrics: [{ ...target.metrics[0]!, split: "test" }] })).toEqual({
      status: "incompatible",
      reasons: ["different-split"],
    });
    const training = { ...target, metrics: [{ ...target.metrics[0]!, split: "train" as const }] };
    expect(compareResearchRuns(training, training).compatibility).toEqual({
      status: "caution",
      reasons: ["missing-evidence"],
    });
    expect(compare({ ...target, params: { splitHash: "other" } })).toEqual({
      status: "incompatible",
      reasons: ["different-split-hash"],
    });
    expect(compare({ ...target, run: { ...target.run, dataHash: "other" } })).toEqual({
      status: "incompatible",
      reasons: ["different-data-hash"],
    });
  });
  it("matches abbreviated evaluator commits in either direction, ignoring hex case", () => {
    const withCommit = (commit: string) => ({
      ...target,
      spec: { ...target.spec, lockedEval: { path: "eval", commit } },
    });
    const full = withCommit("abcdef0".padEnd(40, "1"));
    const short = withCommit("ABCD");
    expect(compareResearchRuns(short, full).compatibility.status).toBe("compatible");
    expect(compareResearchRuns(full, short).compatibility.status).toBe("compatible");
    for (const invalid of ["abc", "abcdef0z"]) {
      expect(compare(withCommit(invalid)).reasons).toContain("different-eval-lock");
    }
  });
  it("accepts a shared evaluation split even when one run also reports holdout", () => {
    const left = {
      ...base,
      metrics: [...base.metrics, { ...base.metrics[0]!, split: "val" as const }],
    };
    const right = {
      ...target,
      metrics: [
        { ...target.metrics[0]!, split: "test" as const },
        { ...target.metrics[0]!, split: "val" as const },
      ],
    };
    expect(compareResearchRuns(left, right).compatibility.status).toBe("compatible");
  });
  it.each([
    [{ metric: "accuracy" }, "different-metric"],
    [{ higherIsBetter: true }, "different-direction"],
    [{ lockedEval: { path: "eval", commit: "0123456" } }, "different-eval-lock"],
    [{ splitId: "set-2" }, "different-split"],
    [{ splitHash: "other" }, "different-split-hash"],
  ] as const)("rejects a changed protocol %j", (fields, reason) => {
    expect(compare({ ...target, spec: { ...target.spec, ...fields } })).toMatchObject({
      status: "incompatible",
      reasons: expect.arrayContaining([reason]),
    });
  });
  it("matches the latest values by name and split and never emits non-finite deltas", () => {
    const metric = target.metrics[0]!;
    const result = compareResearchRuns(base, {
      ...target,
      metrics: [
        { ...metric, step: 10, value: 1 },
        { ...metric, step: 5, value: 3 },
        { ...metric, split: "train", value: 10 },
      ],
    });
    expect(result.metricDeltas).toEqual([
      { name: "loss", split: "holdout", base: 2, target: 1, delta: -1 },
    ]);
    for (const value of [NaN, Infinity, -Infinity]) {
      const invalid = compareResearchRuns(base, {
        ...target,
        metrics: [metric, { ...metric, step: 1, value }],
      });
      expect(invalid.metricDeltas).toEqual([]);
      expect(invalid.compatibility.status).toBe("caution");
    }
  });
  it("compares nested JSON by value and preserves zero costs and unknown durations", () => {
    const result = compareResearchRuns(
      { ...base, params: { removed: null, changed: [1], same: { a: 1, b: true } } },
      {
        ...target,
        params: { added: false, changed: [2], same: { b: true, a: 1 } },
        run: { ...target.run, gpuHours: 1, computeUsd: 3, endedAt: "2026-01-01T00:00:03.000Z" },
      },
    );
    expect(result.parameterDiffs).toEqual([
      { name: "removed", kind: "removed", base: null },
      { name: "changed", kind: "changed", base: [1], target: [2] },
      { name: "added", kind: "added", target: false },
    ]);
    expect(result.resourceDeltas).toEqual({ gpuHours: -1, computeUsd: 3, durationMs: 2000 });
    expect(
      compareResearchRuns(base, {
        ...target,
        run: { ...target.run, computeUsd: undefined, endedAt: undefined },
      }).resourceDeltas,
    ).toEqual({ gpuHours: 0, computeUsd: null, durationMs: null });
  });
});
