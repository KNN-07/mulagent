// oxlint-disable-next-line effecttsgo/node-builtin-import -- Read bundled YAML before entering the synchronous state machine.
import * as NodeFS from "node:fs";
import { parse } from "yaml";
import * as S from "effect/Schema";
import {
  GateKind,
  GateId,
  NodeKind,
  WorkflowNodeId,
  type BranchId,
  type Gate,
  type ResearchSnapshot,
  type WorkflowNode,
} from "@t3tools/contracts/research";
import { exceedsGpuBudget, needsApproval } from "./gates.ts";
import { evaluateLadder, type KillRule, type RungResult } from "./ladder.ts";

const isNodeKind = S.is(NodeKind);
const nonempty = S.String.check(S.isMinLength(1));
const nodeDefinition = S.Struct({
  agent: nonempty,
  needs: S.optional(S.Array(nonempty)),
  gate: S.optional(GateKind),
  mode: S.optional(S.Literals(["fanout", "tournament", "join"])),
  controller: S.optional(S.Literal("hillclimb")),
  k: S.optional(S.Int),
  budget_hours: S.optional(S.Number),
  out: S.optional(nonempty),
  kind: S.optional(NodeKind),
});
const fileSchema = S.Struct({ name: nonempty, nodes: S.Record(nonempty, nodeDefinition) });
export type Workflow = typeof fileSchema.Type & { readonly order: readonly string[] };
export function parseWorkflow(source: string): Workflow {
  const flow = S.decodeUnknownSync(fileSchema, { onExcessProperty: "error" })(parse(source));
  const ordered = new Map<string, typeof nodeDefinition.Type>();
  const visiting = new Set<string>();
  function visit(key: string) {
    if (ordered.has(key)) return;
    if (visiting.has(key)) throw new Error("Workflow cycle at " + key);
    if (!Object.hasOwn(flow.nodes, key)) throw new Error("Unknown dependency " + key);
    const node = flow.nodes[key]!;
    visiting.add(key);
    const needs = node.needs ?? [];
    if (new Set(needs).size !== needs.length) throw new Error("Duplicate dependency on " + key);
    if (node.k !== undefined && (node.mode !== "join" || node.k < 1 || !needs.length))
      throw new Error("Invalid join threshold on " + key);
    if (
      node.budget_hours !== undefined &&
      (!Number.isFinite(node.budget_hours) || node.budget_hours < 0)
    )
      throw new Error("Invalid GPU-hour budget on nodes." + key + ".budget_hours");
    needs.forEach(visit);
    ordered.set(key, node);
    visiting.delete(key);
  }
  if (!Object.keys(flow.nodes).length) throw new Error("Workflow is empty");
  Object.keys(flow.nodes).forEach(visit);
  return { ...flow, order: [...ordered.keys()] };
}

export type DefaultWorkflow = "research" | "survey" | "prove" | "hillclimb" | "reproduce";
declare const __MULAGENT_WORKFLOWS__: Record<DefaultWorkflow, string>;
export function workflowSource(name: DefaultWorkflow) {
  if (typeof __MULAGENT_WORKFLOWS__ !== "undefined") return __MULAGENT_WORKFLOWS__[name];
  return NodeFS.readFileSync(new URL(`../workflows/${name}.yaml`, import.meta.url), "utf8");
}
export function loadWorkflow(name: DefaultWorkflow) {
  return parseWorkflow(workflowSource(name));
}

export type WorkflowEvent =
  | { type: "node-finished"; nodeId: WorkflowNodeId; failed?: boolean }
  | { type: "node-skipped"; nodeId: WorkflowNodeId }
  | { type: "retry-branch"; nodeId: WorkflowNodeId }
  | { type: "gate-answered"; nodeId: WorkflowNodeId; gateId: GateId; proceed: boolean }
  | { type: "budget-exceeded"; nodeId: WorkflowNodeId; gpuHours: number }
  | { type: "branch-pruned"; branchId: BranchId; reason?: string | undefined }
  | { type: "edit-node"; nodeId: WorkflowNodeId; note?: string }
  | { type: "loop-back"; nodeId: WorkflowNodeId; fromNodeId: WorkflowNodeId }
  | {
      type: "evaluate-rung";
      branchId: BranchId;
      nodeId?: WorkflowNodeId;
      results: readonly RungResult[];
      rule?: KillRule;
    };

