import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ExperimentSpec,
  Gate,
  JobStatus,
  ResearchActivity,
  ResearchArtifact,
  Run,
  RunMetric,
} from "@t3tools/contracts/research";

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
