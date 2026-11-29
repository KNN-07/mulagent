import type {
  ApprovalMode,
  BackendDescription,
  BackendKind,
  BranchStatus,
  Finding,
  IntegrityVerdict,
  JobState,
  LeanClaim,
  NodeStatus,
  ResearchActivity,
  RunVerdict,
  ScaleRung,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import type { LineageTone } from "./lineage.logic";

export type ResearchBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "info"
  | "success"
  | "warning"
  | "error";

export const APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = {
  "ask-always": msg("Ask at every step"),
  "ask-risky": msg("Ask for risky actions"),
  autonomous: msg("Autonomous"),
};

export const BRANCH_STATUS_LABELS: Record<BranchStatus, string> = {
  running: msg("Running", { $context: "research branch status" }),
  promoted: msg("Promoted", { $context: "research branch status" }),
  done: msg("Done", { $context: "research branch status" }),
  pruned: msg("Pruned", { $context: "research branch status" }),
  failed: msg("Failed", { $context: "research branch status" }),
};

export const NODE_STATUS_LABELS: Record<NodeStatus, string> = {
  pending: msg("Planned", { $context: "research workflow node status" }),
  running: msg("Running", { $context: "research workflow node status" }),
  "waiting-gate": msg("Ready for review", { $context: "research workflow node status" }),
  "waiting-question": msg("Waiting on you", { $context: "research workflow node status" }),
  done: msg("Done", { $context: "research workflow node status" }),
  failed: msg("Failed", { $context: "research workflow node status" }),
  pruned: msg("Pruned", { $context: "research workflow node status" }),
  skipped: msg("Skipped", { $context: "research workflow node status" }),
};

export const JOB_STATE_LABELS: Record<JobState, string> = {
  queued: msg("Queued", { $context: "compute job state" }),
  running: msg("Running", { $context: "compute job state" }),
  succeeded: msg("Succeeded", { $context: "compute job state" }),
  failed: msg("Failed", { $context: "compute job state" }),
  cancelled: msg("Cancelled", { $context: "compute job state" }),
  unknown: msg("Unknown", { $context: "compute job state" }),
};

export const BACKEND_KIND_LABELS: Record<BackendKind, string> = {
  local: msg("Local GPU", { $context: "compute backend kind" }),
  ssh: msg("GPU server", { $context: "compute backend kind" }),
  slurm: msg("Slurm cluster", { $context: "compute backend kind" }),
  pbs: msg("PBS cluster", { $context: "compute backend kind" }),
  kubernetes: msg("Kubernetes", { $context: "compute backend kind" }),
  cloud: msg("Cloud GPU", { $context: "compute backend kind" }),
};

export const SCALE_RUNG_LABELS: Record<ScaleRung, string> = {
  toy: msg("toy", { $context: "experiment scale ladder rung" }),
  small: msg("small", { $context: "experiment scale ladder rung" }),
  target: msg("target", { $context: "experiment scale ladder rung" }),
};

export const RUN_VERDICT_LABELS: Record<RunVerdict, string> = {
  keep: msg("keep", { $context: "experiment run verdict" }),
  discard: msg("discard", { $context: "experiment run verdict" }),
  crash: msg("crash", { $context: "experiment run verdict" }),
  "checks-failed": msg("checks failed", { $context: "experiment run verdict" }),
  pending: msg("running", { $context: "experiment run verdict" }),
};

export const FINDING_STATUS_LABELS: Record<Finding["status"], string> = {
  draft: msg("Draft", { $context: "research claim status" }),
  "critic-passed": msg("Ready for review", { $context: "research claim status" }),
  "critic-broken": msg("Critic broke claim", { $context: "research claim status" }),
  approved: msg("Approved", { $context: "research claim status" }),
  rejected: msg("Rejected", { $context: "research claim status" }),
  "sent-back": msg("Sent back", { $context: "research claim status" }),
};

export const INTEGRITY_VERDICT_LABELS: Record<IntegrityVerdict, string> = {
  trusted: msg("trusted", { $context: "experiment integrity verdict" }),
  preliminary: msg("preliminary", { $context: "experiment integrity verdict" }),
  rejected: msg("rejected", { $context: "experiment integrity verdict" }),
  unchecked: msg("unchecked", { $context: "experiment integrity verdict" }),
};

export const LEAN_STATUS_LABELS: Record<LeanClaim["status"], string> = {
  open: msg("open", { $context: "Lean theorem proof status" }),
  proven: msg("proven", { $context: "Lean theorem proof status" }),
  disproved: msg("disproved", { $context: "Lean theorem proof status" }),
  rejected: msg("rejected", { $context: "Lean theorem proof status" }),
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
  muted: "bg-border",
  success: "bg-success",
  warning: "bg-warning",
};

export function formatMetricValue(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

export function formatMetricCompact(value: number | null | undefined, metricName?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  const lower = (metricName ?? "").toLowerCase();
  if (
    (lower.includes("rate") || lower.includes("acc") || lower.includes("success")) &&
    value >= 0 &&
    value <= 1
  ) {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (Math.abs(value) >= 100) return value.toFixed(1);
  if (Math.abs(value) >= 10) return value.toFixed(2);
  return value.toFixed(4);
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

export function projectMonogram(title: string): string {
  const words = title
    .split(/[^a-zA-Z0-9]+/)
    .map((word) => word.trim())
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`.toUpperCase();
  }
  return title.slice(0, 2).toUpperCase();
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
  resolve: MessageResolver = m,
): ResearchThreadSubtitle | null {
  if (!activity) return null;

  const metricPart = activity.metric
    ? `${activity.metric.name} ${formatMetricCompact(activity.metric.value, activity.metric.name)}`
    : null;

  if (activity.gateId !== undefined) {
    if (activity.gateKind === "claims") {
      return {
        text: metricPart
          ? resolve(msg("Ready for review · {metric}", { metric: metricPart }))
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
        ? resolve(
            msg("Run {number} · {metric}", { number: activity.runNumber, metric: metricPart }),
          )
        : resolve(msg("Run {number}", { number: activity.runNumber })),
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
