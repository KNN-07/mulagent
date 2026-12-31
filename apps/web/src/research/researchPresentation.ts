import type {
  ApprovalMode,
  BackendDescription,
  BranchStatus,
  Finding,
  IntegrityVerdict,
  JobState,
  JobStatus,
  LeanClaim,
  NodeStatus,
  ResearchActivity,
  Run,
  RunMetric,
  RunVerdict,
  ScaleRung,
} from "@t3tools/contracts/research";
import { parsePlaceholders, selectMetricForRun } from "@t3tools/research-report/placeholders";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { mSource, msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import type { LineageTone } from "./lineage.logic";

export type ResearchBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "info"
  | "success"
  | "warning"
  | "error";

export const APPROVAL_MODE_LABELS: Record<ApprovalMode, string | Msg> = {
  "ask-always": msg("Ask at every step"),
  "ask-risky": msg("Ask for risky actions"),
  autonomous: msg("Autonomous"),
};

export const BRANCH_STATUS_LABELS: Record<BranchStatus, string | Msg> = {
  running: msg({ context: "research branch status" })`Running`,
  promoted: msg({ context: "research branch status" })`Promoted`,
  done: msg({ context: "research branch status" })`Done`,
  pruned: msg({ context: "research branch status" })`Pruned`,
  failed: msg({ context: "research branch status" })`Failed`,
  skipped: msg({ context: "research workflow node status" })`Skipped`,
};

export const NODE_STATUS_LABELS: Record<NodeStatus, string | Msg> = {
  pending: msg({ context: "research workflow node status" })`Planned`,
  running: msg({ context: "research workflow node status" })`Running`,
  "waiting-gate": msg({ context: "research workflow node status" })`Ready for review`,
  "waiting-question": msg({ context: "research workflow node status" })`Waiting on you`,
  done: msg({ context: "research workflow node status" })`Done`,
  failed: msg({ context: "research workflow node status" })`Failed`,
  pruned: msg({ context: "research workflow node status" })`Pruned`,
  skipped: msg({ context: "research workflow node status" })`Skipped`,
};

export const JOB_STATE_LABELS: Record<JobState, string | Msg> = {
  queued: msg({ context: "compute job state" })`Queued`,
  running: msg({ context: "compute job state" })`Running`,
  succeeded: msg({ context: "compute job state" })`Succeeded`,
  failed: msg({ context: "compute job state" })`Failed`,
  cancelled: msg({ context: "compute job state" })`Cancelled`,
  unknown: msg({ context: "compute job state" })`Unknown`,
};

export const SCALE_RUNG_LABELS: Record<ScaleRung, string | Msg> = {
  toy: msg({ context: "experiment scale ladder rung" })`toy`,
  small: msg({ context: "experiment scale ladder rung" })`small`,
  target: msg({ context: "experiment scale ladder rung" })`target`,
};

const RUN_VERDICT_LABELS: Record<RunVerdict, string | Msg> = {
  keep: msg({ context: "experiment run verdict" })`keep`,
  discard: msg({ context: "experiment run verdict" })`discard`,
  crash: msg({ context: "experiment run verdict" })`crash`,
  "checks-failed": msg({ context: "experiment run verdict" })`checks failed`,
  pending: msg({ context: "experiment run verdict" })`running`,
};

export const FINDING_STATUS_LABELS: Record<Finding["status"], string | Msg> = {
  draft: msg({ context: "research claim status" })`Draft`,
  "critic-passed": msg({ context: "research claim status" })`Ready for review`,
  "critic-broken": msg({ context: "research claim status" })`Critic broke claim`,
  approved: msg({ context: "research claim status" })`Approved`,
  rejected: msg({ context: "research claim status" })`Rejected`,
  "sent-back": msg({ context: "research claim status" })`Sent back`,
};

export const INTEGRITY_VERDICT_LABELS: Record<IntegrityVerdict, string | Msg> = {
  trusted: msg({ context: "experiment integrity verdict" })`trusted`,
  preliminary: msg({ context: "experiment integrity verdict" })`preliminary`,
  rejected: msg({ context: "experiment integrity verdict" })`rejected`,
  unchecked: msg({ context: "experiment integrity verdict" })`unchecked`,
};

export const RUN_STATUS_LABELS: Record<Run["status"], string | Msg> = {
  queued: JOB_STATE_LABELS.queued,
  running: JOB_STATE_LABELS.running,
  finished: msg({ context: "experiment run status" })`Finished`,
  failed: JOB_STATE_LABELS.failed,
  cancelled: JOB_STATE_LABELS.cancelled,
};

export const SPLIT_LABELS: Record<NonNullable<RunMetric["split"]>, string | Msg> = {
  holdout: msg({ context: "dataset split" })`Holdout`,
  test: msg({ context: "dataset split" })`Test`,
  val: msg({ context: "dataset split" })`Validation`,
  train: msg({ context: "dataset split" })`Train`,
};

export const LEAN_STATUS_LABELS: Record<LeanClaim["status"], string | Msg> = {
  open: msg({ context: "Lean theorem proof status" })`Open`,
  proven: msg({ context: "Lean theorem proof status" })`Proven`,
  disproved: msg({ context: "Lean theorem proof status" })`Disproved`,
  rejected: msg({ context: "Lean theorem proof status" })`Rejected`,
};

export function branchStatusBadgeVariant(status: BranchStatus): ResearchBadgeVariant {
  switch (status) {
    case "running":
      return "info";
    case "promoted":
      return "success";
    case "done":
      return "secondary";
    case "pruned":
    case "skipped":
      return "outline";
    case "failed":
      return "error";
  }
}

export function nodeStatusBadgeVariant(status: NodeStatus): ResearchBadgeVariant {
  switch (status) {
    case "running":
      return "info";
    case "waiting-gate":
      return "success";
    case "waiting-question":
      return "warning";
    case "done":
      return "secondary";
    case "failed":
      return "error";
    case "pruned":
    case "skipped":
    case "pending":
      return "outline";
  }
}

export function jobStateBadgeVariant(state: JobState): ResearchBadgeVariant {
  switch (state) {
    case "running":
      return "success";
    case "queued":
      return "warning";
    case "succeeded":
      return "secondary";
    case "failed":
      return "error";
    case "cancelled":
    case "unknown":
      return "outline";
  }
}

export function findingStatusBadgeVariant(status: Finding["status"]): ResearchBadgeVariant {
  switch (status) {
    case "approved":
    case "critic-passed":
      return "success";
    case "critic-broken":
    case "rejected":
      return "error";
    case "sent-back":
      return "warning";
    case "draft":
      return "secondary";
  }
}

export function runStatusBadgeVariant(status: Run["status"]): ResearchBadgeVariant {
  switch (status) {
    case "queued":
    case "running":
      return "info";
    case "finished":
      return "secondary";
    case "failed":
      return "error";
    case "cancelled":
      return "outline";
  }
}

export function integrityBadgeVariant(integrity: IntegrityVerdict): ResearchBadgeVariant {
  switch (integrity) {
    case "trusted":
      return "success";
    case "preliminary":
      return "warning";
    case "rejected":
      return "error";
    case "unchecked":
      return "outline";
  }
}

export function runVerdictLabel(
  run: Pick<Run, "status" | "verdict">,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    run.status === "queued" || run.status === "cancelled"
      ? JOB_STATE_LABELS[run.status]
      : RUN_VERDICT_LABELS[run.verdict],
  );
}

