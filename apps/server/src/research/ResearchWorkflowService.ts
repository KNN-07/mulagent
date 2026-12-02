import * as Compute from "./ResearchComputeService.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Workflow session identifiers are allocated inside synchronous ledger transactions.
import * as NodeCrypto from "node:crypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import {
  BranchId,
  CommandId,
  FindingId,
  GateId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ResearchOperationError,
  ResearchProjectId,
  ThreadId,
  WorkflowNodeId,
  RunId,
  type ApprovalMode,
  type Gate,
  type ResearchBranch,
  type ResearchProject,
} from "@t3tools/contracts";
import { rolePrompt } from "@t3tools/research-agents/prompt";
import { ServerConfig } from "../config.ts";
import { ModelRouter, routerFromJson, type ModelRoute } from "@t3tools/research-agents/modelRouter";
import { roleSchemas, type Role } from "@t3tools/research-agents/roles";
import {
  advanceWorkflow,
  canonicalJson,
  parseWorkflow,
  workflowSource,
  type DefaultWorkflow,
  type WorkflowEvent,
} from "@t3tools/research-core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { makeStageDeliverables, ResearchLiteratureSearch } from "./stageDeliverables.ts";

export const runtimeForApproval = {
  autonomous: "full-access",
  "ask-risky": "auto-accept-edits",
  "ask-always": "approval-required",
} as const satisfies Record<ApprovalMode, string>;
const isResearchOperationError = Schema.is(ResearchOperationError);

