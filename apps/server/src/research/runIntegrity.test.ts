import { expect, it } from "vite-plus/test";
import {
  BranchId,
  ResearchProjectId,
  ResearchRunId,
  type ExperimentSpec,
  type Run,
} from "@t3tools/contracts/research";
import { freezeSpec } from "@t3tools/research-core";
import { evaluateFinishedRun } from "./runIntegrity.ts";

const spec = freezeSpec(
  {
    hypothesis: "A measurable change",
    metric: "score",
    higherIsBetter: true,
    seeds: [1],
    command: "python trial.py",
    resources: { gpus: 0, hours: 1 },
    editable: [],
    lockedEval: { path: "eval.py", commit: "e137c23" },
    splitHash: "frozen-split",
  } satisfies ExperimentSpec,
  "2026-01-01T00:00:00.000Z",
);
const id = ResearchRunId.make("run");
const run: Run = {
  id,
  researchProjectId: ResearchProjectId.make("project"),
  branchId: BranchId.make("branch"),
  seed: 1,
  number: 1,
  change: "test",
  status: "finished",
  verdict: "pending",
  integrity: "unchecked",
  gpuHours: 0,
  llmUsd: 0,
  checks: [],
  trackerUrls: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};
const metrics = [
  { runId: id, name: "loss", split: "train", value: 3 },
  { runId: id, name: "loss", split: "train", value: 1 },
  { runId: id, name: "score", split: "holdout", value: 3 },
  { runId: id, name: "baseline", split: "holdout", value: 2 },
] as const;
const params = {
  specHash: spec.specHash,
  command: spec.command,
  seed: 1,
  trainIds: ["train"],
  testIds: ["held-out"],
  splitHash: "frozen-split",
  lockedEvalCommit: spec.lockedEval?.commit,
};

it("rejects absent protocol evidence and requires independent verification of the evaluation pin", () => {
  expect(evaluateFinishedRun(spec, run, metrics, params, undefined, [], true).run.integrity).toBe(
    "preliminary",
  );
  for (const key of ["specHash", "command", "seed", "trainIds", "testIds", "splitHash"] as const) {
    const result = evaluateFinishedRun(
      spec,
      run,
      metrics,
      { ...params, [key]: undefined },
      undefined,
      [],
      true,
    );
    expect(result.run.integrity, key).toBe("rejected");
  }
  expect(evaluateFinishedRun(spec, run, metrics, params, undefined, [], false).run.integrity).toBe(
    "rejected",
  );
  expect(
    evaluateFinishedRun(
      spec,
      run,
      metrics,
      { ...params, testIds: params.trainIds },
      undefined,
      [],
      true,
    ).run.integrity,
  ).toBe("rejected");
});
