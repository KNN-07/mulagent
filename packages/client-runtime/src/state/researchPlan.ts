import type {
  ExperimentSpec,
  ResearchBranch,
  ResearchRevisePlanInput,
  ResearchSnapshot,
} from "@t3tools/contracts/research";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodePlannedRisks = Schema.decodeUnknownOption(
  Schema.Struct({
    experiments: Schema.Array(
      Schema.Struct({
        risk: Schema.String,
        spec: Schema.Struct({ specHash: Schema.optional(Schema.String) }),
      }),
    ),
  }),
);

/** The risk the planner named for this exact plan. A revised plan has none of its own. */
export function researchPlanRisk(
  artifacts: ResearchSnapshot["stageArtifacts"],
  spec: Pick<ExperimentSpec, "specHash">,
): string | undefined {
  if (!spec.specHash) return undefined;
  for (const artifact of artifacts ?? []) {
    if (artifact.kind !== "specs") continue;
    const plan = Option.getOrUndefined(decodePlannedRisks(artifact.output));
    const planned = plan?.experiments.find((entry) => entry.spec.specHash === spec.specHash);
    if (planned) return planned.risk.trim() || undefined;
  }
  return undefined;
}

export function canReviseResearchPlan(branch: Pick<ResearchBranch, "kind" | "spec">): boolean {
  return branch.kind !== "lean" && branch.spec?.frozenAt !== undefined;
}

/** A revision as typed: every field is text until it is submitted. */
export interface PlanRevisionDraft {
  readonly title: string;
  readonly hypothesis: string;
  readonly metric: string;
  readonly direction: "higher" | "lower";
  readonly baseline: string;
  readonly baselineProtocol: string;
  readonly splitId: string;
  readonly evalPath: string;
  readonly evalCommit: string;
  readonly seeds: string;
  readonly stopRule: string;
  readonly editable: string;
  readonly command: string;
  readonly gpus: string;
  readonly hours: string;
  readonly budgetGpuHours: string;
}

export type PlanRevisionError = "required" | "number" | "whole-number" | "positive" | "seeds";
export type PlanRevisionErrors = {
  -readonly [Field in keyof PlanRevisionDraft]?: PlanRevisionError | undefined;
};

export function createPlanRevisionDraft(
  branch: Pick<ResearchBranch, "title" | "killRule">,
  spec: ExperimentSpec,
): PlanRevisionDraft {
  return {
    title: branch.title,
    hypothesis: spec.hypothesis,
    metric: spec.metric,
    direction: spec.higherIsBetter ? "higher" : "lower",
    baseline: spec.baseline === undefined ? "" : String(spec.baseline),
    baselineProtocol: spec.baselineProtocol ?? "",
    splitId: spec.splitId ?? "",
    evalPath: spec.lockedEval?.path ?? "",
    evalCommit: spec.lockedEval?.commit ?? "",
    seeds: spec.seeds.join(", "),
    // A rule edited on the branch replaces the frozen one, so it is the one to carry over.
    stopRule: branch.killRule ?? spec.stopRule ?? "",
    editable: spec.editable.join("\n"),
    command: spec.command,
    gpus: String(spec.resources.gpus),
    hours: String(spec.resources.hours),
    budgetGpuHours: "",
  };
}

/**
 * Applies one edit. A baseline is a score on one metric, so the inherited one leaves the form with
 * its metric and returns with it. A baseline typed for the new metric stays.
 */
export function editPlanRevisionDraft<Name extends keyof PlanRevisionDraft>(
  initial: PlanRevisionDraft,
  draft: PlanRevisionDraft,
  name: Name,
  value: PlanRevisionDraft[Name],
): PlanRevisionDraft {
  const next = { ...draft, [name]: value };
  if (name !== "metric") return next;
  const inherited = initial.metric.trim();
  const was = draft.metric.trim() === inherited;
  const is = next.metric.trim() === inherited;
  if (was && !is && sameValue(draft.baseline, initial.baseline)) return { ...next, baseline: "" };
  if (!was && is && !draft.baseline.trim()) return { ...next, baseline: initial.baseline };
  return next;
}

function parseNumber(text: string): number | undefined {
  return text.trim() ? Number(text) : undefined;
}

function sameValue(a: string, b: string) {
  return Object.is(parseNumber(a), parseNumber(b));
}

function parseEditable(text: string): readonly string[] {
  return text
    .split("\n")
    .map((path) => path.trim())
    .filter(Boolean);
}