export type WorkflowAction =
  | {
      type: "start-node";
      node: WorkflowNode;
      agent: string;
      mode?: "fanout" | "tournament" | "join";
      out?: string;
    }
  | { type: "cancel-node"; nodeId: WorkflowNodeId }
  | { type: "skip-gate"; gateId: GateId }
  | { type: "resume-node"; nodeId: WorkflowNodeId }
  | { type: "pause-node"; nodeId: WorkflowNodeId }
  | { type: "open-gate"; nodeId: WorkflowNodeId; gateId: GateId; kind: Gate["kind"] }
  | { type: "prune-branch"; branchId: BranchId; reason: string }
  | { type: "promote-rung"; branchId: BranchId; rung: "small" | "target" };

const instanceKey = (key: string, branch?: BranchId) => JSON.stringify([key, branch ?? null]);

export function workflowBranchId(snapshot: ResearchSnapshot, node: WorkflowNode) {
  return node.branchId ?? (node.agent === "experimenter" ? snapshot.branches[0]?.id : undefined);
}

export function advanceWorkflow(
  flow: Workflow,
  snapshot: ResearchSnapshot,
  events: readonly WorkflowEvent[] = [],
  gpuThreshold = snapshot.project.riskGpuHours ?? 20,
) {
  const project = snapshot.project;
  const latest = new Map<string, WorkflowNode>();
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const persisted = new Set(byId.keys());
  for (const n of snapshot.nodes) latest.set(instanceKey(n.key, n.branchId), n);
  const actions: WorkflowAction[] = [];
  const changed = new Map<WorkflowNodeId, WorkflowNode>();
  const save = (n: WorkflowNode) => {
    latest.set(instanceKey(n.key, n.branchId), n);
    byId.set(n.id, n);
    changed.set(n.id, n);
  };
  const nextId = (key: string, branch?: BranchId, revision = 1) =>
    WorkflowNodeId.make(JSON.stringify([project.id, key, branch ?? null, revision]));
  const pruned = new Set(snapshot.branches.filter((b) => b.status === "pruned").map((b) => b.id));
  const closePendingGates = (node: WorkflowNode) => {
    const ids = new Set(
      snapshot.gates.filter((g) => g.nodeId === node.id && g.status === "open").map((g) => g.id),
    );
    for (const a of actions) if (a.type === "open-gate" && a.nodeId === node.id) ids.add(a.gateId);
    for (const id of ids) actions.push({ type: "skip-gate", gateId: id });
  };
  const prune = (branch: BranchId, reason: string) => {
    if (!pruned.has(branch)) actions.push({ type: "prune-branch", branchId: branch, reason });
    pruned.add(branch);
    for (const n of latest.values())
      if (
        workflowBranchId(snapshot, n) === branch &&
        !["done", "skipped", "failed", "pruned"].includes(n.status)
      ) {
        if (n.status === "waiting-gate" || n.status === "waiting-question") closePendingGates(n);
        save({ ...n, status: "pruned" });
      }
  };
  // Materialize only after every dependency has instances. Branches can be chosen at a prior gate.
  const materialize = (key: string) => {
    const def = flow.nodes[key]!;
    if (def.mode === "fanout") {
      const needs = def.needs ?? [];
      if (
        needs.some(
          (need) =>
            ![...latest.values()].some(
              (n) => n.key === need && ["done", "skipped", "failed", "pruned"].includes(n.status),
            ),
        )
      )
        return;
    }
    const branches =
      def.mode === "fanout"
        ? snapshot.branches.filter((b) => b.kind !== "lean").map((b) => b.id)
        : [undefined];
    for (const branchId of branches) {
      if (latest.has(instanceKey(key, branchId))) continue;
      const parents = (def.needs ?? []).map((need) =>
        [...latest.values()].filter(
          (n) => n.key === need && (!branchId || !n.branchId || n.branchId === branchId),
        ),
      );
      if (parents.some((p) => p.length === 0)) continue;
      const parentIds = parents.flat().map((p) => p.id);
      if (def.k !== undefined && def.k > parentIds.length)
        throw new Error("Join threshold exceeds parent count for " + key);
      const kind = def.kind ?? (isNodeKind(key) ? key : "custom");
      save({
        id: nextId(key, branchId),
        researchProjectId: project.id,
        key,
        kind,
        agent: def.agent,
        title: key,
        status: branchId && pruned.has(branchId) ? "pruned" : "pending",
        parentIds,
        ...(branchId ? { branchId } : {}),
      });
    }
  };
  const gateId = (node: WorkflowNode, purpose: string) =>
    GateId.make(JSON.stringify([node.id, purpose]));
  const open = (n: WorkflowNode, kind: Gate["kind"], purpose: string = kind) => {
    save({ ...n, status: kind === "question" ? "waiting-question" : "waiting-gate" });
    actions.push({ type: "open-gate", nodeId: n.id, gateId: gateId(n, purpose), kind });
  };
  const start = (n: WorkflowNode) => {
    const def = flow.nodes[n.key]!;
    const node: WorkflowNode = { ...n, status: "running" };
    save(node);
    actions.push({
      type: "start-node",
      node,
      agent: def.agent,
      ...(def.mode ? { mode: def.mode } : {}),
      ...(def.out ? { out: def.out } : {}),
    });
  };
  const eventsToApply = [...events];
  for (const event of eventsToApply) {
    if (event.type === "branch-pruned") {
      prune(event.branchId, event.reason ?? "branch pruned");
      continue;
    }
    if (event.type === "evaluate-rung") {
      const branch = snapshot.branches.find((b) => b.id === event.branchId);
      if (!branch || pruned.has(branch.id) || !["promoted", "running"].includes(branch.status))
        continue;
      const decision = evaluateLadder(branch.rung, event.results, branch.spentGpuHours, event.rule);
      if (decision.type === "prune") prune(branch.id, decision.reason);
      if (decision.type === "promote") {
        actions.push({ type: "promote-rung", branchId: branch.id, rung: decision.rung });
        if (event.nodeId) eventsToApply.push({ type: "retry-branch", nodeId: event.nodeId });
      }
      continue;
    }
    const n = byId.get(event.nodeId);
    if (!n || latest.get(instanceKey(n.key, n.branchId))?.id !== n.id) continue;
    const def = flow.nodes[n.key]!;
    switch (event.type) {
      case "retry-branch":
      case "loop-back":
      case "edit-node": {
        const origin = event.type === "loop-back" ? byId.get(event.fromNodeId) : undefined;
        if (
          event.type === "loop-back" &&
          (!origin || !["done", "failed", "pruned", "skipped"].includes(origin.status))
        )
          throw new Error("Loop origin must be a completed node");
        const replacements = new Map<WorkflowNodeId, WorkflowNodeId>();
        const replace = (old: WorkflowNode) => {
          const id = nextId(
            old.key,
            old.branchId,
            1 +
              [...byId.values()].filter((v) => v.key === old.key && v.branchId === old.branchId)
                .length,
          );
          if (old.status === "running" && event.type !== "retry-branch")
            actions.push({ type: "cancel-node", nodeId: old.id });
          if (old.status === "waiting-gate" || old.status === "waiting-question")
            closePendingGates(old);
          if (!["done", "failed", "pruned", "skipped"].includes(old.status))
            save({
              ...old,
              status: event.type === "retry-branch" && old.id === n.id ? "done" : "skipped",
            });
          replacements.set(old.id, id);
          const {
            direction: _direction,
            summary: _s,
            verdict: _v,
            startedAt: _start,
            endedAt: _end,
            ...base
          } = old;
          save({
            ...base,
            id,
            status: "pending",
            parentIds: old.parentIds.map((p) => replacements.get(p) ?? p),
            ...(event.type === "edit-node" && old.id === n.id && event.note
              ? { summary: event.note }
              : {}),
          });
        };
        const beforeEdit = [...latest.values()].filter((old) => old.id !== n.id);
        replace(n);
        if (origin || event.type === "retry-branch") {
          const first = byId.get(replacements.get(n.id)!)!;
          save({ ...first, parentIds: [...new Set([...first.parentIds, (origin ?? n).id])] });
        }
        for (const key of flow.order)
          for (const old of beforeEdit) {
            if (old.key !== key) continue;
            if (event.type === "loop-back" && n.key === "ideas") {
              if (
                old.branchId ||
                !["plan", "formalize", "prove", "analyze", "merge", "review", "report"].includes(
                  key,
                )
              )
                continue;
              replace(old);
              if (key === "analyze") {
                const plan = latest.get(instanceKey("plan"));
                const analysis = byId.get(replacements.get(old.id)!)!;
                if (plan) save({ ...analysis, parentIds: [...analysis.parentIds, plan.id] });
              }
            } else if (old.parentIds.some((p) => replacements.has(p))) replace(old);
          }
        break;
      }
      case "node-skipped":
        if (n.status === "running") save({ ...n, status: "skipped" });
        break;
      case "node-finished":
        if (n.status !== "running") break;
        if (
          !event.failed &&
          def.gate &&
          def.gate !== "budget" &&
          !(def.gate === "claims" && n.agent === "writer") &&
          (def.gate === "pick-ideas" ||
            def.gate === "lean-statement" ||
            needsApproval(project.approvalMode, def.gate))
        )
          open(n, def.gate);
        else save({ ...n, status: event.failed ? "failed" : "done" });
        break;
      case "budget-exceeded":
        if (
          !project.uncappedCompute &&
          n.status === "running" &&
          exceedsGpuBudget(event.gpuHours, gpuThreshold) &&
          !snapshot.gates.some((g) => g.id === gateId(n, "overrun")) &&
          !actions.some((a) => a.type === "open-gate" && a.gateId === gateId(n, "overrun"))
        ) {
          actions.push({ type: "pause-node", nodeId: n.id });
          open(n, "budget", "overrun");
        }
        break;
      case "gate-answered": {
        if (n.status !== "waiting-gate" && n.status !== "waiting-question") break;
        const staged = actions.findLast((a) => a.type === "open-gate" && a.nodeId === n.id);
        const stored = snapshot.gates.findLast((g) => g.nodeId === n.id);
        const current = staged?.type === "open-gate" ? staged.gateId : stored?.id;
        if (current !== event.gateId) break;
        const midTurnQuestion = stored?.kind === "question" && current !== gateId(n, "question");
        if (event.proceed && (current === gateId(n, "overrun") || midTurnQuestion)) {
          save({ ...n, status: "running" });
          actions.push({ type: "resume-node", nodeId: n.id });
        } else if (event.proceed && current === gateId(n, "budget")) start(n);
        else {
          if (current === gateId(n, "overrun")) actions.push({ type: "cancel-node", nodeId: n.id });
          const proceed = event.proceed || stored?.kind === "lean-statement";
          save({ ...n, status: proceed ? "done" : "pruned" });
          const branch = workflowBranchId(snapshot, n);
          if (!proceed && branch && n.agent === "experimenter")
            prune(branch, "Experiment decision declined");
        }
        break;
      }
    }
  }
  for (const key of flow.order) {
    materialize(key);
    for (let n of latest.values()) {
      if (n.key !== key || n.status !== "pending") continue;
      const branch = workflowBranchId(snapshot, n);
      if (branch && pruned.has(branch)) {
        save({ ...n, status: "pruned" });
        continue;
      }
      const def = flow.nodes[n.key]!;
      if (def.mode === "join" && !persisted.has(n.id)) {
        const needs = new Set(def.needs);
        const parents = [...latest.values()].filter((node) => needs.has(node.key));
        const additional = n.parentIds.filter((id) => !needs.has(byId.get(id)!.key));
        const parentIds = [...new Set([...parents.map((node) => node.id), ...additional])];
        if (JSON.stringify(parentIds) !== JSON.stringify(n.parentIds)) {
          n = { ...n, parentIds };
          save(n);
        }
      }
      const statuses = n.parentIds.map((id) => byId.get(id)?.status);
      const required = def.k ?? statuses.length;
      const done = statuses.filter((s) => s === "done" || s === "skipped").length;
      const lost = statuses.filter((s) => s === "failed" || s === "pruned").length;
      const terminalJoin = def.mode === "join" && def.k === undefined;
      if (!terminalJoin && statuses.length - lost < required) {
        if (branch && n.agent === "experimenter" && n.key === "repro")
          prune(branch, "Reproduction prerequisites not met");
        else save({ ...n, status: "pruned" });
      } else if ((terminalJoin ? done + lost : done) >= required) {
        if (snapshot.branches.some((b) => b.id === branch && b.paused)) continue;
        if (
          n.agent === "writer" &&
          snapshot.findings.some((f) => f.status !== "approved" && f.status !== "rejected")
        )
          continue;
        if (
          !project.uncappedCompute &&
          (def.gate === "budget" || exceedsGpuBudget(def.budget_hours ?? 0, gpuThreshold))
        )
          open(n, "budget");
        else start(n);
      }
    }
  }
  const nodes: WorkflowNode[] = [];
  const emitted = new Set<WorkflowNodeId>();
  const emit = (node: WorkflowNode) => {
    if (emitted.has(node.id)) return;
    emitted.add(node.id);
    for (const id of node.parentIds) {
      const parent = changed.get(id);
      if (parent) emit(parent);
    }
    nodes.push(node);
  };
  for (const node of changed.values()) emit(node);
  return { nodes, actions };
}
