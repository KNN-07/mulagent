import { ExperimentSpec, type Run, type RunMetric } from "@t3tools/contracts/research";
import { checkIntegrity, hillclimbHistory, type SeedObservation } from "@t3tools/research-core";
import * as Schema from "effect/Schema";

const decodeSpec = Schema.decodeUnknownOption(ExperimentSpec);

export function validEvaluationPin(pin: NonNullable<ExperimentSpec["lockedEval"]>) {
  return (
    /^[0-9a-f]{4,64}$/i.test(pin.commit) &&
    !pin.path.includes("\\") &&
    pin.path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

export function seedObservation(
  run: Run,
  spec: ExperimentSpec,
  metrics: readonly RunMetric[],
): SeedObservation | undefined {
  const holdout = metrics.findLast((m) => m.name === spec.metric && m.split === "holdout")?.value;
  const baseline = metrics.findLast((m) => m.name === "baseline" && m.split === "holdout")?.value;
  const losses = metrics.filter((m) => m.name === "loss" && m.split === "train");
  if (
    run.seed === undefined ||
    holdout === undefined ||
    baseline === undefined ||
    losses.length < 2
  )
    return;
  return {
    seed: run.seed,
    holdout,
    baseline,
    initialLoss: losses[0]!.value,
    finalLoss: losses.at(-1)!.value,
  };
}

export function passesSetupCheck(
  step: "repro" | "preflight",
  spec: ExperimentSpec,
  metrics: readonly RunMetric[],
) {
  const holdout = (name: string) =>
    metrics.findLast((metric) => metric.name === name && metric.split === "holdout")?.value;
  const score = holdout(spec.metric);
  if (step === "repro")
    return score !== undefined && score === (spec.baseline ?? holdout("baseline"));
  const dumb = holdout("dumb_baseline");
  const tiny = metrics.filter(({ name }) => name === "tiny_batch_loss");
  const initial = metrics.find(({ name, split }) => name === "loss" && split === "train");
  return (
    score !== undefined &&
    dumb !== undefined &&
    (spec.higherIsBetter ? score > dumb : score < dumb) &&
    tiny.length >= 2 &&
    tiny.at(-1)!.value < tiny[0]!.value &&
    initial !== undefined &&
    Number.isFinite(initial.value)
  );
}

export function evaluateFinishedRun(
  spec: ExperimentSpec,
  run: Run,
  metrics: readonly RunMetric[],
  params: Record<string, unknown>,
  retainedScore: number | undefined,
  peers: readonly SeedObservation[],
  verifiedLockedEval = false,
  step?: string,
) {
  const strings = (v: unknown) =>
    new Set<string>(
      Array.isArray(v) &&
        v.every((id): id is string => typeof id === "string" && id.trim().length > 0)
        ? v
        : [],
    );
  const observation = seedObservation(run, spec, metrics);
  const recorded = decodeSpec(params.recordedSpec);
  const evidence = checkIntegrity(spec, {
    ...(recorded._tag === "Some" ? { recordedSpec: recorded.value } : {}),
    ...(typeof params.specHash === "string" ? { recordedSpecHash: params.specHash } : {}),
    ...(typeof params.command === "string" ? { command: params.command } : {}),
    ...(verifiedLockedEval && spec.lockedEval ? { lockedEvalCommit: spec.lockedEval.commit } : {}),
    ...(typeof params.splitHash === "string" ? { recordedSplitHash: params.splitHash } : {}),
    trainIds: strings(params.trainIds),
    testIds: strings(params.testIds),
    baselineTolerance: 0,
    scope: run.scope ?? "single run",
    seeds: observation && params.seed === observation.seed ? [...peers, observation] : [],
  });
  if (params.recordedSpec !== undefined && recorded._tag === "None") {
    evidence.checks[0] = { name: "spec-diff", passed: false, detail: "invalid recorded spec" };
    evidence.integrity = "rejected";
  }
  const [trial] = hillclimbHistory(
    [
      {
        runId: run.id,
        crashed: run.status !== "finished",
        checksPassed: evidence.integrity !== "rejected",
        ...(observation ? { holdout: observation.holdout } : {}),
      },
    ],
    retainedScore ?? spec.baseline ?? observation?.baseline ?? 0,
    spec.higherIsBetter,
    0,
  );
  let verdict = trial!.verdict;
  if ((step === "repro" || step === "preflight") && (verdict === "keep" || verdict === "discard")) {
    verdict = passesSetupCheck(step, spec, metrics) ? "keep" : "discard";
  }
  return {
    run: {
      ...run,
      integrity: evidence.integrity,
      checks: evidence.checks,
      scope: evidence.scope,
      verdict,
    },
    stats: evidence.stats,
  };
}
