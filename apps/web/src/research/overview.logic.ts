import type {
  BackendDescription,
  BackendId,
  BranchId,
  ExperimentSpec,
  Finding,
  Gate,
  GateId,
  ResearchBranch,
  ResearchProject,
  ResearchRunId,
  Run,
  WorkflowNode,
} from "@t3tools/contracts/research";

import { isKeptRun } from "@t3tools/research-report/chart";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";

export type ProjectStatusKind =
  | "dormant"
  | "review-gate"
  | "waiting-question"
  | "running"
  | "failed"
  | "pending"
  | "done";

export function isDormantResearchProject(project: Pick<ResearchProject, "goal">): boolean {
  return project.goal.trim().length === 0;
}

export function isFindingReadyForReview(finding: Finding): boolean {
  return finding.status === "critic-passed" || finding.status === "critic-broken";
}

export function resolveProjectStatus(snapshot: ResearchWorkspaceSnapshot): ProjectStatusKind {
  if (isDormantResearchProject(snapshot.project)) return "dormant";
  if (
    snapshot.findings.some(isFindingReadyForReview) ||
    snapshot.gates.some((gate) => gate.status === "open" && gate.kind === "claims")
  ) {
    return "review-gate";
  }
  if (
    snapshot.gates.some((gate) => gate.status === "open") ||
    snapshot.nodes.some((node) => node.status === "waiting-question")
  ) {
    return "waiting-question";
  }
  if (
    snapshot.branches.some((branch) => branch.status === "running") ||
    snapshot.nodes.some((node) => node.status === "running") ||
    snapshot.jobs.some((job) => job.state === "running" || job.state === "queued")
  ) {
    return "running";
  }
  if (
    snapshot.nodes.some((node) => node.status === "failed") ||
    snapshot.branches.some((branch) => branch.status === "failed")
  )
    return "failed";
  if (snapshot.nodes.some((node) => node.status === "pending")) return "pending";
  return "done";
}

export type NeedsYouItem =
  | {
      readonly id: string;
      readonly kind: "finding-review";
      readonly finding: Finding;
    }
  | {
      readonly id: string;
      readonly kind: "gate-question";
      readonly gate: Gate;
    };

export function deriveNeedsYouItems(
  snapshot: ResearchWorkspaceSnapshot,
): ReadonlyArray<NeedsYouItem> {
  const items: NeedsYouItem[] = [];
  for (const finding of snapshot.findings) {
    if (isFindingReadyForReview(finding)) {
      items.push({ id: `finding:${finding.id}`, kind: "finding-review", finding });
    }
  }
  const reviewing = items.length > 0;
  for (const gate of snapshot.gates) {
    if (gate.status === "open" && (gate.kind !== "claims" || !reviewing)) {
      items.push({ id: `gate:${gate.id}`, kind: "gate-question", gate });
    }
  }
  return items;
}

const BudgetGateBody = Schema.fromJsonString(
  Schema.Struct({
    seed: Schema.optional(Schema.Number),
    change: Schema.String,
    sourceCommit: Schema.String,
    spec: Schema.Struct({ specHash: Schema.String }),
  }),
);
const decodeBudgetGateBody = Schema.decodeUnknownOption(BudgetGateBody);

/**
 * The branch a gate asks about. A budget gate names no node, but its body repeats the held run's
 * own inputs, so the run finds it. Undefined when those match no run, or runs of several branches.
 */
function gateBranchId(snapshot: ResearchWorkspaceSnapshot, gate: Gate): BranchId | undefined {
  if (gate.nodeId) return snapshot.nodes.find((node) => node.id === gate.nodeId)?.branchId;
  if (gate.kind !== "budget") return undefined;
  const held = Option.getOrUndefined(decodeBudgetGateBody(gate.body));
  if (!held) return undefined;
  const branchIds = new Set(
    snapshot.runs.flatMap((run) =>
      run.status === "queued" &&
      run.sourceCommit === held.sourceCommit &&
      run.specHash === held.spec.specHash &&
      run.change === held.change &&
      run.seed === held.seed
        ? [run.branchId]
        : [],
    ),
  );
  return branchIds.size === 1 ? [...branchIds][0] : undefined;
}

