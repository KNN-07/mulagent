import type {
  BranchId,
  Finding,
  FindingId,
  Gate,
  GateId,
  ResearchBranch,
  ResearchRunId,
  Run,
  WorkflowNode,
  WorkflowNodeId,
} from "@t3tools/contracts";

import { isKeptRun } from "@t3tools/research-report/chart";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import { resolveProjectStatus } from "./overview.logic";
import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import {
  BRANCH_STATUS_LABELS,
  FINDING_STATUS_LABELS,
  NODE_STATUS_LABELS,
  runVerdictLabel,
  formatMetricCompact,
} from "./researchPresentation";

export type MapFilterMode = "all" | "open" | "claims";

export type MapNodeKind = "question" | "branch" | "workflow-node" | "run" | "claim" | "unassigned";

export type MapVisualTone = "supported" | "running" | "waiting" | "rejected" | "planned" | "claim";

export interface ResearchMapNode {
  readonly id: string;
  readonly kind: MapNodeKind;
  readonly label: string;
  readonly subtitle: string;
  readonly statusText: string;
  readonly tone: MapVisualTone;
  readonly x: number;
  readonly y: number;
  readonly branchId?: BranchId;
  readonly workflowNodeId?: WorkflowNodeId;
  readonly runId?: ResearchRunId;
  readonly findingId?: FindingId;
  readonly gateId?: GateId;
  readonly linkedRunIds: ReadonlyArray<ResearchRunId>;
}

export interface ResearchMapEdge {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly tone: MapVisualTone;
  readonly dashed: boolean;
}

export interface ResearchMapModel {
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyArray<ResearchMapNode>;
  readonly edges: ReadonlyArray<ResearchMapEdge>;
  readonly counts: {
    readonly hypotheses: number;
    readonly claimsHold: number;
    readonly rejected: number;
    readonly running: number;
  };
  readonly unassignedRunIds: ReadonlyArray<ResearchRunId>;
  readonly unassignedNodeIds: ReadonlyArray<WorkflowNodeId>;
  readonly unassignedFindingIds: ReadonlyArray<FindingId>;
}

function toneForBranch(branch: ResearchBranch, hasWaitingGate: boolean): MapVisualTone {
  if (hasWaitingGate) return "waiting";
  switch (branch.status) {
    case "promoted":
    case "done":
      return "supported";
    case "running":
      return "running";
    case "pruned":
    case "failed":
      return "rejected";
  }
}

function toneForWorkflowNode(status: WorkflowNode["status"]): MapVisualTone {
  switch (status) {
    case "done":
      return "supported";
    case "running":
      return "running";
    case "waiting-gate":
    case "waiting-question":
      return "waiting";
    case "failed":
    case "pruned":
    case "skipped":
      return "rejected";
    case "pending":
      return "planned";
  }
}

function toneForFinding(finding: Finding): MapVisualTone {
  if (finding.status === "approved") return "claim";
  if (finding.status === "rejected" || finding.status === "critic-broken") return "rejected";
  return "waiting";
}

function matchesFilter(node: ResearchMapNode, filter: MapFilterMode): boolean {
  if (filter === "all" || node.kind === "question") return true;
  if (filter === "claims") {
    return node.kind === "claim" || node.tone === "claim" || node.tone === "supported";
  }
  return (
    node.gateId !== undefined ||
    node.tone === "running" ||
    node.tone === "waiting" ||
    node.tone === "planned"
  );
}