export function runVerdictBadgeVariant(verdict: RunVerdict): ResearchBadgeVariant {
  switch (verdict) {
    case "keep":
      return "success";
    case "crash":
    case "checks-failed":
      return "error";
    case "pending":
      return "info";
    case "discard":
      return "secondary";
  }
}

export const LINEAGE_LANE_BG: Record<LineageTone, string> = {
  main: "bg-muted-foreground",
  info: "bg-info",
  guest: "bg-guest",
  muted: "bg-muted-foreground/50",
  success: "bg-success",
  warning: "bg-warning",
};

export function formatRunDuration(elapsedMs: number, resolve: MessageResolver = mSource): string {
  return !Number.isFinite(elapsedMs) || elapsedMs <= 0
    ? resolve(msg`${{ seconds: 0 }}s`)
    : formatDuration(elapsedMs, resolve);
}

/** Time a run spent running, up to `endMs`. Queue time counts only while no job recorded a start. */
export function runDurationMs(
  run: Pick<Run, "createdAt" | "endedAt">,
  job: Pick<JobStatus, "startedAt"> | undefined,
  endMs = Date.parse(run.endedAt ?? ""),
): number | undefined {
  const elapsed = endMs - Date.parse(job?.startedAt ?? run.createdAt);
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : undefined;
}

