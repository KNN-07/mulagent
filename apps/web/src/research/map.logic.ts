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
} from "@t3tools/contracts/research";

import { isKeptRun } from "@t3tools/research-report/chart";
import { mSource, msg, part, plural } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { resolveProjectStatus } from "./overview.logic";
import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import {
  BRANCH_STATUS_LABELS,
  FINDING_STATUS_LABELS,
  NODE_STATUS_LABELS,
  runVerdictLabel,
  formatMetricCompact,
  resolveMetricPlaceholders,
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
  readonly path: string;
}

type DraftMapNode = Omit<ResearchMapNode, "x" | "y"> & {
  readonly column: number;
  readonly row: number;
  readonly parentIds: ReadonlyArray<string>;
};

export const MAP_NODE_SIZE = { width: 200, height: 68 } as const;
const GUTTER = 44;
const COLUMN_WIDTH = MAP_NODE_SIZE.width + GUTTER;
const ROW_HEIGHT = 84;

/** Question, shared stages, branches, branch stages, then claims and the stages that merge branches. */
const COLUMN = { question: 0, stage: 1, branch: 2, branchStage: 3, outcome: 4 } as const;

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
    case "skipped":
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

function matchesFilter(
  node: Pick<ResearchMapNode, "kind" | "tone" | "gateId">,
  filter: MapFilterMode,
): boolean {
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
  resolve: MessageResolver = mSource,
): ResearchMapModel {
  const drafts: DraftMapNode[] = [];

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
  const visibleIds = new Set([rootId]);
  const addNode = (
    node: Omit<DraftMapNode, "parentIds">,
    parents: Iterable<string>,
    fallback: string,
  ) => {
    if (!matchesFilter(node, filter)) return false;
    const visibleParents = [...new Set(parents)].filter((id) => visibleIds.has(id));
    drafts.push({
      ...node,
      parentIds: visibleParents.length
        ? visibleParents
        : [visibleIds.has(fallback) ? fallback : rootId],
    });
    visibleIds.add(node.id);
    return true;
  };

  const nodeById = new Map(snapshot.nodes.map((node) => [node.id, node] as const));
  const inBranch = (node: WorkflowNode) => !!node.branchId && branchById.has(node.branchId);
  const followsBranch = (node: WorkflowNode, seen = new Set<WorkflowNodeId>()): boolean =>
    node.parentIds.some((id) => {
      const parent = nodeById.get(id);
      if (!parent || seen.has(id)) return false;
      seen.add(id);
      return inBranch(parent) || followsBranch(parent, seen);
    });

  const addStage = (stage: WorkflowNode, column: number, row: number, branchId?: BranchId) => {
    const id = `wf:${stage.id}`;
    const gate = openGateByNodeId.get(stage.id);
    const linkedRunIds = runsByNode.get(stage.id) ?? [];
    // The branch node already links back to the shared stages.
    const parents = stage.parentIds.filter((parentId) => {
      const parent = nodeById.get(parentId);
      return parent && (!branchId || inBranch(parent));
    });
    const added = addNode(
      {
        id,
        kind: "workflow-node",
        label: stage.title,
        subtitle:
          stage.verdict ?? stage.summary ?? (stage.kind === "custom" ? stage.key : stage.kind),
        statusText: resolve(NODE_STATUS_LABELS[stage.status]),
        tone: gate ? "waiting" : toneForWorkflowNode(stage.status),
        column,
        row,
        ...(branchId ? { branchId } : {}),
        workflowNodeId: stage.id,
        ...(gate ? { gateId: gate.id } : {}),
        linkedRunIds,
      },
      parents.map((parentId) => `wf:${parentId}`),
      branchId ? `branch:${branchId}` : rootId,
    );
    if (added) for (const runId of linkedRunIds) sourceByRunId.set(runId, id);
    return added;
  };

  const mergeStages = unassignedNodes.filter((stage) => followsBranch(stage));
  let stageRow = 0;
  for (const stage of unassignedNodes) {
    if (!mergeStages.includes(stage) && addStage(stage, COLUMN.stage, stageRow)) stageRow++;
  }

  let branchRow = 0;
  for (const branch of snapshot.branches) {
    const branchId = branch.id;
    const id = `branch:${branchId}`;
    const stages = nodesByBranchId.get(branchId) ?? [];
    const runs = runsByBranchId.get(branchId) ?? [];
    const gate = stages.map((stage) => openGateByNodeId.get(stage.id)).find(Boolean);
    const parents =
      branch.parentBranchId && branchById.has(branch.parentBranchId)
        ? [`branch:${branch.parentBranchId}`]
        : stages.flatMap((stage) =>
            stage.parentIds
              .filter((parentId) => {
                const parent = nodeById.get(parentId);
                return parent && !inBranch(parent);
              })
              .map((parentId) => `wf:${parentId}`),
          );
    const added = addNode(
      {
        id,
        kind: "branch",
        label: branch.spec?.hypothesis || `${branch.label} · ${branch.title}`,
        subtitle: `${branch.label} · ${branch.rung}`,
        statusText: gate
          ? resolve(NODE_STATUS_LABELS["waiting-gate"])
          : resolve(BRANCH_STATUS_LABELS[branch.status]),
        tone: toneForBranch(branch, !!gate),
        column: COLUMN.branch,
        row: branchRow,
        branchId,
        ...(gate ? { gateId: gate.id } : {}),
        linkedRunIds: runs.map((run) => run.id),
      },
      parents,
      rootId,
    );
    if (added) for (const run of runs) sourceByRunId.set(run.id, id);
    let row = branchRow;
    for (const stage of stages) {
      if (addStage(stage, COLUMN.branchStage, row, branchId)) row++;
    }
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
        const runAdded = addNode(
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
            column: COLUMN.branchStage,
            row,
            branchId,
            runId: run.id,
            linkedRunIds: [run.id],
          },
          [id],
          rootId,
        );
        if (runAdded) {
          sourceByRunId.set(run.id, runId);
          row++;
        }
      }
    }
    branchRow = Math.max(row, branchRow + (added ? 1 : 0));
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
          msg`${plural({ runs: unassignedRuns.length }, { one: part`${{ runs: unassignedRuns.length }} run`, other: part`${{ runs: unassignedRuns.length }} runs` })} · ${plural({ claims: unassignedFindings.length }, { one: part`${{ claims: unassignedFindings.length }} claim`, other: part`${{ claims: unassignedFindings.length }} claims` })}`,
        ),
        statusText: resolve(msg("Unassigned records")),
        tone: "planned",
        column: COLUMN.branch,
        row: branchRow,
        linkedRunIds: unassignedRuns.map((run) => run.id),
      },
      [],
      rootId,
    );
  }

  let outcomeRow = 0;
  for (const finding of snapshot.findings) {
    const sources = new Set<string>();
    const branchIds = new Set<BranchId>();
    for (const runId of finding.evidenceRunIds) {
      const run = runById.get(runId);
      if (run && branchById.has(run.branchId)) branchIds.add(run.branchId);
      const source = sourceByRunId.get(runId);
      if (source) sources.add(source);
    }
    const branchId = branchIds.size === 1 ? [...branchIds][0] : undefined;
    const sourceRow = drafts.find((node) => sources.has(node.id))?.row ?? 0;
    const row = Math.max(outcomeRow, sourceRow);
    const added = addNode(
      {
        id: `finding:${finding.id}`,
        kind: "claim",
        label: resolve(msg`Claim ${{ label: finding.label }}`),
        subtitle: resolveMetricPlaceholders(finding.claim, snapshot.metrics, resolve),
        statusText: resolve(FINDING_STATUS_LABELS[finding.status]),
        tone: toneForFinding(finding),
        column: COLUMN.outcome,
        row,
        ...(branchId ? { branchId } : {}),
        findingId: finding.id,
        linkedRunIds: finding.evidenceRunIds,
      },
      sources,
      branchIds.size === 0 ? groupId : rootId,
    );
    if (added) outcomeRow = row + 1;
  }
  for (const stage of mergeStages) {
    if (addStage(stage, COLUMN.outcome, outcomeRow)) outcomeRow++;
  }

  const status = resolveProjectStatus(snapshot);
  const rootStatus =
    status === "review-gate" ? "waiting-gate" : status === "dormant" ? "pending" : status;
  drafts.unshift({
    id: rootId,
    kind: "question",
    label: snapshot.project.goal.trim() || snapshot.project.title,
    subtitle: snapshot.project.workflow,
    statusText: resolve(NODE_STATUS_LABELS[rootStatus]),
    tone: toneForWorkflowNode(rootStatus),
    column: COLUMN.question,
    row: 0,
    parentIds: [],
    linkedRunIds: [],
  });
  const { nodes, edges, width, height } = layoutMap(drafts);

  // A critic-passed claim still waits at the review gate; only approval makes it hold.
  const claimsHold = snapshot.findings.filter((finding) => finding.status === "approved").length;
  const rejected =
    snapshot.branches.filter(
      (branch) =>
        branch.status === "pruned" || branch.status === "skipped" || branch.status === "failed",
    ).length +
    snapshot.findings.filter(
      (finding) => finding.status === "rejected" || finding.status === "critic-broken",
    ).length;
  // As the fleet page counts: every running step, then running loops between steps. A promoted
  // branch can still have a step running.
  const runningNodes = snapshot.nodes.filter((node) => node.status === "running");
  const busyBranchIds = new Set(runningNodes.map((node) => node.branchId));
  const running =
    runningNodes.length +
    snapshot.branches.filter(
      (branch) => branch.status === "running" && !branch.paused && !busyBranchIds.has(branch.id),
    ).length;

  return {
    width,
    height,
    nodes,
    edges,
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

interface Point {
  readonly x: number;
  readonly y: number;
}

function roundedPath(points: ReadonlyArray<Point>): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let path = `M ${first.x} ${first.y}`;
  rest.forEach((corner, index) => {
    const previous = points[index]!;
    const next = rest[index + 1];
    const reach = (other: Point) => Math.abs(other.x - corner.x) + Math.abs(other.y - corner.y);
    const radius = next ? Math.min(8, reach(previous) / 2, reach(next) / 2) : 0;
    if (!next || radius === 0) {
      path += ` L ${corner.x} ${corner.y}`;
      return;
    }
    const toward = (other: Point) =>
      `${corner.x + Math.sign(other.x - corner.x) * radius} ${corner.y + Math.sign(other.y - corner.y) * radius}`;
    path += ` L ${toward(previous)} Q ${corner.x} ${corner.y} ${toward(next)}`;
  });
  return path;
}