export function buildResearchMap(
  snapshot: ResearchWorkspaceSnapshot,
  filter: MapFilterMode = "all",
  resolve: MessageResolver = m,
): ResearchMapModel {
  const nodes: ResearchMapNode[] = [];
  const edges: ResearchMapEdge[] = [];

  const openGateByNodeId = new Map<WorkflowNodeId, Gate>();
  for (const gate of snapshot.gates) {
    if (gate.status === "open" && gate.nodeId) {
      openGateByNodeId.set(gate.nodeId, gate);
    }
  }

  const branchById = new Map<BranchId, ResearchBranch>();
  for (const branch of snapshot.branches) {
    branchById.set(branch.id, branch);
  }

  const runsByBranchId = new Map<BranchId, Run[]>();
  const unassignedRuns: Run[] = [];
  for (const run of snapshot.runs) {
    if (branchById.has(run.branchId)) {
      const list = runsByBranchId.get(run.branchId) ?? [];
      list.push(run);
      runsByBranchId.set(run.branchId, list);
    } else {
      unassignedRuns.push(run);
    }
  }

  const nodesByBranchId = new Map<BranchId, WorkflowNode[]>();
  const unassignedNodes: WorkflowNode[] = [];
  for (const wfNode of snapshot.nodes) {
    if (wfNode.branchId && branchById.has(wfNode.branchId)) {
      const list = nodesByBranchId.get(wfNode.branchId) ?? [];
      list.push(wfNode);
      nodesByBranchId.set(wfNode.branchId, list);
    } else {
      unassignedNodes.push(wfNode);
    }
  }

  const runById = new Map(snapshot.runs.map((run) => [run.id, run] as const));
  const sourceByRunId = new Map<ResearchRunId, string>();
  const runsByNode = new Map<WorkflowNodeId, ResearchRunId[]>();
  for (const run of snapshot.runs) {
    if (!run.nodeId) continue;
    const ids = runsByNode.get(run.nodeId) ?? [];
    ids.push(run.id);
    runsByNode.set(run.nodeId, ids);
  }

  const rootId = "question:root";
  const rowHeight = 72;
  const columnWidth = 220;
  let row = 0;
  const addNode = (node: ResearchMapNode, parents: ReadonlyArray<string>) => {
    if (!matchesFilter(node, filter)) return;
    nodes.push(node);
    for (const source of parents) {
      edges.push({
        id: `edge:${source}->${node.id}`,
        fromId: source,
        toId: node.id,
        tone: node.tone,
        dashed: node.tone === "planned" || node.tone === "rejected",
      });
    }
  };
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  const addStage = (stage: WorkflowNode, fallback: string, branchId?: BranchId) => {
    const id = `wf:${stage.id}`;
    const gate = openGateByNodeId.get(stage.id);
    const linkedRunIds = runsByNode.get(stage.id) ?? [];
    const parents = stage.parentIds.filter((pid) => nodeIds.has(pid)).map((pid) => `wf:${pid}`);
    const before = nodes.length;
    addNode(
      {
        id,
        kind: "workflow-node",
        label: stage.title,
        subtitle: stage.verdict ?? stage.summary ?? stage.kind,
        statusText: resolve(NODE_STATUS_LABELS[stage.status]),
        tone: gate ? "waiting" : toneForWorkflowNode(stage.status),
        x: columnWidth * (branchId ? 2.5 : 1.5),
        y: (row + 0.5) * rowHeight,
        ...(branchId ? { branchId } : {}),
        workflowNodeId: stage.id,
        ...(gate ? { gateId: gate.id } : {}),
        linkedRunIds,
      },
      parents.length ? parents : [fallback],
    );
    if (nodes.length !== before) {
      row++;
      for (const runId of linkedRunIds) sourceByRunId.set(runId, id);
    }
  };

  for (const stage of unassignedNodes) addStage(stage, rootId);

  for (const branch of snapshot.branches) {
    const branchId = branch.id;
    const id = `branch:${branchId}`;
    const stages = nodesByBranchId.get(branchId) ?? [];
    const runs = runsByBranchId.get(branchId) ?? [];
    const gate = stages.map((stage) => openGateByNodeId.get(stage.id)).find(Boolean);
    const start = row;
    const before = nodes.length;
    addNode(
      {
        id,
        kind: "branch",
        label: branch.spec?.hypothesis || `${branch.label} · ${branch.title}`,
        subtitle: `${branch.label} · ${branch.rung}`,
        statusText: gate
          ? resolve(NODE_STATUS_LABELS["waiting-gate"])
          : resolve(BRANCH_STATUS_LABELS[branch.status]),
        tone: toneForBranch(branch, !!gate),
        x: columnWidth * 1.5,
        y: (start + 0.5) * rowHeight,
        branchId,
        ...(gate ? { gateId: gate.id } : {}),
        linkedRunIds: runs.map((run) => run.id),
      },
      [
        branch.parentBranchId && branchById.has(branch.parentBranchId)
          ? `branch:${branch.parentBranchId}`
          : rootId,
      ],
    );
    if (nodes.length !== before) {
      for (const run of runs) sourceByRunId.set(run.id, id);
    }
    for (const stage of stages) addStage(stage, id, branchId);
    if (!stages.length && runs.length) {
      const values = branch.spec
        ? latestMetricValueByRun(snapshot.metrics, branch.spec.metric)
        : null;
      for (const run of [...runs].sort((a, b) => a.number - b.number).slice(-2)) {
        const value = values?.get(run.id);
        const tone = isKeptRun(run)
          ? "supported"
          : run.status === "queued"
            ? "planned"
            : run.status === "running"
              ? "running"
              : "rejected";
        const runId = `run:${run.id}`;
        const previous = nodes.length;
        addNode(
          {
            id: runId,
            kind: "run",
            label: resolve(msg`Run ${{ number: run.number }} · ${{ change: run.change }}`),
            subtitle:
              value !== undefined && branch.spec
                ? `${branch.spec.metric} ${formatMetricCompact(value, branch.spec.metric)}`
                : runVerdictLabel(run, resolve),
            statusText: runVerdictLabel(run, resolve),
            tone,
            x: columnWidth * 2.5,
            y: (row + 0.5) * rowHeight,
            branchId,
            runId: run.id,
            linkedRunIds: [run.id],
          },
          [id],
        );
        if (nodes.length !== previous) {
          sourceByRunId.set(run.id, runId);
          row++;
        }
      }
    }
    if (row === start && nodes.length !== before) row++;
  }

  const unassignedFindings = snapshot.findings.filter(
    (finding) =>
      !finding.evidenceRunIds.some((id) => {
        const run = runById.get(id);
        return run && branchById.has(run.branchId);
      }),
  );
  const groupId = "unassigned:group";
  if (unassignedRuns.length || unassignedFindings.length) {
    addNode(
      {
        id: groupId,
        kind: "unassigned",
        label: resolve(msg("Unassigned records")),
        subtitle: resolve(
          msg`${{ runs: unassignedRuns.length }} runs · ${{ claims: unassignedFindings.length }} claims`,
        ),
        statusText: resolve(msg("Unassigned records")),
        tone: "planned",
        x: columnWidth * 1.5,
        y: (row + 0.5) * rowHeight,
        linkedRunIds: unassignedRuns.map((run) => run.id),
      },
      [rootId],
    );
    row++;
  }

  const visibleById = new Map(nodes.map((node) => [node.id, node]));
  const claimX = nodes.some((node) => node.x > columnWidth * 2)
    ? columnWidth * 3.5
    : columnWidth * 2.5;
  let nextClaimY = rowHeight / 2;
  for (const finding of snapshot.findings) {
    const sources = new Set<string>();
    const branchIds = new Set<BranchId>();
    for (const runId of finding.evidenceRunIds) {
      const run = runById.get(runId);
      if (run && branchById.has(run.branchId)) branchIds.add(run.branchId);
      const source = sourceByRunId.get(runId);
      if (source) sources.add(source);
    }
    if (sources.size === 0)
      sources.add(branchIds.size === 0 && visibleById.has(groupId) ? groupId : rootId);
    const branchId = branchIds.size === 1 ? [...branchIds][0] : undefined;
    const y = Math.max(nextClaimY, visibleById.get([...sources][0]!)?.y ?? 0);
    const before = nodes.length;
    addNode(
      {
        id: `finding:${finding.id}`,
        kind: "claim",
        label: resolve(msg`Claim ${{ label: finding.label }}`),
        subtitle: finding.claim,
        statusText: resolve(FINDING_STATUS_LABELS[finding.status]),
        tone: toneForFinding(finding),
        x: claimX,
        y,
        ...(branchId ? { branchId } : {}),
        findingId: finding.id,
        linkedRunIds: finding.evidenceRunIds,
      },
      [...sources],
    );
    if (nodes.length !== before) nextClaimY = y + rowHeight;
  }

  const height = Math.max(2 * rowHeight, row * rowHeight, nextClaimY - rowHeight / 2);
  const status = resolveProjectStatus(snapshot);
  const rootStatus =
    status === "review-gate" ? "waiting-gate" : status === "dormant" ? "pending" : status;
  nodes.unshift({
    id: rootId,
    kind: "question",
    label: snapshot.project.goal.trim() || snapshot.project.title,
    subtitle: snapshot.project.workflow,
    statusText: resolve(NODE_STATUS_LABELS[rootStatus]),
    tone: toneForWorkflowNode(rootStatus),
    x: columnWidth / 2,
    y: Math.min(height / 2, rowHeight * 2.5),
    linkedRunIds: [],
  });
  const width = nodes.reduce((right, node) => Math.max(right, node.x + columnWidth / 2), 0);
  const visibleEdges = edges.filter(
    (edge) => edge.fromId === rootId || visibleById.has(edge.fromId),
  );

  // A critic-passed claim still waits at the review gate; only approval makes it hold.
  const claimsHold = snapshot.findings.filter((finding) => finding.status === "approved").length;
  const rejected =
    snapshot.branches.filter((branch) => branch.status === "pruned" || branch.status === "failed")
      .length +
    snapshot.findings.filter(
      (finding) => finding.status === "rejected" || finding.status === "critic-broken",
    ).length;
  const running = snapshot.branches.filter((branch) => branch.status === "running").length;

  return {
    width,
    height,
    nodes,
    edges: visibleEdges,
    counts: {
      hypotheses: snapshot.branches.length,
      claimsHold,
      rejected,
      running,
    },
    unassignedRunIds: unassignedRuns.map((run) => run.id),
    unassignedNodeIds: unassignedNodes.map((node) => node.id),
    unassignedFindingIds: unassignedFindings.map((finding) => finding.id),
  };
}

export function resolveSelectedMapNodeId(
  nodes: ReadonlyArray<ResearchMapNode>,
  requestedId: string | null,
): string | null {
  if (requestedId && nodes.some((node) => node.id === requestedId)) {
    return requestedId;
  }
  const waitingNode =
    nodes.find((node) => node.gateId !== undefined) ??
    nodes.find((node) => node.kind !== "question" && node.tone === "waiting");
  if (waitingNode) return waitingNode.id;
  return nodes[1]?.id ?? nodes[0]?.id ?? null;
}

export function mapEdgeBezierPath(from: ResearchMapNode, to: ResearchMapNode): string {
  if (to.x === from.x) return `M ${from.x} ${from.y} V ${to.y}`;
  const dx = Math.round((to.x - from.x) * 0.5);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}