export function formatMetricValue(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

function isRateMetric(metricName: string | undefined): boolean {
  return /(?:^|[./_:-])(?:acc|accuracy|success|error_rate|win_rate|hit_rate|pass_rate)(?:$|[./_:-])/i.test(
    metricName ?? "",
  );
}

export function formatMetricCompact(value: number | null | undefined, metricName?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (isRateMetric(metricName) && value >= 0 && value <= 1) {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (value !== 0 && Math.abs(value) < 0.0001) return value.toExponential(3);
  if (Math.abs(value) >= 100) return value.toFixed(1);
  if (Math.abs(value) >= 10) return value.toFixed(2);
  return value.toFixed(4);
}

/** A change in the unit `formatMetricCompact` shows the value in: percentage points for rates. */
export function formatMetricDelta(delta: number, metricName?: string): string {
  const sign = delta >= 0 ? "+" : "";
  return isRateMetric(metricName) && Math.abs(delta) <= 1
    ? `${sign}${(delta * 100).toFixed(1)} pp`
    : `${sign}${formatMetricCompact(delta)}`;
}

/** Agents cite ledger values as `{{metric:<runId>:<name>}}`. People read the recorded number. */
export function resolveMetricPlaceholders(
  text: string,
  metrics: ReadonlyArray<RunMetric>,
  resolve: MessageResolver = mSource,
): string {
  let resolved = "";
  let cursor = 0;
  for (const token of parsePlaceholders(text)) {
    const metric = selectMetricForRun(metrics, token.runId, token.name);
    resolved += text.slice(cursor, token.start);
    cursor = token.end;
    if (metric && Number.isFinite(metric.value)) {
      resolved += formatMetricCompact(metric.value, metric.name);
    } else {
      resolved += token.name ? resolve(msg`[${{ metric: token.name }} unavailable]`) : token.raw;
    }
  }
  return resolved + text.slice(cursor);
}

export function formatShortRelativeAge(isoDate: string | undefined, referenceMs: number): string {
  if (!isoDate) return "";
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return "";
  const diffMinutes = Math.max(0, Math.round((referenceMs - parsed) / 60_000));
  if (diffMinutes < 1) return "now";
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.round(diffHours / 24)}d`;
}

export interface GpuCapacitySummary {
  readonly allKnown: boolean;
  readonly gpusTotal: number;
  readonly gpusInUse: number;
  readonly knownBackends: number;
  readonly unknownBackends: number;
}

/**
 * Computes fleet GPU utilization from backend descriptions.
 * `allKnown` is true only when at least one GPU-bearing backend exists and EVERY
 * backend with `gpusTotal > 0` explicitly reports `gpusFree`.
 */
export function computeGpuCapacitySummary(
  backends: ReadonlyArray<BackendDescription>,
): GpuCapacitySummary {
  let gpusTotal = 0;
  let gpusInUse = 0;
  let knownBackends = 0;
  let unknownBackends = 0;

  for (const backend of backends) {
    if (backend.gpusTotal <= 0) continue;
    gpusTotal += backend.gpusTotal;
    if (backend.gpusFree === undefined) {
      unknownBackends += 1;
    } else {
      knownBackends += 1;
      gpusInUse += Math.max(0, backend.gpusTotal - Math.min(backend.gpusTotal, backend.gpusFree));
    }
  }

  return {
    allKnown: gpusTotal > 0 && unknownBackends === 0,
    gpusTotal,
    gpusInUse,
    knownBackends,
    unknownBackends,
  };
}

export type ThreadSubtitleTone = "warning" | "success" | "info" | "muted" | "error";

export interface ResearchThreadSubtitle {
  readonly text: string;
  readonly tone: ThreadSubtitleTone;
  readonly iconKind: "gate-review" | "gate-question" | "running" | "done" | "error" | "muted";
}

/**
 * Resolves the secondary research status line shown beneath a thread title in the sidebar.
 * Priority: open gate (question vs claims review) > active run + measured metric > node status.
 */
export function resolveResearchThreadSubtitle(
  activity: ResearchActivity["threads"][number] | undefined,
  resolve: MessageResolver = mSource,
): ResearchThreadSubtitle | null {
  if (!activity) return null;

  const metricPart = activity.metric
    ? `${activity.metric.name} ${formatMetricCompact(activity.metric.value, activity.metric.name)}`
    : null;

  if (activity.gateId !== undefined) {
    if (activity.gateKind === "claims") {
      return {
        text: metricPart
          ? resolve(msg`Ready for review · ${{ metric: metricPart }}`)
          : resolve(msg("Ready for review")),
        tone: "success",
        iconKind: "gate-review",
      };
    }
    return {
      text: resolve(msg("Waiting · one question for you")),
      tone: "warning",
      iconKind: "gate-question",
    };
  }

  if (activity.runNumber !== undefined) {
    return {
      text: metricPart
        ? resolve(msg`Run ${{ number: activity.runNumber }} · ${{ metric: metricPart }}`)
        : resolve(msg`Run ${{ number: activity.runNumber }}`),
      tone: activity.status === "running" ? "info" : "muted",
      iconKind: activity.status === "running" ? "running" : "done",
    };
  }

  const statusLabel = resolve(NODE_STATUS_LABELS[activity.status]);
  const text = metricPart ? `${statusLabel} · ${metricPart}` : statusLabel;
  switch (activity.status) {
    case "waiting-question":
      return { text, tone: "warning", iconKind: "gate-question" };
    case "waiting-gate":
      return { text, tone: "success", iconKind: "gate-review" };
    case "running":
      return { text, tone: "info", iconKind: "running" };
    case "done":
      return { text, tone: "muted", iconKind: "done" };
    case "failed":
      return { text, tone: "error", iconKind: "error" };
    case "pruned":
    case "skipped":
    case "pending":
      return { text, tone: "muted", iconKind: "muted" };
  }
}
