import { describe, expect, it } from "vite-plus/test";
import { BranchId, ResearchProjectId, type ExperimentSpec } from "@t3tools/contracts/research";
import {
  buildPlanRevision,
  createPlanRevisionDraft,
  editPlanRevisionDraft,
  isPlanRevisionChanged,
  type PlanRevisionDraft,
} from "./researchPlan.ts";

const branch = {
  id: BranchId.make("branch"),
  researchProjectId: ResearchProjectId.make("project"),
  title: "Wider net",
};
const spec: ExperimentSpec = {
  hypothesis: "Wider is better",
  metric: "accuracy",
  higherIsBetter: true,
  baseline: 0.87,
  baselineProtocol: "Same maps",
  comparisonBaselineMetric: "baseline_accuracy",
  splitId: "mazes",
  splitHash: "hash",
  seeds: [1, 2],
  editable: ["model.py", "train.py"],
  lockedEval: { path: "eval.py", commit: "abcdef0" },
  command: "train",
  resources: { gpus: 1, hours: 2 },
  stopRule: "minGain=0",
};
const initial = createPlanRevisionDraft(branch, spec);
const edit = (...edits: readonly Partial<PlanRevisionDraft>[]) =>
  edits
    .flatMap((change) => Object.entries(change) as [keyof PlanRevisionDraft, string][])
    .reduce((draft, [name, value]) => editPlanRevisionDraft(initial, draft, name, value), initial);
const revisedSpec = (draft: PlanRevisionDraft) =>
  buildPlanRevision(branch, spec, draft).input?.spec;

describe("research plan revisions", () => {
  it("does not hold a new metric to the old metric's baseline", () => {
    expect(revisedSpec(edit({ title: "Again" }))).toMatchObject({
      baseline: 0.87,
      comparisonBaselineMetric: "baseline_accuracy",
    });
    const loss = revisedSpec(edit({ metric: "los" }, { metric: "loss" }));
    expect(loss).toMatchObject({ metric: "loss" });
    expect(loss).not.toHaveProperty("baseline");
    expect(loss).not.toHaveProperty("comparisonBaselineMetric");

    expect(revisedSpec(edit({ metric: "loss" }, { baseline: "1.5" }))?.baseline).toBe(1.5);
    expect(revisedSpec(edit({ baseline: "1.5" }, { metric: "loss" }))?.baseline).toBe(1.5);
    // Undoing the change to the metric undoes what it did to the baseline.
    expect(edit({ metric: "loss" }, { metric: "accuracy" })).toEqual(initial);
  });

  it.each([
    [{ seeds: "1,2" }, false],
    [{ gpus: "1.00", hours: "2.0", baseline: "0.870" }, false],
    [{ editable: "model.py\n\n  train.py \n" }, false],
    [{ title: " Wider net " }, false],
    [{ seeds: "1, 2, 3" }, true],
    [{ seeds: "1, 1" }, true],
    [{ baseline: "" }, true],
    [{ baseline: "oops" }, true],
    [{ budgetGpuHours: "0" }, true],
    [{ editable: "model.py" }, true],
    [{ direction: "lower" as const }, true],
  ])("counts %o as a change: %s", (change, changed) => {
    expect(isPlanRevisionChanged(initial, edit(change))).toBe(changed);
  });
});