/** What waits on the user, with the thread's own gate first, then its branch's, then the project's. */
export function deriveThreadNeedsYou(
  snapshot: ResearchWorkspaceSnapshot,
  thread: { readonly gateId?: GateId | undefined; readonly branchId: BranchId | null },
): ReadonlyArray<NeedsYouItem & { readonly branch: ResearchBranch | null }> {
  const branches = new Map(snapshot.branches.map((branch) => [branch.id, branch] as const));
  const findingBranchId = (finding: Finding) => {
    const evidence = snapshot.runs.filter((run) => finding.evidenceRunIds.includes(run.id));
    return (evidence.find((run) => run.branchId === thread.branchId) ?? evidence[0])?.branchId;
  };
  const rank = (item: NeedsYouItem, branch: ResearchBranch | null) => {
    if (item.kind === "gate-question" && item.gate.id === thread.gateId) return 0;
    return branch !== null && branch.id === thread.branchId ? 1 : 2;
  };
  return deriveNeedsYouItems(snapshot)
    .map((item) => {
      const branchId =
        item.kind === "gate-question"
          ? gateBranchId(snapshot, item.gate)
          : findingBranchId(item.finding);
      return { ...item, branch: (branchId && branches.get(branchId)) || null };
    })
    .toSorted((left, right) => rank(left, left.branch) - rank(right, right.branch));
}

/**
 * Active runs to follow from a thread: its own branch's while it has any, otherwise the
 * project's. Queued runs count only while nothing is running.
 */
export function deriveThreadLiveRuns(
  snapshot: ResearchWorkspaceSnapshot,
  branchId: BranchId | null,
): ReadonlyArray<{ readonly run: Run; readonly branch: ResearchBranch }> {
  const branches = new Map(snapshot.branches.map((branch) => [branch.id, branch] as const));
  const active = snapshot.runs
    .flatMap((run) => {
      const branch = branches.get(run.branchId);
      return branch && (run.status === "running" || run.status === "queued")
        ? [{ run, branch }]
        : [];
    })
    .toSorted((left, right) => Date.parse(right.run.createdAt) - Date.parse(left.run.createdAt));
  const own = active.filter(({ run }) => run.branchId === branchId);
  const scoped = own.length > 0 ? own : active;
  const running = scoped.filter(({ run }) => run.status === "running");
  return running.length > 0 ? running : scoped;
}

export interface ProjectOverviewStats {
  readonly claimsApproved: number;
  readonly claimsRejected: number;
  readonly claimsAtGate: number;
  readonly leanProven: number;
  readonly branchesTotal: number;
  readonly branchesWaiting: number;
  readonly branchesPruned: number;
  readonly branchesRunning: number;
  readonly spentGpuHours: number;
  readonly budgetGpuHours: number;
}

export function deriveProjectOverviewStats(
  snapshot: ResearchWorkspaceSnapshot,
): ProjectOverviewStats {
  let claimsApproved = 0;
  let claimsRejected = 0;
  let claimsAtGate = 0;
  for (const finding of snapshot.findings) {
    if (finding.status === "approved") claimsApproved += 1;
    else if (finding.status === "rejected") claimsRejected += 1;
    else if (isFindingReadyForReview(finding)) claimsAtGate += 1;
  }

  const leanProven = snapshot.leanClaims.filter((claim) => claim.status === "proven").length;

  const waitingBranchIds = new Set<BranchId>();
  for (const node of snapshot.nodes) {
    if (node.branchId && (node.status === "waiting-question" || node.status === "waiting-gate")) {
      waitingBranchIds.add(node.branchId);
    }
  }

  let branchesPruned = 0;
  let branchesRunning = 0;
  for (const branch of snapshot.branches) {
    if (branch.status === "pruned") branchesPruned += 1;
    if (branch.status === "running") branchesRunning += 1;
  }

  return {
    claimsApproved,
    claimsRejected,
    claimsAtGate,
    leanProven,
    branchesTotal: snapshot.branches.length,
    branchesWaiting: waitingBranchIds.size,
    branchesPruned,
    branchesRunning,
    spentGpuHours: snapshot.project.spent.gpuHours,
    budgetGpuHours: snapshot.project.budget.gpuHours,
  };
}