const NUMBERS = ["baseline", "gpus", "hours", "budgetGpuHours"] as const;

/** Whether the plan itself differs, so that respacing a list or writing 1 as 1.0 does not count. */
export function isPlanRevisionChanged(before: PlanRevisionDraft, after: PlanRevisionDraft) {
  return (Object.keys(before) as (keyof PlanRevisionDraft)[]).some((field) => {
    const [a, b] = [before[field], after[field]];
    if (a.trim() === b.trim()) return false;
    if ((NUMBERS as readonly string[]).includes(field)) {
      const [left, right] = [parseNumber(a), parseNumber(b)];
      return Number.isNaN(left) || Number.isNaN(right) || left !== right;
    }
    if (field === "seeds") {
      const [left, right] = [parseSeeds(a), parseSeeds(b)];
      return !left || !right || left.join() !== right.join();
    }
    if (field === "editable") return parseEditable(a).join("\n") !== parseEditable(b).join("\n");
    return true;
  });
}

function parseSeeds(text: string): readonly number[] | undefined {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  const seeds = parts.map((part) => (/^-?\d+$/.test(part) ? Number(part) : Number.NaN));
  return seeds.length > 0 &&
    seeds.every((seed) => Number.isSafeInteger(seed)) &&
    new Set(seeds).size === seeds.length
    ? seeds
    : undefined;
}

const REQUIRED = [
  "title",
  "hypothesis",
  "metric",
  "baselineProtocol",
  "splitId",
  "evalPath",
  "evalCommit",
  "seeds",
  "stopRule",
  "command",
  "gpus",
  "hours",
] as const satisfies readonly (keyof PlanRevisionDraft)[];

/** The request for a revised plan, or the fields to correct. The server checks the rest. */
export function buildPlanRevision(
  branch: Pick<ResearchBranch, "id" | "researchProjectId">,
  spec: ExperimentSpec,
  draft: PlanRevisionDraft,
):
  | { readonly input: ResearchRevisePlanInput; readonly errors?: undefined }
  | { readonly input?: undefined; readonly errors: PlanRevisionErrors } {
  const errors: PlanRevisionErrors = {};
  const baseline = parseNumber(draft.baseline);
  if (baseline !== undefined && !Number.isFinite(baseline)) errors.baseline = "number";
  const gpus = Number(draft.gpus);
  if (!Number.isSafeInteger(gpus) || gpus < 0) errors.gpus = "whole-number";
  const hours = Number(draft.hours);
  if (!Number.isFinite(hours) || hours <= 0) errors.hours = "positive";
  const budgetGpuHours = parseNumber(draft.budgetGpuHours);
  if (budgetGpuHours !== undefined && !(Number.isFinite(budgetGpuHours) && budgetGpuHours >= 0))
    errors.budgetGpuHours = "number";
  const seeds = parseSeeds(draft.seeds);
  if (!seeds) errors.seeds = "seeds";
  for (const field of REQUIRED) if (!draft[field].trim()) errors[field] = "required";
  if (!seeds || Object.keys(errors).length > 0) return { errors };

  const {
    frozenAt: _frozenAt,
    specHash: _specHash,
    baseline: _baseline,
    splitHash,
    comparisonBaselineMetric,
    ...kept
  } = spec;
  const metric = draft.metric.trim();
  const splitId = draft.splitId.trim();
  return {
    input: {
      researchProjectId: branch.researchProjectId,
      branchId: branch.id,
      title: draft.title.trim(),
      ...(budgetGpuHours === undefined ? {} : { budgetGpuHours }),
      spec: {
        ...kept,
        hypothesis: draft.hypothesis.trim(),
        metric,
        higherIsBetter: draft.direction === "higher",
        ...(baseline === undefined ? {} : { baseline }),
        baselineProtocol: draft.baselineProtocol.trim(),
        splitId,
        // Both describe the original split or metric, so neither survives a change to it.
        ...(splitHash && splitId === spec.splitId ? { splitHash } : {}),
        ...(comparisonBaselineMetric && metric === spec.metric ? { comparisonBaselineMetric } : {}),
        lockedEval: { path: draft.evalPath.trim(), commit: draft.evalCommit.trim() },
        seeds,
        stopRule: draft.stopRule.trim(),
        editable: parseEditable(draft.editable),
        command: draft.command.trim(),
        resources: { ...spec.resources, gpus, hours },
      },
    },
  };
}