export function nativeModelSelection(route: ModelRoute) {
  const option = { openai: "reasoningEffort", anthropic: "effort", google: "thought_level" }[
    route.family
  ];
  return {
    instanceId: ProviderInstanceId.make(route.instanceId),
    model: route.model,
    options: [{ id: option, value: route.effort }],
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clock = yield* Clock.Clock;
  const timestamp = () => DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()));
  const store = yield* ResearchLedgerService.ResearchLedgerService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const projects = yield* ProjectStoreV2;
  const config = yield* ServerConfig;
  const routesFile = path.join(path.dirname(config.settingsPath), "research-routes.json");
  const router = (yield* fs.exists(routesFile))
    ? routerFromJson(yield* fs.readFileString(routesFile))
    : new ModelRouter();
  const cache = new Map<string, ReturnType<typeof parseWorkflow>>();
  const compute = yield* Compute.ResearchComputeService;
  const ledger = store.ledger,
    db = store.db;
  const stages = makeStageDeliverables(store, compute, yield* ResearchLiteratureSearch, timestamp);
  db.exec(
    `CREATE TABLE IF NOT EXISTS research_cursor(seq INTEGER NOT NULL);
     INSERT INTO research_cursor SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM research_cursor);
     CREATE INDEX IF NOT EXISTS research_open_runs_by_node ON runs(node)
       WHERE json_extract(payload,'$.endedAt') IS NULL;`,
  );
  const find = (table: "gates" | "branches" | "findings", id: string) => {
    const row = db.prepare(`SELECT project FROM ${table} WHERE id=?`).get(id);
    if (!row) throw Error("Unknown research entity");
    return ResearchProjectId.make(String(row.project));
  };
  const advance = (
    id: ResearchProjectId,
    inputs: readonly WorkflowEvent[],
    parsed?: ReturnType<typeof parseWorkflow>,
  ) => {
    const snapshot = ledger.snapshot(id);
    const flow =
      parsed ??
      cache.get(id) ??
      parseWorkflow(
        String(
          db.prepare("SELECT source FROM research_workflows WHERE project=?").get(id)?.source ??
            workflowSource(snapshot.project.workflow as DefaultWorkflow),
        ),
      );
    if (!parsed) cache.set(id, flow);
    const result = advanceWorkflow(flow, snapshot, inputs);
    const queueControl = (nodeId: WorkflowNodeId, action: string) =>
      db
        .prepare(
          "INSERT INTO research_controls SELECT ?,node,? FROM research_sessions WHERE node=? AND launched=1",
        )
        .run(NodeCrypto.randomUUID(), action, nodeId);
    for (const n of result.nodes) {
      const previous = snapshot.nodes.find((old) => old.id === n.id);
      if (n.status === "pruned" && previous?.status === "running")
        queueControl(n.id, "cancel-node");
      ledger.putNode({
        ...n,
        startedAt: n.startedAt ?? (n.status === "running" ? timestamp() : undefined),
        endedAt:
          n.endedAt ??
          (["done", "pruned", "failed", "skipped"].includes(n.status) ? timestamp() : undefined),
      });
    }
    for (const action of result.actions) {
      switch (action.type) {
        case "pause-node":
        case "resume-node":
        case "cancel-node":
          queueControl(action.nodeId, action.type);
          break;
        case "start-node":
          db.prepare(
            "INSERT OR IGNORE INTO research_sessions(node,project,thread) VALUES(?,?,?)",
          ).run(action.node.id, id, NodeCrypto.randomUUID());
          break;
        case "open-gate": {
          const shortlist =
            action.kind === "pick-ideas" ? stages.shortlist(action.nodeId) : undefined;
          ledger.openGate({
            id: action.gateId,
            researchProjectId: id,
            nodeId: action.nodeId,
            kind: action.kind,
            title: snapshot.project.title,
            body: shortlist
              ? "Choose one to three ideas to plan."
              : `Review ${action.kind} before continuing.`,
            multiSelect: shortlist !== undefined,
            selectionLimit: shortlist ? 3 : undefined,
            options: shortlist?.map((idea, index) => ({
              id: idea.id,
              label: idea.title,
              recommended: index === 0,
            })) ?? [
              { id: "proceed", label: "Proceed", recommended: true },
              { id: "stop", label: "Stop", recommended: false },
            ],
            createdAt: timestamp(),
          });
          break;
        }
        case "skip-gate":
          ledger.answerGate(id, action.gateId, "skip", timestamp());
          break;
        case "prune-branch":
        case "promote-rung": {
          const b = snapshot.branches.find((b) => b.id === action.branchId)!;
          if (action.type === "prune-branch") {
            compute.cancelBranch(id, action.branchId);
            for (const node of result.nodes.filter((n) => n.status === "pruned")) {
              db.prepare("DELETE FROM research_finished_turns WHERE node=?").run(node.id);
              db.prepare("DELETE FROM research_blocked_turns WHERE node=?").run(node.id);
              db.prepare(
                "DELETE FROM research_controls WHERE action IN ('resume-node','continue-loop','evaluate-ideas') AND node=?",
              ).run(node.id);
            }
          }
          ledger.putBranch(
            action.type === "prune-branch"
              ? { ...b, status: "pruned", paused: undefined }
              : { ...b, status: "promoted", rung: action.rung },
          );
          break;
        }
      }
    }
  };
  const nodeBranch = (snapshot: ReturnType<typeof ledger.snapshot>, nodeId: string) => {
    const node = snapshot.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    return node.branchId
      ? snapshot.branches.find((b) => b.id === node.branchId)
      : node.agent === "experimenter" && snapshot.branches[0]?.kind === "hillclimb"
        ? snapshot.branches[0]
        : undefined;
  };
  const getProject = (id: ProjectId) =>
    projects.get(id).pipe(
      Effect.mapError(() => new ResearchOperationError({ operation: "read T3 project" })),
      Effect.map(Option.getOrUndefined),
    );
  const dispatchLock = yield* Semaphore.make(1);
  const launchPending = Effect.fn("ResearchWorkflowService.launchPending")(function* (
    id: ResearchProjectId,
  ) {
    for (const row of db
      .prepare(
        "SELECT c.id,c.action,c.node,s.thread FROM research_controls c JOIN research_sessions s USING(node) WHERE s.project=? ORDER BY c.rowid",
      )
      .all(id)) {
      const snapshot = ledger.snapshot(id),
        threadId = ThreadId.make(String(row.thread));
      const commandId = CommandId.make(String(row.id)),
        projectId = snapshot.project.projectId;
      if (
        row.action === "resume-node" ||
        row.action === "continue-loop" ||
        row.action === "evaluate-ideas"
      ) {
        const branch = nodeBranch(snapshot, String(row.node));
        const node = snapshot.nodes.find((n) => n.id === row.node);
        if (branch?.paused) continue;
        if (
          branch?.status === "pruned" ||
          (row.action === "evaluate-ideas" && node?.status !== "running")
        ) {
          db.prepare("DELETE FROM research_controls WHERE id=?").run(row.id!);
          continue;
        }
        const gate = snapshot.gates.findLast((g) => g.nodeId === row.node && g.answer);
        const project = yield* getProject(projectId);
        const currentBranch = nodeBranch(ledger.snapshot(id), String(row.node));
        if (
          !project ||
          project.archivedAt ||
          currentBranch?.paused ||
          currentBranch?.status === "pruned"
        )
          continue;
        const evaluating = node && stages.hasIdeaEvidence(node);
        const outputSchema = evaluating
          ? stages.evaluationSchema
          : node && stages.requirement(node)?.schema;
        const text = [
          row.action === "continue-loop"
            ? "Research has resumed. Continue the experiment step from the current ledger state."
            : row.action === "resume-node"
              ? "Continue the research step with the recorded gate decision: " +
                canonicalJson(gate?.answer ?? null)
              : "",
          evaluating ? stages.evaluationPrompt(node) : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        const sent = yield* threads.sendToThread({
          projectId,
          threadId,
          commandId,
          messageId: MessageId.make(String(row.id)),
          text,
          attachments: [],
          mode: outputSchema ? "queue" : "auto",
          ...(outputSchema ? { outputSchema } : {}),
          createdBy: "agent",
          creationSource: "mcp",
        });
        db.prepare("INSERT OR REPLACE INTO research_resumed_runs VALUES(?,?)").run(
          threadId,
          sent.run.id,
        );
      } else {
        yield* threads.interruptThread({
          projectId,
          threadId,
          commandId,
          reason: "Research workflow " + String(row.action),
        });
      }
      db.prepare("DELETE FROM research_controls WHERE id=?").run(row.id!);
    }
    for (const row of db
      .prepare(
        "SELECT node,thread FROM research_sessions WHERE project=? AND launched=0 ORDER BY rowid",
      )
      .all(id)) {
      const snapshot = ledger.snapshot(id);
      const node = snapshot.nodes.find((n) => n.id === row.node);
      if (node?.status !== "running") continue;
      const branch = snapshot.branches.find((b) => b.id === node.branchId) ?? snapshot.branches[0];
      const owner = nodeBranch(snapshot, node.id);
      if (owner?.paused || owner?.status === "pruned") continue;
      const coding = node.agent === "experimenter" || node.agent === "coder";
      const role = coding ? "coder" : node.agent;
      if (!role || !(role === "coder" || Object.hasOwn(roleSchemas, role)))
        throw Error("Unknown workflow agent");
      const parentFamily =
        role === "critic" &&
        db
          .prepare(
            "SELECT family FROM research_routes JOIN research_sessions USING(thread) JOIN json_each(?) AS parent ON parent.value=node ORDER BY parent.key DESC LIMIT 1",
          )
          .get(canonicalJson(node.parentIds))?.family;
      const author =
        snapshot.findings.at(-1)?.authorModelFamily ??
        (parentFamily === "anthropic" || parentFamily === "google" ? parentFamily : "openai");
      const codingRole =
        node.key === "preflight"
          ? "debug"
          : branch && branch.rung !== "toy"
            ? "hardCoder"
            : "coder";
      const route = router.select(coding ? codingRole : (role as Role), author);
      const instructions = coding
        ? "Run the frozen experiment in the branch worktree. Submit the job with research_submit_job. The job must log its holdout score, matched baseline, training loss and split evidence through the Python SDK."
        : yield* Effect.tryPromise({
            try: () => rolePrompt(role as Role),
            catch: () => new ResearchOperationError({ operation: "load role prompt" }),
          });
      const stage = stages.requirement(node);
      const threadId = ThreadId.make(String(row.thread));
      db.prepare("INSERT OR REPLACE INTO research_routes VALUES(?,?,?)").run(
        threadId,
        route.family,
        route.model,
      );
      const prior =
        branch &&
        db
          .prepare("SELECT workspace FROM research_sessions WHERE thread=?")
          .get(branch.threadId ?? "");
      const existingWorkspace =
        prior?.workspace ??
        (branch?.threadId
          ? (yield* threads.getThreadRecords(branch.threadId, [])).thread.worktreePath
          : null);
      const project = yield* getProject(snapshot.project.projectId);
      const current = ledger.snapshot(id);
      const currentBranch = nodeBranch(current, node.id);
      if (
        !project ||
        project.archivedAt ||
        currentBranch?.paused ||
        currentBranch?.status === "pruned" ||
        current.nodes.find((n) => n.id === node.id)?.status !== "running"
      )
        continue;
      const result = yield* launcher.launch({
        projectId: snapshot.project.projectId,
        commandId: CommandId.make("research-" + threadId),
        threadId,
        title: node.title,
        modelSelection: nativeModelSelection(route),
        runtimeMode: runtimeForApproval[snapshot.project.approvalMode],
        interactionMode: "default",
        workspaceStrategy: existingWorkspace
          ? { type: "existing_worktree", worktreePath: String(existingWorkspace) }
          : branch
            ? {
                type: "worktree",
                baseRef:
                  snapshot.branches.find((b) => b.id === branch.parentBranchId)?.gitBranch ??
                  "HEAD",
                branch: "research/" + branch.id,
              }
            : { type: "root" },
        createdBy: "agent",
        creationSource: "mcp",
        initialMessage: {
          text: stage
            ? `${instructions}\n\n${stage.prompt({ snapshot, node })}`
            : `${instructions}\n\nResearch role: ${node.agent}. Goal: ${snapshot.project.goal}. Complete workflow step ${node.key}. Use research_snapshot to read the ledger. Submit experiments via research_submit_job and cite run IDs for every result.`,
          attachments: [],
          outputSchema: stage?.schema,
        },
      });
      yield* store.write(
        "record launch",
        id,
        () => {
          db.prepare(
            "UPDATE research_sessions SET launched=1, workspace=?, started_at=? WHERE node=?",
          ).run(
            result.projection.thread.worktreePath,
            DateTime.formatIso(result.projection.thread.createdAt),
            node.id,
          );
          if (branch)
            ledger.putBranch({
              ...ledger.snapshot(id).branches.find((b) => b.id === branch.id)!,
              threadId,
              gitBranch: result.projection.thread.branch ?? undefined,
            });
          const project = ledger.project(id)!;
          if (!project.threadId) ledger.putProject({ ...project, threadId });
          return !project.threadId;
        },
        { projectChanged: (changed) => changed },
      );
    }
  }, dispatchLock.withPermits(1));
  type ActivationSettings = {
    workflow: DefaultWorkflow;
    approvalMode: ApprovalMode;
    budget: ResearchProject["budget"];
  };
  const activateProject = Effect.fn("ResearchWorkflowService.activateProject")(function* (
    id: ResearchProjectId,
    rawGoal: string,
    options?: ActivationSettings,
  ) {
    const goal = rawGoal.trim();
    if (!goal) return yield* new ResearchOperationError({ operation: "research goal is empty" });
    const draft = ledger.project(id);
    const project = draft && (yield* getProject(draft.projectId));
    if (!draft || !project || project.archivedAt)
      return yield* new ResearchOperationError({ operation: "research project is unavailable" });
    const conflict = new ResearchOperationError({ operation: "research goal is already set" });
    if (draft.goal.trim()) {
      if (draft.goal.trim() !== goal) return yield* conflict;
      yield* launchPending(id).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
      return ledger.project(id)!;
    }
    const settings = options ?? {
      workflow: draft.workflow as DefaultWorkflow,
      approvalMode: draft.approvalMode,
      budget: draft.budget,
    };
    const workflowPath = path.join(project.workspaceRoot, "workflows", settings.workflow + ".yaml");
    const source = yield* Effect.gen(function* () {
      return (yield* fs.exists(workflowPath))
        ? yield* fs.readFileString(workflowPath)
        : workflowSource(settings.workflow);
    }).pipe(
      Effect.mapError(() => new ResearchOperationError({ operation: "read research workflow" })),
    );
    const parsed = yield* Effect.try({
      try: () => parseWorkflow(source),
      catch: () => new ResearchOperationError({ operation: "parse research workflow" }),
    });
    const currentProject = yield* getProject(draft.projectId);
    if (
      !currentProject ||
      currentProject.archivedAt ||
      currentProject.workspaceRoot !== project.workspaceRoot
    )
      return yield* new ResearchOperationError({
        operation: "research workspace changed during activation",
      });
    let changed = false;
    const outcome = yield* store.write(
      "activate project",
      () => (changed ? [id] : []),
      () => {
        const current = ledger.project(id)!;
        if (current.goal.trim()) return current.goal.trim() === goal ? "retry" : "conflict";
        const title = current.title;
        ledger.putProject({ ...current, ...settings, goal, updatedAt: timestamp() });
        db.prepare("INSERT INTO research_workflows VALUES(?,?)").run(id, source);
        ledger.putBranch({
          id: BranchId.make(NodeCrypto.randomUUID()),
          researchProjectId: id,
          label: "A",
          title,
          kind:
            settings.workflow === "prove"
              ? "lean"
              : settings.workflow === "hillclimb"
                ? "hillclimb"
                : "experiment",
          budgetGpuHours: settings.budget.gpuHours,
          spentGpuHours: 0,
          status: "running",
          rung: "toy",
        });
        advance(id, [], parsed);
        changed = true;
        return "activated";
      },
      { projectChanged: () => changed },
    );
    if (outcome === "conflict") return yield* conflict;
    yield* launchPending(id).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    return ledger.project(id)!;
  });
  const attachProject = Effect.fn("ResearchWorkflowService.attachProject")(function* (
    id: ProjectId,
  ) {
    const project = yield* getProject(id);
    if (!project || project.archivedAt)
      return yield* new ResearchOperationError({ operation: "research project is unavailable" });
    yield* store.reconcileProjects([project]);
    return ledger.projectByT3Id(id)!;
  });
  const startProject = Effect.fn("ResearchWorkflowService.startProject")(function* (
    input: ActivationSettings & {
      goal: string;
      title?: string | undefined;
    },
  ) {
    if (!input.goal.trim() || Object.values(input.budget).some((n) => !Number.isFinite(n) || n < 0))
      return yield* new ResearchOperationError({ operation: "invalid project goal or budget" });
    if (!["research", "survey", "prove", "hillclimb", "reproduce"].includes(input.workflow))
      return yield* new ResearchOperationError({ operation: "invalid project workflow" });
    yield* Effect.try({
      try: () => parseWorkflow(workflowSource(input.workflow)),
      catch: () => new ResearchOperationError({ operation: "invalid project workflow" }),
    });
    const title = input.title?.trim() || input.goal.trim().slice(0, 80);
    const folder = yield* folders.createNamedProject({ name: title });
    const project = yield* attachProject(folder.projectId);
    return yield* activateProject(project.id, input.goal, {
      workflow: input.workflow,
      approvalMode: input.approvalMode,
      budget: input.budget,
    });
  });
  const answer = Effect.fn("ResearchWorkflowService.answer")(function* (
    gateId: GateId,
    response: NonNullable<Gate["answer"]> | "skip",
  ) {
    const gate = yield* store.write(
      "answer gate",
      () => find("gates", gateId),
      () => {
        const id = find("gates", gateId);
        const gate = ledger.answerGate(id, gateId, response, timestamp());
        compute.resolveGate(gateId, response !== "skip" && response.optionIds.includes("proceed"));
        if (gate.nodeId)
          advance(id, [
            {
              type: "gate-answered",
              nodeId: gate.nodeId,
              gateId,
              proceed:
                response !== "skip" &&
                (gate.kind === "pick-ideas" && gate.selectionLimit !== undefined
                  ? response.optionIds.length > 0
                  : !response.optionIds.includes("stop")),
            },
          ]);
        return gate;
      },
    );
    yield* launchPending(gate.researchProjectId);
    return gate;
  });
  const finding = Effect.fn("ResearchWorkflowService.reviewFinding")(function* (
    findingId: FindingId,
    status: "approved" | "sent-back" | "rejected",
    note?: string,
  ) {
    return yield* store.write(
      "review finding",
      () => find("findings", findingId),
      () => {
        const id = find("findings", findingId),
          s = ledger.snapshot(id),
          f = s.findings.find((f) => f.id === findingId)!;
        if (
          status === "approved" &&
          (f.status !== "critic-passed" ||
            !f.evidenceRunIds.length ||
            f.evidenceRunIds.some(
              (id) =>
                !s.runs.some(
                  (r) =>
                    r.id === id &&
                    r.status === "finished" &&
                    ["trusted", "preliminary"].includes(r.integrity),
                ),
            ))
        )
          throw Error("Finding lacks checked evidence");
        const updated = { ...f, status };
        ledger.putFinding(updated);
        if (note) ledger.recordCorrection(id, f.id, note, timestamp());
        return updated;
      },
    );
  });
  const branch = Effect.fn("ResearchWorkflowService.branch")(function* (
    branchId: BranchId,
    action: "prune" | "fork",
    text?: string,
  ) {
    const updated = yield* store.write(
      "update branch",
      () => find("branches", branchId),
      () => {
        const id = find("branches", branchId),
          s = ledger.snapshot(id),
          b = s.branches.find((b) => b.id === branchId)!;
        if (action === "fork") {
          const next: ResearchBranch = {
            ...b,
            id: BranchId.make(NodeCrypto.randomUUID()),
            parentBranchId: b.id,
            threadId: undefined,
            gitBranch: undefined,
            status: "running",
            spentGpuHours: 0,
            paused: undefined,
            label: String(s.branches.length + 1),
            title: text ?? b.title,
          };
          ledger.putBranch(next);
          if (next.spec) ledger.putSpec(id, next.id, next.spec, next.spec.frozenAt!);
          const source = s.nodes.findLast((n) => n.branchId === b.id);
          if (source) {
            const node = {
              ...source,
              id: WorkflowNodeId.make(NodeCrypto.randomUUID()),
              parentIds: [source.id],
              branchId: next.id,
              status: "running" as const,
            };
            ledger.putNode(node);
            db.prepare("INSERT INTO research_sessions(node,project,thread) VALUES(?,?,?)").run(
              node.id,
              id,
              NodeCrypto.randomUUID(),
            );
          }
          advance(id, []);
          return next;
        }
        advance(id, [{ type: "branch-pruned", branchId }]);
        if (text) ledger.recordCorrection(id, b.id, text, timestamp());
        return ledger.snapshot(id).branches.find((b) => b.id === branchId)!;
      },
    );
    yield* launchPending(updated.researchProjectId);
    return updated;
  });
  const postMessage = Effect.fn("ResearchWorkflowService.postMessage")(function* (
    id: ResearchProjectId,
    body: string,
    branchId?: BranchId,
  ) {
    const researchProject = ledger.project(id);
    const project = researchProject && (yield* getProject(researchProject.projectId));
    if (!project || project.archivedAt)
      return yield* new ResearchOperationError({ operation: "research project is unavailable" });
    const s = ledger.snapshot(id),
      threadId = branchId
        ? s.branches.find((b) => b.id === branchId)?.threadId
        : (() => {
            const active = s.nodes.findLast((n) => n.status === "running");
            const session =
              active &&
              db
                .prepare("SELECT thread FROM research_sessions WHERE node=? AND launched=1")
                .get(active.id);
            return session ? ThreadId.make(String(session.thread)) : s.project.threadId;
          })();
    if (!threadId)
      return yield* new ResearchOperationError({ operation: "locate research thread" });
    const key = NodeCrypto.randomUUID();
    yield* Effect.gen(function* () {
      yield* store.write("record message", id, () =>
        db
          .prepare("INSERT INTO research_messages VALUES(?,?,?,?,?)")
          .run(key, id, branchId ?? null, body, timestamp()),
      );
      yield* threads
        .sendToThread({
          threadId,
          projectId: project.projectId,
          commandId: CommandId.make(key),
          messageId: MessageId.make(key),
          text: body,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(
          Effect.tapError((error) => {
            // A dispatch or projection failure can follow a committed message.
            switch (error._tag) {
              case "OrchestratorDispatchError":
              case "ThreadManagementThreadNotFoundError":
              case "ThreadManagementProjectionLoadError":
              case "ThreadManagementDurableRunProjectionError":
                return Effect.void;
              default:
                return store.write("remove rejected message", id, () =>
                  db.prepare("DELETE FROM research_messages WHERE id=?").run(key),
                );
            }
          }),
        );
    }).pipe(Effect.uninterruptible);
  });
  const resolvePendingEdit = Effect.fn("ResearchWorkflowService.resolvePendingEdit")(function* (
    id: ResearchProjectId,
    branchId: BranchId,
    action: "keep" | "undo",
  ) {
    const row = db
      .prepare("SELECT * FROM research_edits WHERE project=? AND branch=?")
      .get(id, branchId);
    if (!row) return yield* new ResearchOperationError({ operation: "no pending workspace edit" });
    if (action === "undo") {
      const threadId = ThreadId.make(String(row.thread));
      const ctx = yield* threads.getThreadProjection(threadId);
      const parent = ctx.checkpoints.find((c) => c.id === row.parent && c.status === "ready");
      if (!parent || ctx.checkpoints.at(-1)?.id !== row.checkpoint)
        return yield* new ResearchOperationError({ operation: "workspace checkpoint changed" });
      yield* threads.dispatch({
        type: "checkpoint.rollback",
        threadId,
        scopeId: parent.scopeId,
        checkpointId: parent.id,
        commandId: CommandId.make("research-undo-" + row.checkpoint),
        restoreFiles: true,
      });
    }
    yield* store.write("resolve edit", id, () =>
      db
        .prepare("DELETE FROM research_edits WHERE branch=? AND checkpoint=?")
        .run(branchId, String(row.checkpoint)),
    );
  });
  const completionLock = yield* Semaphore.make(1);
  const finishTurn = Effect.fn("ResearchWorkflowService.finishTurn")(function* (
    threadId: ThreadId,
    failed: boolean,
    sequence?: number,
    runId?: RunId,
    deferredOnly = false,
  ) {
    const row = db
      .prepare("SELECT project,node FROM research_sessions WHERE thread=?")
      .get(threadId);
    if (!row) return;
    const id = ResearchProjectId.make(String(row.project));
    const nodeId = WorkflowNodeId.make(String(row.node));
    const snapshot = ledger.snapshot(id);
    const node = snapshot.nodes.find((candidate) => candidate.id === nodeId);
    const requirement = node && stages.requirement(node);
    const records = runId
      ? yield* threads.getThreadRecords(threadId, requirement ? ["messages", "runs"] : ["messages"])
      : undefined;
    const summary = records?.messages.findLast(
      (m) => m.runId === runId && m.role === "assistant" && !m.streaming,
    )?.text;
    const output = records?.runs.find((run) => run.id === runId)?.output;
    const awaitingEvaluation =
      node &&
      stages.hasIdeaEvidence(node) &&
      db
        .prepare("SELECT 1 FROM research_controls WHERE node=? AND action='evaluate-ideas'")
        .get(nodeId);
    const isDeferred = (state: typeof snapshot) =>
      nodeBranch(state, nodeId)?.paused ||
      state.runs.some((r) => r.nodeId === nodeId && !r.endedAt);
    const prepared =
      !failed &&
      node?.status === "running" &&
      requirement &&
      !awaitingEvaluation &&
      !isDeferred(snapshot)
        ? yield* Effect.tryPromise({
            try: (signal) =>
              Promise.resolve(
                requirement.prepare(
                  {
                    snapshot,
                    node,
                  },
                  output?.value,
                  signal,
                ),
              ),
            catch: (cause) =>
              isResearchOperationError(cause)
                ? cause
                : new ResearchOperationError({
                    operation: "The stage did not produce a valid ledger deliverable.",
                  }),
          }).pipe(Effect.result)
        : undefined;
    let changed = false;
    yield* store.write(
      "advance workflow",
      () => (changed ? [id] : []),
      () => {
        if (
          deferredOnly &&
          !db.prepare("SELECT 1 FROM research_finished_turns WHERE node=?").get(nodeId)
        )
          return;
        const snapshot = ledger.snapshot(id);
        const node = snapshot.nodes.find((n) => n.id === nodeId);
        const owner = nodeBranch(snapshot, nodeId);
        if (node?.status === "running" && owner?.status !== "pruned" && !awaitingEvaluation) {
          changed = true;
          if (isDeferred(snapshot)) {
            db.prepare(
              "INSERT OR REPLACE INTO research_finished_turns(node,failed,run) VALUES(?,?,?)",
            ).run(nodeId, Number(failed), runId ?? null);
          } else {
            db.prepare("DELETE FROM research_finished_turns WHERE node=?").run(nodeId);
            if (db.prepare("DELETE FROM research_blocked_turns WHERE node=?").run(nodeId).changes) {
              db.prepare("INSERT INTO research_controls VALUES(?,?,'continue-loop')").run(
                NodeCrypto.randomUUID(),
                nodeId,
              );
            } else if (prepared?._tag === "Success") {
              stages.commit({ snapshot, node }, prepared.success);
              if (prepared.success.followup) {
                db.prepare("INSERT INTO research_controls VALUES(?,?,'evaluate-ideas')").run(
                  NodeCrypto.randomUUID(),
                  nodeId,
                );
              } else {
                ledger.putNode({ ...node, summary: summary?.slice(0, 4096) });
                advance(id, [{ type: "node-finished", nodeId }]);
              }
            } else {
              const missing = !failed && requirement !== undefined;
              if (missing || summary)
                ledger.putNode({
                  ...node,
                  summary:
                    prepared?._tag === "Failure"
                      ? prepared.failure.operation
                      : summary?.slice(0, 4096),
                });
              advance(id, [{ type: "node-finished", nodeId, failed: failed || missing }]);
            }
          }
        }
        if (sequence !== undefined) db.prepare("UPDATE research_cursor SET seq=?").run(sequence);
      },
    );
    yield* launchPending(id);
  }, completionLock.withPermits(1));
  const resumeFinishedTurns = Effect.fn("ResearchWorkflowService.resumeFinishedTurns")(function* (
    project?: ResearchProjectId,
  ) {
    for (const row of db
      .prepare(`SELECT s.thread,t.failed,t.run
      FROM research_finished_turns t JOIN research_sessions s USING(node)
      JOIN workflow_nodes n ON n.project=s.project AND n.id=s.node
      LEFT JOIN branches b ON b.project=s.project AND b.id=coalesce(n.branch,
        CASE WHEN json_extract(n.payload,'$.agent')='experimenter' THEN
          (SELECT root.id FROM branches root WHERE root.project=s.project ORDER BY root.rowid LIMIT 1)
        END)
      WHERE (? IS NULL OR s.project=?)
        AND coalesce(json_extract(b.payload,'$.paused'),0)=0
        AND NOT EXISTS(SELECT 1 FROM runs r WHERE r.node=s.node AND json_extract(r.payload,'$.endedAt') IS NULL)`)
      .all(project ?? null, project ?? null)) {
      yield* finishTurn(
        ThreadId.make(String(row.thread)),
        Boolean(row.failed),
        undefined,
        row.run ? RunId.make(String(row.run)) : undefined,
        true,
      );
    }
  });
  const setLoopPaused = Effect.fn("ResearchWorkflowService.setLoopPaused")(function* (
    branchId: BranchId,
    paused: boolean,
    callerProjectId?: ProjectId,
  ) {
    const row = db.prepare("SELECT project FROM branches WHERE id=?").get(branchId);
    const id = row && ResearchProjectId.make(String(row.project));
    const project = id && ledger.project(id);
    if (!id || !project || (callerProjectId && project.projectId !== callerProjectId))
      return yield* new ResearchOperationError({ operation: "research loop is unavailable" });
    const currentProject = yield* getProject(project.projectId);
    if (!currentProject || currentProject.archivedAt)
      return yield* new ResearchOperationError({ operation: "research project is unavailable" });
    let changed = false;
    const updated = yield* store.write(
      "set loop paused",
      () => (changed ? [id] : []),
      () => {
        const branch = ledger.snapshot(id).branches.find((b) => b.id === branchId);
        if (branch?.kind !== "hillclimb" || branch.status !== "running")
          throw new Error("Research loop is not running");
        if (Boolean(branch.paused) === paused) return branch;
        const next = { ...branch, paused };
        ledger.putBranch(next);
        if (!paused) advance(id, []);
        changed = true;
        return next;
      },
    );
    if (!paused) {
      yield* resumeFinishedTurns(id).pipe(
        Effect.andThen(launchPending(id)),
        Effect.tapError(Effect.logWarning),
        Effect.ignore,
      );
    }
    return updated;
  });
  const retryPending = Effect.fn("ResearchWorkflowService.retryPending")(function* () {
    const rows = db
      .prepare(`SELECT project FROM research_sessions s WHERE launched=0 AND EXISTS(SELECT 1 FROM workflow_nodes n WHERE n.id=s.node AND json_extract(n.payload,'$.status')='running')
      UNION SELECT project FROM research_controls JOIN research_sessions USING(node)`)
      .all();
    for (const row of rows)
      yield* launchPending(ResearchProjectId.make(String(row.project))).pipe(
        Effect.tapError(Effect.logWarning),
        Effect.ignore,
      );
  });
  const follow = Effect.gen(function* () {
    if (!db.prepare("SELECT 1 FROM research_sessions LIMIT 1").get()) {
      const latest = yield* events.latestApplicationSequence;
      db.prepare("UPDATE research_cursor SET seq=max(seq,?)").run(latest);
    }
    yield* retryPending();
    yield* store.changes.pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          for (const row of db
            .prepare(`SELECT DISTINCT r.project,r.branch FROM research_rungs r JOIN branches b
              ON b.project=r.project AND b.id=r.branch WHERE r.applied=0
              AND coalesce(json_extract(b.payload,'$.paused'),0)=0`)
            .all()) {
            const id = ResearchProjectId.make(String(row.project)),
              branchId = BranchId.make(String(row.branch));
            yield* store.write("evaluate rung", id, () => {
              const results = db
                .prepare(
                  "SELECT rung,lower FROM research_rungs WHERE project=? AND branch=? ORDER BY rowid",
                )
                .all(id, branchId)
                .map((r) => ({
                  rung: r.rung as ResearchBranch["rung"],
                  lowerGain95: Number(r.lower),
                  integrity: "trusted" as const,
                }));
              advance(id, [{ type: "evaluate-rung", branchId, results }]);
              db.prepare("UPDATE research_rungs SET applied=1 WHERE project=? AND branch=?").run(
                id,
                branchId,
              );
            });
          }
          yield* resumeFinishedTurns();
        }),
      ),
      Effect.forkScoped,
    );
    const cursor = Number(db.prepare("SELECT seq FROM research_cursor").get()!.seq);
    yield* events
      .streamProjectedApplicationEvents({
        afterSequence: cursor,
        project: (e) => e,
        filter: (e) =>
          "event" in e &&
          (e.event.type === "run.updated" || e.event.type === "checkpoint.captured"),
      })
      .pipe(
        Stream.runForEach((stored) =>
          Effect.gen(function* () {
            if (!("event" in stored)) return;
            if (stored.event.type === "checkpoint.captured") {
              const c = stored.event.payload;
              if (c.parentCheckpointId && c.status === "ready" && c.files.length) {
                const row = db
                  .prepare(
                    "SELECT n.branch,n.project FROM workflow_nodes n JOIN research_sessions s ON n.id=s.node WHERE s.thread=? AND n.branch IS NOT NULL",
                  )
                  .get(c.threadId);
                if (row)
                  yield* store.write(
                    "record workspace edit",
                    ResearchProjectId.make(String(row.project)),
                    () => {
                      const summary = {
                        checkpointId: c.id,
                        filesChanged: c.filesTotal?.count ?? c.files.length,
                        additions:
                          c.filesTotal?.additions ?? c.files.reduce((n, f) => n + f.additions, 0),
                        deletions:
                          c.filesTotal?.deletions ?? c.files.reduce((n, f) => n + f.deletions, 0),
                        summary: c.files.map((f) => f.path).join(", "),
                      };
                      db.prepare("INSERT OR REPLACE INTO research_edits VALUES(?,?,?,?,?,?)").run(
                        row.branch!,
                        row.project!,
                        c.threadId,
                        c.id,
                        c.parentCheckpointId!,
                        JSON.stringify(summary),
                      );
                      db.prepare("UPDATE research_cursor SET seq=?").run(stored.sequence);
                    },
                  );
              }
              db.prepare("UPDATE research_cursor SET seq=?").run(stored.sequence);
              return;
            }
            if (stored.event.type !== "run.updated") return;
            const run = stored.event.payload;
            if (
              !["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(
                run.status,
              )
            )
              return;
            const resumed = db
              .prepare("SELECT run FROM research_resumed_runs WHERE thread=?")
              .get(run.threadId);
            if (resumed ? run.id === resumed.run : run.ordinal === 1)
              yield* finishTurn(run.threadId, run.status !== "completed", stored.sequence, run.id);
            db.prepare("UPDATE research_cursor SET seq=?").run(stored.sequence);
          }),
        ),
      );
  }).pipe(Effect.scoped);
  const reconcileProjects = Effect.fn("ResearchWorkflowService.reconcileProjects")(function* () {
    const afterSequence = yield* events.latestApplicationSequence;
    const rows = yield* projects.list({ includeDeleted: true });
    const known = new Set(rows.map((row) => row.projectId));
    yield* store.reconcileProjects([
      ...rows,
      ...ledger
        .projects()
        .filter((project) => !known.has(project.projectId))
        .map(({ projectId }) => ({ projectId, deletedAt: "missing" as const })),
    ]);
    yield* events
      .streamProjectedApplicationEvents({
        afterSequence,
        filter: (event) => !("event" in event),
        project: (event) => event,
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if ("event" in event) return;
            const row = yield* getProject(event.aggregateId);
            yield* store.reconcileProjects([
              row ?? { projectId: event.aggregateId, deletedAt: "missing" },
            ]);
          }),
        ),
      );
  });
  const activateCallerProject = Effect.fn("ResearchWorkflowService.activateCallerProject")(
    function* (projectId: ProjectId, goal: string) {
      const project = yield* attachProject(projectId);
      return yield* activateProject(project.id, goal);
    },
  );
  return {
    startProject,
    activateProject,
    activateCallerProject,
    setLoopPaused,
    answer,
    finding,
    branch,
    postMessage,
    resolvePendingEdit,
    finishTurn,
    follow,
    retryPending,
    reconcileProjects,
  };
});
export class ResearchWorkflowService extends Context.Service<
  ResearchWorkflowService,
  Effect.Success<typeof make>
>()("t3/research/ResearchWorkflowService") {}
export const layer = Layer.effect(ResearchWorkflowService, make);
