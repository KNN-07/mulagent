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

import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import { formatMetricCompact } from "./researchPresentation";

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

function toneForWorkflowNode(node: WorkflowNode): MapVisualTone {
  switch (node.status) {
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
  if (finding.status === "approved" || finding.status === "critic-passed") return "claim";
  if (finding.status === "rejected" || finding.status === "critic-broken") return "rejected";
  return "waiting";
}

function matchesFilter(node: ResearchMapNode, filter: MapFilterMode): boolean {
  if (filter === "all" || node.kind === "question") return true;
  if (filter === "claims") {
    return node.kind === "claim" || node.tone === "claim" || node.tone === "supported";
  }
  return node.tone === "running" || node.tone === "waiting" || node.tone === "planned";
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
    } else if (!wfNode.branchId) {
      unassignedNodes.push(wfNode);
    }
  }

  // Match findings to branches via evidenceRunIds.
  const findingsByBranchId = new Map<BranchId, Finding[]>();
  const unassignedFindings: Finding[] = [];
  const runById = new Map(snapshot.runs.map((run) => [run.id, run] as const));
  for (const finding of snapshot.findings) {
    const matchedBranchIds = new Set<BranchId>();
    for (const runId of finding.evidenceRunIds) {
      const run = runById.get(runId);
      if (run && branchById.has(run.branchId)) {
        matchedBranchIds.add(run.branchId);
      }
    }
    const primaryBranch = [...matchedBranchIds][0];
    if (primaryBranch) {
      const list = findingsByBranchId.get(primaryBranch) ?? [];
      list.push(finding);
      findingsByBranchId.set(primaryBranch, list);
    } else {
      unassignedFindings.push(finding);
    }
  }

  const lanesCount = Math.max(
    1,
    snapshot.branches.length + (unassignedRuns.length > 0 || unassignedFindings.length > 0 ? 1 : 0),
  );
  const LANE_SPACING_Y = 128;
  const TOP_PAD = 72;
  const height = Math.max(360, TOP_PAD * 2 + (lanesCount - 1) * LANE_SPACING_Y);
  const width = 920;

  const rootId = "question:root";
  const rootY = Math.round(height / 2);
  nodes.push({
    id: rootId,
    kind: "question",
    label: snapshot.project.goal.trim() || snapshot.project.title,
    subtitle: snapshot.project.workflow,
    statusText: snapshot.project.goal.trim() ? "active" : "dormant",
    tone: snapshot.project.goal.trim() ? "supported" : "planned",
    x: 110,
    y: rootY,
    linkedRunIds: [],
  });

  snapshot.branches.forEach((branch, laneIndex) => {
    const laneY = TOP_PAD + laneIndex * LANE_SPACING_Y;
    const branchWfNodes = [...(nodesByBranchId.get(branch.id) ?? [])].sort((a, b) => {
      const ta = Date.parse(a.startedAt ?? "");
      const tb = Date.parse(b.startedAt ?? "");
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
    const branchRuns = [...(runsByBranchId.get(branch.id) ?? [])].sort(
      (a, b) => a.number - b.number,
    );
    const branchFindings = findingsByBranchId.get(branch.id) ?? [];

    const waitingGate = branchWfNodes
      .map((wfNode) => openGateByNodeId.get(wfNode.id))
      .find((gate): gate is Gate => gate !== undefined);
    const branchTone = toneForBranch(branch, waitingGate !== undefined);
    const branchNodeId = `branch:${branch.id}`;

    nodes.push({
      id: branchNodeId,
      kind: "branch",
      label: branch.spec?.hypothesis || `${branch.label} · ${branch.title}`,
      subtitle: `${branch.label} · ${branch.rung}`,
      statusText: waitingGate ? "waiting" : branch.status,
      tone: branchTone,
      x: 310,
      y: laneY,
      branchId: branch.id,
      ...(waitingGate ? { gateId: waitingGate.id } : {}),
      linkedRunIds: branchRuns.map((run) => run.id),
    });

    const parentNodeId =
      branch.parentBranchId && branchById.has(branch.parentBranchId)
        ? `branch:${branch.parentBranchId}`
        : rootId;
    edges.push({
      id: `edge:${parentNodeId}->${branchNodeId}`,
      fromId: parentNodeId,
      toId: branchNodeId,
      tone: branchTone,
      dashed: branchTone === "rejected" || branchTone === "planned",
    });

    // Middle column: workflow nodes or latest runs for this branch.
    const metricMap = branch.spec
      ? latestMetricValueByRun(snapshot.metrics, branch.spec.metric)
      : new Map<ResearchRunId, number>();

    let lastStepIds: string[] = [branchNodeId];

    if (branchWfNodes.length > 0) {
      const wfIdToMapId = new Map<WorkflowNodeId, string>();
      const stepCount = branchWfNodes.length;
      branchWfNodes.forEach((wfNode, idx) => {
        const mapId = `wf:${wfNode.id}`;
        wfIdToMapId.set(wfNode.id, mapId);
        const stepX = stepCount === 1 ? 530 : 480 + Math.round((idx / (stepCount - 1)) * 150);
        const spreadY =
          stepCount > 1 && idx % 2 === 1 ? laneY + 26 : stepCount > 1 ? laneY - 22 : laneY;
        const gate = openGateByNodeId.get(wfNode.id);
        const nodeRuns = branchRuns.filter((run) => run.nodeId === wfNode.id);
        const tone = toneForWorkflowNode(wfNode);

        nodes.push({
          id: mapId,
          kind: "workflow-node",
          label: wfNode.title,
          subtitle: wfNode.verdict ?? wfNode.summary ?? wfNode.kind,
          statusText: wfNode.status,
          tone,
          x: stepX,
          y: spreadY,
          branchId: branch.id,
          workflowNodeId: wfNode.id,
          ...(gate ? { gateId: gate.id } : {}),
          linkedRunIds: nodeRuns.map((run) => run.id),
        });

        const resolvedParents = wfNode.parentIds
          .map((pid) => wfIdToMapId.get(pid))
          .filter((id): id is string => id !== undefined);
        const edgeSources = resolvedParents.length > 0 ? resolvedParents : [branchNodeId];
        for (const sourceId of edgeSources) {
          edges.push({
            id: `edge:${sourceId}->${mapId}`,
            fromId: sourceId,
            toId: mapId,
            tone,
            dashed: tone === "rejected" || tone === "planned",
          });
        }
      });
      lastStepIds = [wfIdToMapId.get(branchWfNodes.at(-1)!.id) ?? branchNodeId];
    } else if (branchRuns.length > 0) {
      const displayRuns = branchRuns.slice(-2);
      lastStepIds = [];
      displayRuns.forEach((run, idx) => {
        const mapId = `run:${run.id}`;
        const value = metricMap.get(run.id);
        const tone: MapVisualTone =
          run.verdict === "keep"
            ? "supported"
            : run.verdict === "crash" || run.verdict === "checks-failed"
              ? "rejected"
              : run.status === "running"
                ? "running"
                : "planned";
        const yOffset = displayRuns.length === 2 ? (idx === 0 ? -24 : 24) : 0;
        nodes.push({
          id: mapId,
          kind: "run",
          label: resolve(
            msg("Run {number} · {change}", { number: run.number, change: run.change }),
          ),
          subtitle:
            value !== undefined && branch.spec
              ? `${branch.spec.metric} ${formatMetricCompact(value, branch.spec.metric)}`
              : run.verdict,
          statusText: run.verdict,
          tone,
          x: 540,
          y: laneY + yOffset,
          branchId: branch.id,
          runId: run.id,
          linkedRunIds: [run.id],
        });
        edges.push({
          id: `edge:${branchNodeId}->${mapId}`,
          fromId: branchNodeId,
          toId: mapId,
          tone,
          dashed: tone === "rejected" || tone === "planned",
        });
        lastStepIds.push(mapId);
      });
    }

    // Right column: findings / claims supported by runs on this branch.
    branchFindings.forEach((finding, fIdx) => {
      const findingMapId = `finding:${finding.id}`;
      const tone = toneForFinding(finding);
      nodes.push({
        id: findingMapId,
        kind: "claim",
        label: resolve(msg("Claim {label}", { label: finding.label })),
        subtitle: finding.claim,
        statusText: finding.status,
        tone,
        x: 780,
        y: laneY + fIdx * 48,
        branchId: branch.id,
        findingId: finding.id,
        linkedRunIds: finding.evidenceRunIds,
      });
      for (const sourceId of lastStepIds) {
        edges.push({
          id: `edge:${sourceId}->${findingMapId}`,
          fromId: sourceId,
          toId: findingMapId,
          tone,
          dashed: tone === "rejected",
        });
      }
    });
  });

  // Unassigned findings or runs remain visible in a dedicated lane so no ledger record is lost.
  if (unassignedRuns.length > 0 || unassignedFindings.length > 0) {
    const laneY = TOP_PAD + snapshot.branches.length * LANE_SPACING_Y;
    const groupNodeId = "unassigned:group";
    nodes.push({
      id: groupNodeId,
      kind: "unassigned",
      label: resolve(msg("Unassigned records")),
      subtitle: resolve(
        msg("{runs} runs · {claims} claims", {
          runs: unassignedRuns.length,
          claims: unassignedFindings.length,
        }),
      ),
      statusText: "unassigned",
      tone: "planned",
      x: 310,
      y: laneY,
      linkedRunIds: unassignedRuns.map((run) => run.id),
    });
    edges.push({
      id: `edge:${rootId}->${groupNodeId}`,
      fromId: rootId,
      toId: groupNodeId,
      tone: "planned",
      dashed: true,
    });
    unassignedFindings.forEach((finding, idx) => {
      const mapId = `finding:${finding.id}`;
      const tone = toneForFinding(finding);
      nodes.push({
        id: mapId,
        kind: "claim",
        label: resolve(msg("Claim {label}", { label: finding.label })),
        subtitle: finding.claim,
        statusText: finding.status,
        tone,
        x: 780,
        y: laneY + idx * 44,
        findingId: finding.id,
        linkedRunIds: finding.evidenceRunIds,
      });
      edges.push({
        id: `edge:${groupNodeId}->${mapId}`,
        fromId: groupNodeId,
        toId: mapId,
        tone,
        dashed: true,
      });
    });
  }

  const visibleNodes = nodes.filter((node) => matchesFilter(node, filter));
  const visibleIds = new Set(visibleNodes.map((node) => node.id));
  const visibleEdges = edges.filter(
    (edge) => visibleIds.has(edge.fromId) && visibleIds.has(edge.toId),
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
    nodes: visibleNodes,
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
  const waitingNode = nodes.find((node) => node.gateId !== undefined || node.tone === "waiting");
  if (waitingNode) return waitingNode.id;
  return nodes[1]?.id ?? nodes[0]?.id ?? null;
}

export function mapEdgeBezierPath(from: ResearchMapNode, to: ResearchMapNode): string {
  const dx = Math.max(40, Math.round((to.x - from.x) * 0.5));
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}
