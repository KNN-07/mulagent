import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BranchId,
  ExperimentSpec,
  Gate,
  JobStatus,
  ResearchActivity,
  ResearchArtifact,
  ResearchBranch,
  ResearchSnapshot,
  Run,
  RunMetric,
} from "@t3tools/contracts/research";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type ThreadActivity = ResearchActivity["threads"][number];

export type ResearchThreadState =
  | "running"
  | "question"
  | "ready-review"
  | "done"
  | "failed"
  | "stopped";

export function researchThreadState(activity: ThreadActivity): ResearchThreadState {
  if (activity.gateKind === "claims") return "ready-review";
  if (
    activity.gateId ||
    activity.status === "waiting-gate" ||
    activity.status === "waiting-question"
  )
    return "question";
  switch (activity.status) {
    case "pending":
    case "running":
      return "running";
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "pruned":
    case "skipped":
      return "stopped";
  }
}

export function toggleResearchOption(
  selected: readonly string[],
  option: string,
  { multiSelect, selectionLimit }: Pick<Gate, "multiSelect" | "selectionLimit">,
): readonly string[] {
  if (!multiSelect) return [option];
  if (selected.includes(option)) return selected.filter((id) => id !== option);
  if (selectionLimit !== undefined && selected.length >= selectionLimit) return selected;
  return [...selected, option];
}

export function canApproveResearchFinding(
  evidence: readonly Run["id"][],
  runs: readonly Pick<Run, "id" | "status" | "integrity">[],
): boolean {
  return (
    evidence.length > 0 &&
    evidence.every((id) =>
      runs.some(
        (run) =>
          run.id === id &&
          run.status === "finished" &&
          (run.integrity === "trusted" || run.integrity === "preliminary"),
      ),
    )
  );
}

export function computeHoldOptions(gate: Pick<Gate, "options">) {
  return {
    approve: gate.options.find((option) => option.id === "proceed"),
    cancel: gate.options.find((option) => option.id === "stop"),
  };
}

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const isJsonObject = Schema.is(JsonObject);
const decodeJsonObject = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject));

/**
 * The server writes a budget gate's body as JSON: the run's inputs and the cost it reserved. Each
 * field is read on its own, so one of an unexpected type does not hide the others.
 */
function budgetGateBody(gate: Pick<Gate, "body">) {
  const body = Option.getOrUndefined(decodeJsonObject(gate.body));
  if (!body) return undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  return {
    seed: number(body.seed),
    change: text(body.change),
    sourceCommit: text(body.sourceCommit),
    specHash: isJsonObject(body.spec) ? text(body.spec.specHash) : undefined,
    maximumUsd: number(body.maximumUsd),
    gpuHours: number(body.gpuHours),
  };
}

type GateContext = Pick<ResearchSnapshot, "nodes" | "branches" | "runs">;

export function researchGateBranchId(snapshot: GateContext, gate: Gate): BranchId | undefined {
  const nodeBranch =
    gate.nodeId && snapshot.nodes.find((node) => node.id === gate.nodeId)?.branchId;
  if (nodeBranch) return nodeBranch;
  if (gate.branchId) return gate.branchId;
  const runBranch = gate.runId && snapshot.runs.find((run) => run.id === gate.runId)?.branchId;
  if (runBranch) return runBranch;
  // Older budget gates only identify a held run through the inputs in their body.
  if (gate.kind !== "budget") return undefined;
  const held = budgetGateBody(gate);
  if (!held?.change || !held.sourceCommit || !held.specHash) return undefined;
  const { change, seed, sourceCommit, specHash } = held;
  const branchIds = new Set(
    snapshot.runs.flatMap((run) =>
      run.status === "queued" &&
      run.sourceCommit === sourceCommit &&
      run.specHash === specHash &&
      run.change === change &&
      run.seed === seed
        ? [run.branchId]
        : [],
    ),
  );
  return branchIds.size === 1 ? [...branchIds][0] : undefined;
}

export interface ResearchBudgetRequest {
  readonly branch: ResearchBranch | undefined;
  readonly change: string | undefined;
  readonly seed: number | undefined;
  readonly gpuHours: number | undefined;
  readonly maximumUsd: number | undefined;
  /** The gate's body when it is written for people rather than as JSON. */
  readonly note: string | undefined;
}

/** What a budget gate asks to spend, or nothing when its body is all there is to show. */
export function researchBudgetRequest(
  gate: Gate,
  snapshot?: GateContext,
): ResearchBudgetRequest | undefined {
  if (gate.kind !== "budget") return undefined;
  const body = budgetGateBody(gate);
  const seed = gate.budgetRequest?.seed ?? body?.seed;
  const gpuHours = gate.budgetRequest?.gpuHours ?? body?.gpuHours;
  const maximumUsd = gate.budgetRequest?.maximumUsd ?? body?.maximumUsd;
  const branchId = snapshot && researchGateBranchId(snapshot, gate);
  const branch = snapshot?.branches.find((candidate) => candidate.id === branchId);
  const run = gate.runId && snapshot?.runs.find((candidate) => candidate.id === gate.runId);
  const recognized =
    body &&
    (run || branch || body.change || [seed, gpuHours, maximumUsd].some((n) => n !== undefined));
  if (!gate.budgetRequest && !recognized) return undefined;
  return {
    branch,
    change: (run ? run.change : body?.change)?.trim() || undefined,
    seed,
    gpuHours,
    maximumUsd,
    note: body ? undefined : gate.body.trim() || undefined,
  };
}