/**
 * Links leave a node on the right and enter the next one on the left. Every vertical run has its
 * own lane in the gutter between two columns, so a link never passes behind a node.
 */
function layoutMap(drafts: ReadonlyArray<DraftMapNode>) {
  const usedColumns = [...new Set(drafts.map((node) => node.column))].sort((a, b) => a - b);
  const placed = drafts.map(({ column, row, parentIds, ...node }) => {
    const gridColumn = usedColumns.indexOf(column);
    const position = {
      x: gridColumn * COLUMN_WIDTH + MAP_NODE_SIZE.width / 2,
      y: (row + 0.5) * ROW_HEIGHT,
    };
    return { node: { ...node, ...position }, column: gridColumn, row, parentIds };
  });
  const placedById = new Map(placed.map((entry) => [entry.node.id, entry] as const));

  const links = placed.flatMap((to) =>
    to.parentIds.flatMap((parentId) => {
      const from = placedById.get(parentId);
      return from ? [{ id: `edge:${parentId}->${to.node.id}`, from, to }] : [];
    }),
  );
  type Lane = { linkId: string; fromY: number; toY: number };
  const lanesByGutter = new Map<number, Lane[]>();
  const addLane = (gutter: number, linkId: string, fromY: number, toY: number) => {
    if (fromY === toY) return;
    lanesByGutter.set(gutter, [...(lanesByGutter.get(gutter) ?? []), { linkId, fromY, toY }]);
  };

  const routes = links.map(({ id, from, to }) => {
    const sameColumn = from.column === to.column;
    if (sameColumn && to.row === from.row + 1) return { id, from, to, kind: "down" as const };
    if (sameColumn || to.column === from.column + 1) {
      addLane(to.column, id, from.node.y, to.node.y);
      return { id, from, to, kind: sameColumn ? ("loop" as const) : ("step" as const) };
    }
    const rowIsClear = !placed.some(
      (other) => other.row === from.row && other.column > from.column && other.column < to.column,
    );
    const crossY = rowIsClear && to.column > from.column ? from.node.y : to.node.y - ROW_HEIGHT / 2;
    addLane(from.column + 1, id, from.node.y, crossY);
    addLane(to.column, id, crossY, to.node.y);
    return { id, from, to, kind: "cross" as const, crossY };
  });

  // Ordered so links that fan out from, or into, one node nest instead of crossing.
  for (const lanes of lanesByGutter.values()) {
    lanes.sort((a, b) => {
      const aUp = a.toY < a.fromY;
      const bUp = b.toY < b.fromY;
      if (aUp !== bUp) return aUp ? -1 : 1;
      const order = a.fromY - b.fromY || a.toY - b.toY;
      return aUp ? order : -order;
    });
  }
  const laneX = (gutter: number, linkId: string) => {
    const lanes = lanesByGutter.get(gutter) ?? [];
    const lane = lanes.findIndex((entry) => entry.linkId === linkId);
    const share = lane < 0 ? 0.5 : (lane + 1) / (lanes.length + 1);
    return Math.round(gutter * COLUMN_WIDTH - GUTTER + GUTTER * share);
  };

  const edges = routes.map((route): ResearchMapEdge => {
    const { id, from, to } = route;
    const start = from.node;
    const end = to.node;
    const right = start.x + MAP_NODE_SIZE.width / 2;
    const left = end.x - MAP_NODE_SIZE.width / 2;
    let points: Point[];
    if (route.kind === "down") {
      points = [
        { x: start.x, y: start.y + MAP_NODE_SIZE.height / 2 },
        { x: end.x, y: end.y - MAP_NODE_SIZE.height / 2 },
      ];
    } else if (route.kind === "cross") {
      const exitX = laneX(from.column + 1, id);
      const entryX = laneX(to.column, id);
      points = [
        { x: right, y: start.y },
        { x: exitX, y: start.y },
        { x: exitX, y: route.crossY },
        { x: entryX, y: route.crossY },
        { x: entryX, y: end.y },
        { x: left, y: end.y },
      ];
    } else {
      const x = laneX(to.column, id);
      points = [
        { x: route.kind === "loop" ? left : right, y: start.y },
        { x, y: start.y },
        { x, y: end.y },
        { x: left, y: end.y },
      ];
    }
    return {
      id,
      fromId: start.id,
      toId: end.id,
      tone: end.tone,
      dashed: end.tone === "planned" || end.tone === "rejected",
      path: roundedPath(
        points.filter(
          (point, index) =>
            index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y,
        ),
      ),
    };
  });

  return {
    nodes: placed.map((entry): ResearchMapNode => entry.node),
    edges,
    width: usedColumns.length * COLUMN_WIDTH - GUTTER,
    height: Math.max(...placed.map((entry) => entry.row + 1)) * ROW_HEIGHT,
  };
}