export interface BranchBestResultSummary {
  readonly branch: ResearchBranch;
  readonly spec: ExperimentSpec;
  readonly bestRun: Run | null;
  readonly bestValue: number | null;
  readonly baselineValue: number | null;
  readonly deltaVsBaseline: number | null;
  readonly measuredRunsCount: number;
}

export function listSpecBranches(
  snapshot: ResearchWorkspaceSnapshot,
): ReadonlyArray<ResearchBranch & { readonly spec: ExperimentSpec }> {
  return snapshot.branches.filter(
    (branch): branch is ResearchBranch & { readonly spec: ExperimentSpec } =>
      branch.spec !== undefined,
  );
}

/**
 * Computes the best measured result for a single selected branch/spec so only compatible
 * frozen metrics, splits, and directions are ever compared.
 */
export function deriveBranchBestResult(
  snapshot: ResearchWorkspaceSnapshot,
  selectedBranchId: BranchId | null,
): BranchBestResultSummary | null {
  const specBranches = listSpecBranches(snapshot);
  const branch =
    (selectedBranchId
      ? specBranches.find((candidate) => candidate.id === selectedBranchId)
      : undefined) ?? specBranches[0];
  if (!branch) return null;

  const { spec } = branch;
  const branchRuns = snapshot.runs.filter((run) => run.branchId === branch.id);
  const metricByRun = latestMetricValueByRun(snapshot.metrics, spec.metric);

  let bestRun: Run | null = null;
  let bestValue: number | null = null;
  let measuredRunsCount = 0;

  for (const run of branchRuns) {
    const value = metricByRun.get(run.id);
    if (value === undefined || !Number.isFinite(value)) continue;
    measuredRunsCount += 1;
    if (!isKeptRun(run)) continue;
    const isBetter =
      bestValue === null || (spec.higherIsBetter ? value > bestValue : value < bestValue);
    if (isBetter) {
      bestValue = value;
      bestRun = run;
    }
  }

  const baselineValue =
    spec.baseline !== undefined && Number.isFinite(spec.baseline) ? spec.baseline : null;
  const deltaVsBaseline =
    bestValue !== null && baselineValue !== null ? bestValue - baselineValue : null;

  return {
    branch,
    spec,
    bestRun,
    bestValue,
    baselineValue,
    deltaVsBaseline,
    measuredRunsCount,
  };
}

export interface ProjectComputeBackendRow {
  readonly backendId: BackendId | "unassigned";
  readonly label: string;
  readonly gpuHours: number;
  readonly runCount: number;
}

export function deriveProjectComputeBreakdown(
  snapshot: ResearchWorkspaceSnapshot,
  environmentBackends: ReadonlyArray<BackendDescription> = [],
): ReadonlyArray<ProjectComputeBackendRow> {
  const backendLabels = new Map<BackendId, string>();
  for (const backend of environmentBackends) {
    backendLabels.set(backend.id, backend.label);
  }
  for (const backend of snapshot.backends) {
    if (!backendLabels.has(backend.id)) {
      backendLabels.set(backend.id, backend.label);
    }
  }

  const totals = new Map<
    BackendId | "unassigned",
    { label: string; gpuHours: number; runCount: number }
  >();

  for (const run of snapshot.runs) {
    const key = run.backendId ?? "unassigned";
    const label = run.backendId
      ? (backendLabels.get(run.backendId) ?? run.backendId)
      : "unassigned";
    const existing = totals.get(key) ?? { label, gpuHours: 0, runCount: 0 };
    existing.gpuHours += Number.isFinite(run.gpuHours) ? run.gpuHours : 0;
    existing.runCount += 1;
    totals.set(key, existing);
  }

  return [...totals.entries()]
    .map(([backendId, entry]) => ({
      backendId,
      label: entry.label,
      gpuHours: Number(entry.gpuHours.toFixed(2)),
      runCount: entry.runCount,
    }))
    .sort((a, b) => b.gpuHours - a.gpuHours || a.label.localeCompare(b.label));
}

export interface ProjectActivityFeedItem {
  readonly id: string;
  readonly kind: "node" | "gate" | "run" | "message";
  readonly title: string;
  readonly subtitle: string;
  readonly timestamp: string;
  readonly tone: "info" | "success" | "warning" | "error" | "muted";
  readonly runId?: ResearchRunId;
  readonly branchId?: BranchId;
}