/** GPU-hours without the noise of a division, such as 2.33 for a third of seven. */
export function formatGpuHours(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? "-" : String(Number(value.toFixed(2)));
}

export function batchResearchThreads(
  threads: readonly { readonly environmentId: EnvironmentId; readonly id: ThreadId }[],
) {
  const byEnvironment = new Map<EnvironmentId, Set<ThreadId>>();
  for (const { environmentId, id } of threads) {
    const ids = byEnvironment.get(environmentId) ?? new Set<ThreadId>();
    ids.add(id);
    byEnvironment.set(environmentId, ids);
  }
  return [...byEnvironment].flatMap(([environmentId, ids]) => {
    const threadIds = [...ids].sort();
    const batches = [];
    for (let offset = 0; offset < threadIds.length; offset += 100) {
      batches.push({ environmentId, input: { threadIds: threadIds.slice(offset, offset + 100) } });
    }
    return batches;
  });
}

/** The server refuses to read a stored artifact above this size, for a preview or a download. */
export const RESEARCH_ARTIFACT_MAX_BYTES = 10 * 1024 * 1024;

export function isActiveResearchRun(run: Pick<Run, "status">): boolean {
  return run.status === "queued" || run.status === "running";
}

export function isIncompleteResearchCollection(
  job: Pick<JobStatus, "collectionStatus"> | undefined,
): boolean {
  return job?.collectionStatus === "failed" || job?.collectionStatus === "partial";
}

export function findResearchRunJob<Job extends Pick<JobStatus, "id" | "runId">>(
  run: Pick<Run, "id" | "jobId">,
  jobs: readonly Job[],
): Job | undefined {
  return jobs.find((job) => job.runId === run.id && (!run.jobId || job.id === run.jobId));
}

/** Runs a person can act on: ones to cancel, and ended ones whose evidence can be fetched again. */
export function actionableResearchRuns(
  runs: readonly Run[],
  jobs: readonly JobStatus[],
): readonly { readonly run: Run; readonly job: JobStatus | undefined }[] {
  return runs
    .map((run) => ({ run, job: findResearchRunJob(run, jobs) }))
    .filter(
      ({ run, job }) =>
        isActiveResearchRun(run) ||
        (run.endedAt !== undefined && isIncompleteResearchCollection(job)),
    )
    .sort((a, b) => b.run.number - a.run.number);
}

/** The baseline measured in the same run, as the integrity checker pairs it, or the plan's. */
export function researchRunBaseline(
  metrics: readonly RunMetric[],
  spec: Pick<ExperimentSpec, "baseline"> | undefined,
): { readonly value: number; readonly source: "measured" | "planned" } | undefined {
  let paired: RunMetric | undefined;
  for (const metric of metrics) {
    if (metric.name !== "baseline" || metric.split !== "holdout") continue;
    if ((paired?.step ?? -1) <= (metric.step ?? -1)) paired = metric;
  }
  if (paired) return { value: paired.value, source: "measured" };
  return spec?.baseline === undefined ? undefined : { value: spec.baseline, source: "planned" };
}

/** `value - baseline`, or nothing when either is missing or was logged as NaN or infinity. */
export function researchMetricDelta(
  value: number | undefined,
  baseline: number | undefined,
): number | undefined {
  if (value === undefined || baseline === undefined) return undefined;
  const delta = value - baseline;
  return Number.isFinite(delta) ? delta : undefined;
}

const METRIC_SPLITS = ["holdout", "test", "val", "train", undefined] as const;

export function latestResearchMetricsBySplit(metrics: readonly RunMetric[]) {
  const latest = new Map<string, RunMetric>();
  for (const metric of metrics) {
    const key = JSON.stringify([metric.name, metric.split]);
    if ((latest.get(key)?.step ?? -1) <= (metric.step ?? -1)) latest.set(key, metric);
  }
  const rows = [...latest.values()].sort((a, b) => a.name.localeCompare(b.name));
  return METRIC_SPLITS.map((split) => ({
    split,
    metrics: rows.filter((metric) => metric.split === split),
  })).filter((group) => group.metrics.length > 0);
}

export function researchArtifactPreview(
  artifact: Pick<ResearchArtifact, "contentType" | "filename" | "sizeBytes">,
): "too-large" | "image" | "text" | "file" | "none" {
  if (artifact.sizeBytes > RESEARCH_ARTIFACT_MAX_BYTES) return "too-large";
  const { contentType } = artifact;
  // Both can carry script, so neither is shown even if a server labels one this way.
  if (/^(?:image\/svg\+xml|text\/html)\b/i.test(contentType)) return "none";
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("text/") || contentType === "application/json") return "text";
  if (/^(?:audio|video)\//.test(contentType) || /\.ipynb$/i.test(artifact.filename)) return "file";
  return "none";
}