export function deriveRecentActivityFeed(
  snapshot: ResearchWorkspaceSnapshot,
  limit = 12,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ProjectActivityFeedItem> {
  const branchLabelById = new Map<BranchId, string>();
  for (const branch of snapshot.branches) {
    branchLabelById.set(branch.id, branch.label);
  }

  const entries: Array<ProjectActivityFeedItem & { readonly tsMs: number }> = [];

  for (const node of snapshot.nodes) {
    const ts = node.endedAt ?? node.startedAt;
    if (!ts) continue;
    const tsMs = Date.parse(ts);
    if (Number.isNaN(tsMs)) continue;
    const scope = node.branchId ? (branchLabelById.get(node.branchId) ?? "branch") : "main";
    entries.push({
      id: `node:${node.id}`,
      kind: "node",
      title: node.title,
      // Branch steps often open their summary with the branch label already.
      subtitle: !node.summary
        ? scope
        : node.summary.startsWith(`${scope} ·`)
          ? node.summary
          : `${scope} · ${node.summary}`,
      timestamp: ts,
      tsMs,
      tone:
        node.status === "waiting-gate" || node.status === "waiting-question"
          ? "warning"
          : node.status === "done"
            ? "success"
            : node.status === "failed"
              ? "error"
              : node.status === "running"
                ? "info"
                : "muted",
      ...(node.branchId ? { branchId: node.branchId } : {}),
    });
  }

  for (const gate of snapshot.gates) {
    const ts = gate.answeredAt ?? gate.createdAt;
    const tsMs = Date.parse(ts);
    if (Number.isNaN(tsMs)) continue;
    entries.push({
      id: `gate:${gate.id}`,
      kind: "gate",
      title: gate.title,
      subtitle: gate.status === "open" ? gate.kind : `${gate.kind} · ${gate.status}`,
      timestamp: ts,
      tsMs,
      tone: gate.status === "open" ? "warning" : "success",
    });
  }

  for (const run of snapshot.runs) {
    const ts = run.endedAt ?? run.createdAt;
    const tsMs = Date.parse(ts);
    if (Number.isNaN(tsMs)) continue;
    const branchLabel = branchLabelById.get(run.branchId) ?? run.branchId;
    entries.push({
      id: `run:${run.id}`,
      kind: "run",
      title: resolve(msg`Run ${{ number: run.number }} · ${{ change: run.change }}`),
      subtitle: `${branchLabel} · ${run.verdict}`,
      timestamp: ts,
      tsMs,
      tone:
        run.verdict === "keep"
          ? "success"
          : run.verdict === "crash" || run.verdict === "checks-failed"
            ? "error"
            : run.verdict === "pending"
              ? "info"
              : "muted",
      runId: run.id,
      branchId: run.branchId,
    });
  }

  for (const message of snapshot.messages ?? []) {
    const tsMs = Date.parse(message.createdAt);
    if (Number.isNaN(tsMs)) continue;
    entries.push({
      id: `msg:${message.id}`,
      kind: "message",
      title: message.body,
      subtitle: message.branchId
        ? (branchLabelById.get(message.branchId as BranchId) ?? "branch")
        : "main",
      timestamp: message.createdAt,
      tsMs,
      tone: "info",
    });
  }

  entries.sort((a, b) => b.tsMs - a.tsMs || b.id.localeCompare(a.id));
  return entries.slice(0, limit).map(({ tsMs: _tsMs, ...item }) => item);
}

export function deriveProjectAgentNodes(
  snapshot: ResearchWorkspaceSnapshot,
): ReadonlyArray<WorkflowNode> {
  return [...snapshot.nodes]
    .filter((node) => node.agent !== undefined || node.status === "running")
    .sort((a, b) => {
      const rank = (n: WorkflowNode) =>
        n.status === "running"
          ? 0
          : n.status === "waiting-question" || n.status === "waiting-gate"
            ? 1
            : 2;
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      const ta = Date.parse(a.endedAt ?? a.startedAt ?? "");
      const tb = Date.parse(b.endedAt ?? b.startedAt ?? "");
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
      return a.id.localeCompare(b.id);
    });
}
