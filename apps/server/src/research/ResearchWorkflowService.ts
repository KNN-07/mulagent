import { assignWorkers, directorBrief, directorQueue, makeDirector } from "./swarmDirector.ts";
import { bundledWorkflows, validatedWorkflow, makeWorkflowGenerator } from "./workflowAuthoring.ts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { compareResearchRuns } from "@t3tools/client-runtime/state/research-compare";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as Compute from "./ResearchComputeService.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Workflow session identifiers are allocated inside synchronous ledger transactions.
import * as NodeCrypto from "node:crypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import { CommandId, MessageId, ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  BranchId,
  DEFAULT_HILLCLIMB_TRIAL_LIMIT,
  FindingId,
  GateId,
  NodeKind,
  parseResearchArxivId,
  ResearchProjectId,
  WorkflowNodeId,
  type ApprovalMode,
  type Gate,
  type ResearchBranch,
  type ResearchCompareRunsInput,
  type ResearchRunComparison,
  type ResearchRevisePlanInput,
  type ResearchProject,
  type Run,
  type WorkflowNode,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { createArxiv, type Paper } from "@t3tools/research-agents/literature";
import { validatePlannedExperiment } from "@t3tools/research-agents/roleValidation";
import { rolePrompt } from "@t3tools/research-agents/prompt";
import { ServerConfig } from "../config.ts";
import { ModelRouter, routerFromJson, type ModelRoute } from "@t3tools/research-agents/modelRouter";
import type { Role } from "@t3tools/research-agents/roles";
import { makeResearchRouting } from "./researchRouting.ts";
import {
  advanceWorkflow,
  canonicalJson,
  evaluateLadder,
  parseWorkflow,
  parseKillRule,
  releasedBranchHours,
  workflowBranchId,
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
import {
  decodeProofAttempts,
  makeStageDeliverables,
  readFrozenSpecs,
  ResearchLiteratureSearch,
  unsupportedPlan,
} from "./stageDeliverables.ts";
import * as Report from "./ResearchReportService.ts";
import { makeBundleActions } from "./researchBundle.ts";

function stepPrompt(text: string) {
  const limit = 100_000;
  if (text.length <= limit) return text;
  const marker = "\n\n[Research context truncated to fit the turn limit.]\n\n";
  const head = limit - marker.length - 20_000;
  const tail = text.length - 20_000;
  return (
    text.slice(0, splitsSurrogatePair(text, head) ? head - 1 : head) +
    marker +
    text.slice(splitsSurrogatePair(text, tail) ? tail + 1 : tail)
  );
}

function rejectedStep(error: unknown, depth = 0): boolean {
  if (depth >= 16) return false;
  if (Schema.isSchemaError(error)) return true;
  if (!error || typeof error !== "object" || !("_tag" in error)) return false;
  switch (error._tag) {
    case "OrchestratorCommandRejectedError":
    case "OrchestratorCommandPreviouslyRejectedError":
      return true;
    case "ThreadLaunchError":
    case "OrchestratorDispatchError":
      return "cause" in error && rejectedStep(error.cause, depth + 1);
    default:
      return false;
  }
}

const hasHillclimb = (flow: ReturnType<typeof parseWorkflow>) =>
  Object.values(flow.nodes).some((node) => node.controller === "hillclimb");
const allocatesExperimentBranches = (flow: ReturnType<typeof parseWorkflow>) =>
  !hasHillclimb(flow) &&
  Object.values(flow.nodes).some((node) => node.agent === "planner") &&
  Object.values(flow.nodes).some((node) => node.agent === "experimenter" && node.mode === "fanout");

export const runtimeForApproval = {
  autonomous: "full-access",
  "ask-risky": "auto-accept-edits",
  "ask-always": "approval-required",
} as const satisfies Record<ApprovalMode, string>;
const isNodeKind = Schema.is(NodeKind);
const isResearchOperationError = Schema.is(ResearchOperationError);

export const ResearchPaperLookup = Context.Reference<ReturnType<typeof createArxiv>["lookup"]>(
  "t3/research/ResearchPaperLookup",
  { defaultValue: () => createArxiv({ timeoutMs: 10_000, retries: 0 }).lookup },
);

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
  const routing = yield* makeResearchRouting(router);
  const generateWorkflow = yield* makeWorkflowGenerator;
  const lookupPaper = yield* ResearchPaperLookup;
  const cache = new Map<string, ReturnType<typeof parseWorkflow>>();
  const compute = yield* Compute.ResearchComputeService;
  const reports = yield* Report.ResearchReportService;
  const ledger = store.ledger,
    db = store.db;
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
  const storedSource = (project: ResearchProject) => {
    const row = db.prepare("SELECT source FROM research_workflows WHERE project=?").get(project.id);
    if (row) return String(row.source);
    const bundled = bundledWorkflows.find((name) => name === project.workflow);
    if (!bundled) throw Error("Missing source for workflow " + project.workflow);
    return workflowSource(bundled);
  };
  const readFlow = (
    snapshot: ReturnType<typeof ledger.snapshot>,
    parsed?: ReturnType<typeof parseWorkflow>,
  ) => {
    const id = snapshot.project.id;
    const flow = parsed ?? cache.get(id) ?? parseWorkflow(storedSource(snapshot.project));
    if (!parsed) cache.set(id, flow);
    return flow;
  };
  const stages = makeStageDeliverables(
    store,
    compute,
    yield* ResearchLiteratureSearch,
    timestamp,
    (s) => {
      const nodes = Object.values(readFlow(s).nodes);
      return (
        nodes.some((n) => n.agent === "prover") && !nodes.some((n) => n.agent === "experimenter")
      );
    },
  );
  const closeRevisions = (
    snapshot: ReturnType<typeof ledger.snapshot>,
    branchId: BranchId,
    runs: readonly Run[] = [],
  ) => {
    const id = snapshot.project.id;
    const revisions = db
      .prepare(
        "DELETE FROM research_finding_revisions WHERE project=? AND branch=? RETURNING finding",
      )
      .all(id, branchId);
    const evidence = runs.filter(
      (run) => run.status === "finished" && ["trusted", "preliminary"].includes(run.integrity),
    );
    for (const revision of revisions) {
      const finding = snapshot.findings.find(({ id }) => id === revision.finding);
      if (finding?.status !== "sent-back") continue;
      if (!evidence.length && finding.critic.length) {
        ledger.putFinding({
          ...finding,
          status: finding.critic.some((attack) => attack.landed)
            ? "critic-broken"
            : "critic-passed",
        });
        continue;
      }
      ledger.putFinding({
        ...finding,
        status: "draft",
        critic: [],
        criticModel: undefined,
        evidenceRunIds: [...new Set([...finding.evidenceRunIds, ...evidence.map(({ id }) => id)])],
      });
    }
  };
  const advance = (
    id: ResearchProjectId,
    inputs: readonly WorkflowEvent[],
    parsed?: ReturnType<typeof parseWorkflow>,
  ) => {
    const snapshot = ledger.snapshot(id);
    const flow = readFlow(snapshot, parsed);
    const result = advanceWorkflow(flow, snapshot, inputs);
    const skipped: WorkflowEvent[] = [];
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
        case "start-node": {
          const node = action.node;
          if (
            (node.key === "formalize" && !stages.plannedTheorems(node.parentIds[0]!).length) ||
            (node.key === "prove" &&
              node.agent === "prover" &&
              !stages.approvedLeanClaims({ snapshot, node }).length)
          ) {
            stages.commit(
              { snapshot, node },
              { kind: "lean-outcome", output: { status: "skipped" } },
            );
            skipped.push({ type: "node-skipped", nodeId: node.id });
            break;
          }
          db.prepare(
            "INSERT OR IGNORE INTO research_sessions(node,project,thread) VALUES(?,?,?)",
          ).run(node.id, id, NodeCrypto.randomUUID());
          break;
        }
        case "open-gate": {
          const shortlist =
            action.kind === "pick-ideas" ? stages.shortlist(action.nodeId) : undefined;
          ledger.openGate({
            id: action.gateId,
            researchProjectId: id,
            nodeId: action.nodeId,
            kind: action.kind,
            title: snapshot.project.title,
            body:
              action.kind === "lean-statement"
                ? stages
                    .readFormalization(action.nodeId)
                    .map((claim) => `${claim.name}\n${claim.statement}\n${claim.backTranslation}`)
                    .join("\n\n")
                : shortlist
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
            closeRevisions(snapshot, action.branchId);
            compute.cancelBranch(id, action.branchId);
            ledger.recordCorrection(
              id,
              "Branch postmortem: " + b.id,
              canonicalJson({
                reason: action.reason,
                rung: b.rung,
                spentGpuHours: b.spentGpuHours,
                budgetGpuHours: b.budgetGpuHours,
                killRule: b.killRule ?? b.spec?.stopRule ?? null,
                runs: snapshot.runs
                  .filter((run) => run.branchId === b.id)
                  .map(({ id, verdict, integrity }) => ({ id, verdict, integrity })),
              }),
              timestamp(),
            );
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
    if (skipped.length) advance(id, skipped, flow);
  };
  const allocateBranches = (id: ResearchProjectId, plan: WorkflowNodeId) => {
    const snapshot = store.snapshot(id);
    const specs = readFrozenSpecs(snapshot, plan);
    const flow = readFlow(snapshot);
    if (!specs.length || !allocatesExperimentBranches(flow)) return false;
    const budget = Math.max(
      0,
      snapshot.project.budget.gpuHours -
        snapshot.branches.reduce((total, branch) => total + branch.budgetGpuHours, 0),
    );
    let remaining = budget;
    specs.forEach(({ spec, ideaId }, index) => {
      const branchId = BranchId.make(NodeCrypto.randomUUID());
      const slice = index === specs.length - 1 ? remaining : budget / specs.length;
      remaining -= slice;
      ledger.putBranch({
        id: branchId,
        researchProjectId: id,
        label: String(snapshot.branches.length + index + 1),
        title: ideaId,
        kind:
          spec.trialLimit || flow.nodes.experiment?.controller === "hillclimb"
            ? "hillclimb"
            : "experiment",
        status: "running",
        rung: "toy",
        budgetGpuHours: slice,
        spentGpuHours: 0,
      });
      const branch = ledger.snapshot(id).branches.find((b) => b.id === branchId)!;
      ledger.putBranch({ ...branch, spec: ledger.putSpec(id, branchId, spec, spec.frozenAt!) });
    });
    return true;
  };
  const nodeBranch = (snapshot: ReturnType<typeof ledger.snapshot>, nodeId: string) => {
    const node = snapshot.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const id = workflowBranchId(snapshot, node);
    return snapshot.branches.find((b) => b.id === id);
  };
  const getProject = (id: ProjectId) =>
    projects.get(id).pipe(
      Effect.mapError(
        (cause) => new ResearchOperationError({ operation: "read T3 project", cause }),
      ),
      Effect.map(Option.getOrUndefined),
    );
  const vcs = yield* VcsProcess.VcsProcess;
  const checkpointDiff = Effect.fn("ResearchWorkflowService.checkpointDiff")(function* (
    id: ResearchProjectId,
    base?: string,
    target?: string,
  ): Effect.fn.Return<
    Pick<ResearchRunComparison, "diff" | "diffTruncated" | "diffUnavailableReason">
  > {
    const unavailable = (
      diffUnavailableReason: NonNullable<ResearchRunComparison["diffUnavailableReason"]>,
    ) => ({ diffTruncated: false, diffUnavailableReason });
    if (!base || !target) return unavailable("missing-commit");
    const sha = /^[0-9a-f]{7,64}$/;
    if (!sha.test(base) || !sha.test(target)) return unavailable("invalid-commit");
    if (base === target) return unavailable("identical-commits");
    const project = ledger.project(id);
    const row =
      project && (yield* getProject(project.projectId).pipe(Effect.orElseSucceed(() => undefined)));
    if (!row) return unavailable("git-unavailable");
    const result = yield* vcs
      .run({
        operation: "research.compareRuns",
        command: "git",
        cwd: row.workspaceRoot,
        args: [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--unified=3",
          base + "^{commit}",
          target + "^{commit}",
          "--",
        ],
        timeoutMs: 10_000,
        maxOutputBytes: 256 * 1024,
        outputMode: "truncate",
      })
      .pipe(Effect.option);
    return Option.isSome(result)
      ? { diff: result.value.stdout, diffTruncated: result.value.stdoutTruncated }
      : unavailable("git-unavailable");
  });
  const compareRuns = Effect.fn("ResearchWorkflowService.compareRuns")(function* ({
    researchProjectId,
    baseRunId,
    targetRunId,
  }: ResearchCompareRunsInput) {
    const base = yield* compute.getRunDetail(researchProjectId, baseRunId);
    const target = yield* compute.getRunDetail(researchProjectId, targetRunId);
    return {
      ...compareResearchRuns(base, target),
      ...(yield* checkpointDiff(researchProjectId, base.run.sourceCommit, target.run.sourceCommit)),
    };
  });
  const dispatchLock = yield* Semaphore.make(1);
  const planAssignments = yield* makeDirector;
  const serviceScope = yield* Effect.scope;
  const directing = new Set<ResearchProjectId>();
  const unassigned = (id: ResearchProjectId) =>
    new Set(
      db
        .prepare("SELECT node FROM research_sessions WHERE project=? AND launched=0")
        .all(id)
        .map((row) => String(row.node)),
    );
  const direct = Effect.fn("ResearchWorkflowService.direct")(function* (id: ResearchProjectId) {
    const snapshot = ledger.snapshot(id);
    const queue = directorQueue(snapshot, unassigned(id));
    if (!queue.slots || !queue.ready.length || !compute.canDirect(id)) return;
    const project = yield* getProject(snapshot.project.projectId);
    if (!project || project.archivedAt) return;
    const source = yield* planAssignments(directorBrief(snapshot, queue));
    const changed = yield* store.write("assign research workers", id, () => {
      const current = ledger.snapshot(id);
      if (!current.project.directorWorkers || !compute.canDirect(id)) return false;
      const ready = directorQueue(current, unassigned(id));
      const proposals = assignWorkers(current, ready, source);
      for (const { nodeId, direction } of proposals) {
        const node = current.nodes.find((n) => n.id === nodeId)!;
        ledger.putNode({ ...node, direction });
      }
      return proposals.length > 0;
    });
    return changed;
  });
  const scheduleDirector = Effect.fn("ResearchWorkflowService.scheduleDirector")(function* (
    id: ResearchProjectId,
  ) {
    if (directing.has(id)) return;
    directing.add(id);
    yield* direct(id).pipe(
      Effect.ensuring(Effect.sync(() => directing.delete(id))),
      Effect.flatMap((changed): Effect.Effect<void, unknown> =>
        changed ? launchPending(id) : Effect.void,
      ),
      Effect.tapError(Effect.logWarning),
      Effect.ignore,
      Effect.forkIn(serviceScope),
    );
  });
  const failRejectedStep = (id: ResearchProjectId, nodeId: WorkflowNodeId, threadId: ThreadId) =>
    store.write("fail rejected research step", id, () => {
      if (
        !db
          .prepare("SELECT 1 FROM research_sessions WHERE node=? AND thread=?")
          .get(nodeId, threadId)
      )
        return;
      db.prepare("DELETE FROM research_controls WHERE node=?").run(nodeId);
      const node = ledger.snapshot(id).nodes.find((n) => n.id === nodeId);
      if (node?.status !== "running") return;
      ledger.putNode({
        ...node,
        summary:
          "The orchestrator rejected this research turn. Check the workspace and shorten the step input before retrying.",
      });
      advance(id, [{ type: "node-finished", nodeId, failed: true }]);
    });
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
        row.action === "evaluate-ideas" ||
        row.action === "repair-plan"
      ) {
        const branch = nodeBranch(snapshot, String(row.node));
        const node = snapshot.nodes.find((n) => n.id === row.node);
        if (branch?.paused) continue;
        if (
          branch?.status === "pruned" ||
          ((row.action === "evaluate-ideas" || row.action === "repair-plan") &&
            node?.status !== "running")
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
          row.action === "repair-plan" ? node?.summary : "",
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
        const sent = yield* threads
          .sendToThread({
            projectId,
            threadId,
            commandId,
            messageId: MessageId.make(String(row.id)),
            text: stepPrompt(text),
            attachments: [],
            mode: outputSchema ? "queue" : "auto",
            ...(outputSchema ? { outputSchema } : {}),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            Effect.catchIf(rejectedStep, () =>
              failRejectedStep(id, WorkflowNodeId.make(String(row.node)), threadId),
            ),
          );
        if (!sent) continue;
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
        "SELECT node,thread,workspace FROM research_sessions WHERE project=? AND launched=0 ORDER BY rowid",
      )
      .all(id)) {
      const snapshot = ledger.snapshot(id);
      const node = snapshot.nodes.find((n) => n.id === row.node);
      if (node?.status !== "running") continue;
      const branch = nodeBranch(snapshot, node.id);
      if (branch?.paused || branch?.status === "pruned") continue;
      const coding = node.agent === "experimenter" || node.agent === "coder";
      const directed =
        !!snapshot.project.directorWorkers && node.agent === "experimenter" && branch?.spec;
      if (directed && !node.direction) {
        yield* scheduleDirector(id);
        continue;
      }
      if (directed && !compute.canDirect(id)) continue;
      const direction = directed ? node.direction : undefined;
      const role = coding ? "coder" : node.agent;
      if (role === "writer" && !(yield* reports.isPublishable(id))) continue;
      const threadId = ThreadId.make(String(row.thread));
      const route = yield* routing.select(snapshot, node, branch, threadId);
      if (!route) continue;
      const baseInstructions = coding
        ? "Run the frozen experiment in the branch worktree. Submit the job with research_submit_job. The job must log its holdout score, matched baseline, training loss and split evidence through the Python SDK."
        : yield* Effect.tryPromise({
            try: () => rolePrompt(role as Role),
            catch: () => new ResearchOperationError({ operation: "load role prompt" }),
          });
      const instructions = direction
        ? baseInstructions +
          "\nSwarm assignment (subordinate to the frozen plan and all approval gates): " +
          canonicalJson(direction)
        : baseInstructions;
      const stage = stages.requirement(node);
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
        row.workspace ??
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
        current.nodes.find((n) => n.id === node.id)?.status !== "running" ||
        !db.prepare("SELECT 1 FROM research_sessions WHERE thread=? AND launched=0").get(threadId)
      )
        continue;
      const launch = launcher.launch({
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
                  branch.spec?.lockedEval?.commit ??
                  "HEAD",
                branch: "research/" + branch.id,
              }
            : { type: "root" },
        createdBy: "agent",
        creationSource: "mcp",
        initialMessage: {
          text: stepPrompt(
            role === "critic"
              ? `${instructions}\n\n${stage?.prompt({ snapshot, node, criticFamily: route.family }) ?? ""}`
              : stage
                ? `${instructions}\n\n${stage.prompt({ snapshot, node })}`
                : `${instructions}\n\nResearch role: ${node.agent}. Goal: ${snapshot.project.goal}. Complete workflow step ${node.key}. Use research_snapshot to read the ledger. Submit experiments via research_submit_job and cite run IDs for every result.${branch?.kind === "hillclimb" ? " Submit one trial and make edits only to the frozen editable paths." : ""}${node.summary ? "\nRevision request: " + node.summary : ""}`,
          ),
          attachments: [],
          outputSchema: stage?.schema,
        },
      });
      const result = yield* launch.pipe(
        Effect.catchIf(rejectedStep, () => failRejectedStep(id, node.id, threadId)),
        Effect.catchTags({
          ThreadManagementProviderInstanceDisabledError: (error) => Effect.logWarning(error),
        }),
      );
      if (!result) continue;
      yield* store.write(
        "record launch",
        id,
        () => {
          const saved = db
            .prepare(
              "UPDATE research_sessions SET launched=1, workspace=?, started_at=? WHERE node=? AND thread=?",
            )
            .run(
              result.projection.thread.worktreePath,
              DateTime.formatIso(result.projection.thread.createdAt),
              node.id,
              threadId,
            );
          if (!saved.changes) return false;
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
    workflow: DefaultWorkflow | "custom";
    workflowSource?: string | undefined;
    approvalMode: ApprovalMode;
    budget: ResearchProject["budget"];
    uncappedCompute?: boolean | undefined;
    directorWorkers?: number | undefined;
  };
  const initializeBranches = (flow: ReturnType<typeof parseWorkflow>, project: ResearchProject) => {
    if (
      hasHillclimb(flow) ||
      (!allocatesExperimentBranches(flow) &&
        Object.values(flow.nodes).some((n) => n.agent === "experimenter" || n.mode === "fanout"))
    )
      ledger.putBranch({
        id: BranchId.make(NodeCrypto.randomUUID()),
        researchProjectId: project.id,
        label: "A",
        title: project.title,
        kind: hasHillclimb(flow) ? "hillclimb" : "experiment",
        budgetGpuHours: project.budget.gpuHours,
        spentGpuHours: 0,
        status: "running",
        rung: "toy",
      });
  };
  const activateProject = Effect.fn("ResearchWorkflowService.activateProject")(function* (
    id: ResearchProjectId,
    rawGoal: string,
    options?: Partial<ActivationSettings> & { reproductionPaper?: Paper | undefined },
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
    const workflow = options?.workflow ?? (draft.workflow as DefaultWorkflow);
    const workflowPath = path.join(project.workspaceRoot, "workflows", workflow + ".yaml");
    const source = yield* Effect.gen(function* () {
      if (workflow === "custom") {
        if (options?.workflowSource === undefined)
          return yield* new ResearchOperationError({ operation: "Missing custom workflowSource" });
        return options.workflowSource;
      }
      return (yield* fs.exists(workflowPath))
        ? yield* fs.readFileString(workflowPath)
        : workflowSource(workflow);
    }).pipe(
      Effect.mapError(
        (cause) => new ResearchOperationError({ operation: "read research workflow", cause }),
      ),
    );
    const parsed = yield* validatedWorkflow(source);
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
        const activated = {
          ...current,
          workflow,
          reproductionPaperId: options?.reproductionPaper?.id,
          directorWorkers: options?.directorWorkers ?? current.directorWorkers,
          approvalMode: options?.approvalMode ?? current.approvalMode,
          budget: options?.budget ?? current.budget,
          uncappedCompute: options?.uncappedCompute ?? current.uncappedCompute,
          goal,
          updatedAt: timestamp(),
        };
        ledger.putProject(activated);
        if (options?.reproductionPaper) store.recordPapers(id, [options.reproductionPaper]);
        db.prepare("INSERT INTO research_workflows VALUES(?,?)").run(id, source);
        initializeBranches(parsed, activated);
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
  const callerResearchProject = Effect.fn("ResearchWorkflowService.callerResearchProject")(
    function* (id: ProjectId) {
      const project = yield* getProject(id);
      const research = ledger.projectByT3Id(id);
      if (!project || project.archivedAt || !research?.goal)
        return yield* new ResearchOperationError({
          operation: "No active research workflow in this project",
        });
      return research;
    },
  );
  const loadPaper = Effect.fn("ResearchWorkflowService.loadPaper")(function* (id: string) {
    const paper = yield* Effect.tryPromise({
      try: (signal) => lookupPaper(id, signal),
      catch: (cause) =>
        new ResearchOperationError({
          operation: "Could not load the arXiv paper. Check the ID or try again",
          cause,
        }),
    });
    if (!paper)
      return yield* new ResearchOperationError({
        operation: "Paper or requested version not found. Check the arXiv ID",
      });
    return paper;
  });
  const previewPaper = Effect.fn("ResearchWorkflowService.previewPaper")(function* (
    paperId: string,
  ) {
    const id = parseResearchArxivId(paperId);
    if (!id) return yield* new ResearchOperationError({ operation: "Invalid arXiv paper ID" });
    const paper = yield* loadPaper(id).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(new ResearchOperationError({ operation: "preview arXiv paper" })),
      }),
    );
    const codeUrl = paper.abstract?.match(
      /\bhttps:\/\/(?:github|gitlab)\.com\/[\w-]+\/[\w.-]*[\w-]/i,
    )?.[0];
    const arxivId = paper.arxivId ?? id;
    return {
      arxivId,
      ...(codeUrl ? { codeUrl } : {}),
      title: paper.title,
      authors: paper.authors,
      year: paper.year,
      abstract: paper.abstract,
      url: `https://arxiv.org/abs/${arxivId}`,
      pdfUrl: `https://arxiv.org/pdf/${arxivId}`,
    };
  });
  const startProject = Effect.fn("ResearchWorkflowService.startProject")(function* (
    input: ActivationSettings & {
      goal: string;
      title?: string | undefined;
      arxivId?: string | undefined;
    },
  ) {
    if (!input.goal.trim() || Object.values(input.budget).some((n) => !Number.isFinite(n) || n < 0))
      return yield* new ResearchOperationError({ operation: "invalid project goal or budget" });
    if (input.workflow === "custom") {
      if (input.workflowSource === undefined)
        return yield* new ResearchOperationError({
          operation: "Custom workflows require workflowSource",
        });
      yield* validatedWorkflow(input.workflowSource);
    } else if (!bundledWorkflows.includes(input.workflow) || input.workflowSource !== undefined) {
      return yield* new ResearchOperationError({
        operation: "Expected a bundled workflow without workflowSource",
      });
    }
    let reproductionPaper: Paper | undefined;
    if (input.arxivId !== undefined) {
      const id = parseResearchArxivId(input.arxivId);
      if (input.workflow !== "reproduce" || !id)
        return yield* new ResearchOperationError({
          operation: "Invalid arXiv reproduction request",
        });
      reproductionPaper = yield* loadPaper(id);
    }
    const title =
      input.title?.trim() || (reproductionPaper?.title ?? input.goal.trim()).slice(0, 80).trimEnd();
    const folder = yield* folders.createNamedProject({ name: title });
    const project = yield* attachProject(folder.projectId);
    return yield* activateProject(project.id, input.goal, {
      workflow: input.workflow,
      reproductionPaper,
      workflowSource: input.workflowSource,
      approvalMode: input.approvalMode,
      budget: input.budget,
      uncappedCompute: input.uncappedCompute,
      directorWorkers: input.directorWorkers,
    });
  });
  const updateWorkflow = Effect.fn("ResearchWorkflowService.updateWorkflow")(function* (
    id: ResearchProjectId,
    source: string,
  ) {
    const next = yield* validatedWorkflow(source);
    const project = yield* store.write(
      "update research workflow",
      id,
      () => {
        const snapshot = ledger.snapshot(id);
        if (!snapshot.project.goal)
          throw new ResearchOperationError({
            operation: "Activate the research project before editing its workflow",
          });
        const old = readFlow(snapshot);
        const startedKeys = new Set(
          snapshot.nodes.filter((n) => n.status !== "pending").map((n) => n.key),
        );
        const rebuild = new Set<string>();
        for (const key of old.order) {
          const before = old.nodes[key]!;
          const after = next.nodes[key];
          const needsChanged =
            canonicalJson([...(before.needs ?? [])].sort()) !==
            canonicalJson([...(after?.needs ?? [])].sort());
          const fanoutChanged = (before.mode === "fanout") !== (after?.mode === "fanout");
          if (
            (!after || before.agent !== after.agent || needsChanged || fanoutChanged) &&
            startedKeys.has(key)
          ) {
            throw new ResearchOperationError({
              operation: "Cannot remove or change agent, needs, or fanout of started node " + key,
            });
          }
          if (!after || needsChanged || fanoutChanged || before.needs?.some((n) => rebuild.has(n)))
            rebuild.add(key);
        }
        const remove = db.prepare("DELETE FROM workflow_nodes WHERE project=? AND id=?");
        for (const node of snapshot.nodes) {
          if (node.status !== "pending") continue;
          if (rebuild.has(node.key)) {
            remove.run(id, node.id);
            continue;
          }
          const def = next.nodes[node.key]!;
          const kind = def.kind ?? (isNodeKind(node.key) ? node.key : "custom");
          if (node.agent !== def.agent || node.kind !== kind)
            ledger.putNode({ ...node, kind, agent: def.agent });
        }
        db.prepare(
          "INSERT INTO research_workflows VALUES(?,?) ON CONFLICT(project) DO UPDATE SET source=excluded.source",
        ).run(id, source);
        cache.delete(id);
        if (!snapshot.branches.length) initializeBranches(next, snapshot.project);
        advance(id, [], next);
        db.prepare("INSERT INTO research_messages VALUES(?,?,?,?,?)").run(
          NodeCrypto.randomUUID(),
          id,
          null,
          "Research workflow updated.",
          timestamp(),
        );
        const updated = { ...ledger.project(id)!, updatedAt: timestamp() };
        ledger.putProject(updated);
        return updated;
      },
      { projectChanged: () => true },
    );
    yield* launchPending(id).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    return project;
  });
  const answer = Effect.fn("ResearchWorkflowService.answer")(function* (
    gateId: GateId,
    response: NonNullable<Gate["answer"]> | "skip",
  ) {
    const id = yield* Effect.try({
      try: () => find("gates", gateId),
      catch: () => new ResearchOperationError({ operation: "Find research gate" }),
    });
    const before = ledger.snapshot(id).gates.find((gate) => gate.id === gateId);
    if (
      before?.kind === "claims" &&
      response !== "skip" &&
      response.optionIds.includes("proceed") &&
      !(yield* reports.isPublishable(id))
    )
      return yield* new ResearchOperationError({
        operation: "Resolve all finding reviews before publishing",
      });
    const gate = yield* store.write(
      "answer gate",
      () => find("gates", gateId),
      () => {
        const id = find("gates", gateId);
        const gate = ledger.answerGate(id, gateId, response, timestamp());
        if (gate.kind === "lean-statement" && gate.nodeId) {
          const snapshot = ledger.snapshot(id);
          const node = snapshot.nodes.find((node) => node.id === gate.nodeId)!;
          for (const claim of stages.readFormalization(gate.nodeId)) {
            const planned = stages
              .plannedTheorems(node.parentIds[0]!)
              .find(({ name }) => name === claim.name)!;
            ledger.putLeanClaim({
              name: claim.name,
              researchProjectId: id,
              informal: canonicalJson(planned),
              formalStatement: claim.statement,
              statementApproved: response !== "skip" && response.optionIds.includes("proceed"),
              status: "open",
              axioms: [],
            });
          }
        }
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
    const updated = yield* store.write(
      "review finding",
      () => find("findings", findingId),
      () => {
        const id = find("findings", findingId),
          s = ledger.snapshot(id),
          f = s.findings.find((f) => f.id === findingId)!;
        if (f.status !== "critic-passed" && f.status !== "critic-broken")
          throw new ResearchOperationError({ operation: "Finding is not awaiting review" });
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
        if (status === "sent-back") {
          const candidates = new Set(
            s.branches.filter((b) => b.status !== "pruned").map((b) => b.id),
          );
          const evidence = s.runs.findLast(
            (run) => candidates.has(run.branchId) && f.evidenceRunIds.includes(run.id),
          );
          const branch = s.branches.find((branch) => branch.id === evidence?.branchId);
          const source =
            branch &&
            s.nodes.findLast(
              (node) =>
                workflowBranchId(s, node) === branch.id &&
                ["experiment", "hillclimb", "repro"].includes(node.key),
            );
          if (!source || !branch)
            throw new ResearchOperationError({
              operation: "No experiment branch is available for more runs",
            });
          ledger.putBranch({ ...branch, status: "running" });
          db.prepare("INSERT OR REPLACE INTO research_finding_revisions VALUES(?,?,?)").run(
            id,
            branch.id,
            f.id,
          );
          advance(id, [
            {
              type: "edit-node",
              nodeId: source.id,
              note: note ?? "Run additional evidence for " + f.claim,
            },
          ]);
        } else if (s.nodes.some((node) => node.agent === "writer" && node.status === "pending")) {
          advance(id, []);
        }
        return updated;
      },
    );
    yield* launchPending(updated.researchProjectId).pipe(
      Effect.tapError(Effect.logWarning),
      Effect.ignore,
    );
    return ledger.snapshot(updated.researchProjectId).findings.find(({ id }) => id === findingId)!;
  });
  const advanceChild = (s: ReturnType<typeof ledger.snapshot>) => {
    const comparison = s.nodes.findLast(
      (node) => node.key === "analyze" || (hasHillclimb(readFlow(s)) && node.key === "review"),
    );
    advance(s.project.id, comparison ? [{ type: "edit-node", nodeId: comparison.id }] : []);
  };
  const revisePlan = Effect.fn("ResearchWorkflowService.revisePlan")(function* ({
    researchProjectId: id,
    branchId,
    title,
    spec,
    budgetGpuHours,
  }: ResearchRevisePlanInput) {
    const child = yield* store.write("revise experiment", id, () => {
      const snapshot = ledger.snapshot(id);
      const parent = snapshot.branches.find((branch) => branch.id === branchId);
      if (
        !parent?.spec?.frozenAt ||
        parent.kind === "lean" ||
        !db
          .prepare("SELECT 1 FROM research_project_visibility WHERE project=? AND archived=0")
          .get(id)
      )
        throw new ResearchOperationError({
          operation: "A revision requires a frozen experiment in an active project",
        });
      const { priorWork } = parent.spec;
      validatePlannedExperiment(spec, spec.baselineProtocol ?? "", priorWork);
      const frozen = stages.freezeExperiment({ ...spec, priorWork }, timestamp());
      const { project } = snapshot;
      const reserved = db
        .prepare(`SELECT coalesce(sum(hours),0) hours FROM research_reservations
        JOIN runs ON run=runs.id WHERE runs.project=? AND json_extract(runs.payload,'$.endedAt') IS NULL`)
        .get(id);
      // Branch limits share the project's admission cap. Only actual spend and live reservations consume it.
      const remaining = Math.max(
        0,
        project.budget.gpuHours - project.spent.gpuHours - Number(reserved?.hours ?? 0),
      );
      const required = compute.requiredGpuHours(frozen);
      const limit =
        budgetGpuHours ??
        (project.uncappedCompute
          ? parent.budgetGpuHours
          : Math.min(remaining, Math.max(required, parent.budgetGpuHours)));
      if (
        !Number.isFinite(limit) ||
        limit < 0 ||
        (!project.uncappedCompute && (limit > remaining || limit < required))
      )
        throw new ResearchOperationError({
          operation: "Revised experiment exceeds the available GPU budget",
        });
      const next: ResearchBranch = {
        id: BranchId.make(NodeCrypto.randomUUID()),
        researchProjectId: id,
        parentBranchId: branchId,
        title: title ?? parent.title,
        label: String(snapshot.branches.length + 1),
        kind: frozen.trialLimit || hasHillclimb(readFlow(snapshot)) ? "hillclimb" : "experiment",
        status: "running",
        rung: "toy",
        spentGpuHours: 0,
        budgetGpuHours: limit,
        spec: frozen,
      };
      ledger.putBranch(next);
      ledger.putSpec(id, next.id, frozen, frozen.frozenAt);
      const source = snapshot.nodes.find(
        (n) => n.agent === "experimenter" && workflowBranchId(snapshot, n) === branchId,
      );
      if (source && readFlow(snapshot).nodes[source.key]?.mode !== "fanout") {
        ledger.putNode({
          id: WorkflowNodeId.make(NodeCrypto.randomUUID()),
          researchProjectId: id,
          branchId: next.id,
          parentIds: source.parentIds,
          key: source.key,
          kind: source.kind,
          agent: source.agent,
          title: source.title,
          status: "pending",
        });
      }
      advanceChild(snapshot);
      return next;
    });
    yield* launchPending(id).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    return child;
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
          if (!b.spec?.frozenAt) throw Error("A fork requires a frozen experiment spec");
          const committed = db
            .prepare(`SELECT coalesce(sum(r.hours),0) AS hours
            FROM research_reservations r JOIN runs ON runs.id=r.run
            WHERE runs.project=? AND runs.branch=? AND json_extract(runs.payload,'$.endedAt') IS NULL`)
            .get(id, b.id);
          const reserved = b.spentGpuHours + Number(committed?.hours ?? 0);
          const slice = Math.max(0, b.budgetGpuHours - reserved) / 2;
          const next: ResearchBranch = {
            ...b,
            id: BranchId.make(NodeCrypto.randomUUID()),
            parentBranchId: b.id,
            threadId: undefined,
            gitBranch: undefined,
            status: "running",
            spentGpuHours: 0,
            budgetGpuHours: slice,
            rung: "toy",
            paused: undefined,
            label: String(s.branches.length + 1),
            title: text ?? b.title,
          };
          ledger.putBranch({ ...b, budgetGpuHours: b.budgetGpuHours - slice });
          ledger.putBranch(next);
          if (next.spec) ledger.putSpec(id, next.id, next.spec, next.spec.frozenAt!);
          const source = s.nodes.findLast((n) => workflowBranchId(s, n) === b.id);
          if (source && readFlow(s).nodes.repro?.mode !== "fanout") {
            const node = {
              ...source,
              id: WorkflowNodeId.make(NodeCrypto.randomUUID()),
              parentIds: [source.id],
              branchId: next.id,
              status: "running" as const,
              startedAt: timestamp(),
              endedAt: undefined,
              summary: undefined,
              verdict: undefined,
            };
            ledger.putNode(node);
            db.prepare("INSERT INTO research_sessions(node,project,thread) VALUES(?,?,?)").run(
              node.id,
              id,
              NodeCrypto.randomUUID(),
            );
          }
          advanceChild(s);
          return next;
        }
        advance(id, [{ type: "branch-pruned", branchId, reason: text }]);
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
  const resolvePendingEdit = Effect.fn("ResearchWorkflowService.resolvePendingEdit")(
    function* (id: ResearchProjectId, branchId: BranchId, action: "keep" | "undo") {
      const row = db
        .prepare("SELECT * FROM research_edits WHERE project=? AND branch=?")
        .get(id, branchId);
      if (!row)
        return yield* new ResearchOperationError({ operation: "no pending workspace edit" });
      if (action === "undo") {
        const threadId = ThreadId.make(String(row.thread));
        const ctx = yield* threads.getThreadRecords(threadId, ["checkpoints", "checkpointScopes"]);
        const edit = ctx.checkpoints.find((c) => c.id === row.checkpoint);
        const parent = ctx.checkpoints.find((c) => c.id === row.parent);
        const scope = ctx.checkpointScopes.find((c) => c.id === edit?.scopeId);
        const cwd = ctx.thread.worktreePath;
        if (
          !cwd ||
          !scope ||
          scope.cwd !== cwd ||
          scope.repositoryPath ||
          parent?.status !== "ready" ||
          edit?.status !== "ready" ||
          edit.ref.startsWith("-") ||
          parent.ref.startsWith("-") ||
          edit.parentCheckpointId !== parent.id ||
          edit.scopeId !== parent.scopeId ||
          ctx.checkpoints.some(
            (c) => c.scopeId === scope.id && c.ordinalWithinScope > edit.ordinalWithinScope,
          ) ||
          ctx.thread.projectId !== ledger.project(id)?.projectId
        )
          return yield* new ResearchOperationError({ operation: "workspace checkpoint changed" });

        // Research threads share this worktree. Reverse only this turn, leaving the index,
        // other threads' changes and provider conversations alone. Git rejects conflicting hunks.
        const failure = new ResearchOperationError({
          operation: "Cannot undo this edit. Check for conflicting changes in the branch worktree.",
        });
        const patch = yield* vcs
          .run({
            operation: "research.editDiff",
            cwd,
            command: "git",
            args: [
              "diff",
              "--binary",
              "--no-renames",
              "--no-ext-diff",
              "--no-textconv",
              "--no-color",
              "--src-prefix=a/",
              "--dst-prefix=b/",
              "--no-relative",
              "--end-of-options",
              edit.ref,
              parent.ref,
              "--",
            ],
            maxOutputBytes: 16 * 1024 * 1024,
          })
          .pipe(Effect.mapError(() => failure));
        if (
          !patch.stdout ||
          patch.stdoutTruncated ||
          patch.stdoutInvalidUtf8 ||
          !db
            .prepare("SELECT 1 FROM research_edits WHERE project=? AND branch=? AND checkpoint=?")
            .get(id, branchId, edit.id)
        )
          return yield* failure;
        yield* vcs
          .run({
            operation: "research.undoEdit",
            cwd,
            command: "git",
            args: ["apply", "--whitespace=nowarn", "-"],
            stdin: patch.stdout,
          })
          .pipe(Effect.mapError(() => failure));
      }
      yield* store.write("resolve edit", id, () =>
        db
          .prepare("DELETE FROM research_edits WHERE branch=? AND checkpoint=?")
          .run(branchId, String(row.checkpoint)),
      );
    },
    dispatchLock.withPermits(1),
    Effect.uninterruptible,
  );
  const completeExperiment = (
    snapshot: ReturnType<typeof ledger.snapshot>,
    node: WorkflowNode,
    owner: ResearchBranch,
    finished: {
      trial: boolean;
      failed: boolean;
      keep: boolean;
      prepared: Parameters<typeof stages.commit>[1] | undefined;
      baselineReady: boolean;
      checkpoint: string | undefined;
    },
  ) => {
    const id = snapshot.project.id;
    const nodeId = node.id;
    const runs = snapshot.runs.filter((run) => run.nodeId === nodeId);
    const passing = finished.prepared && finished.baselineReady;
    const rule = parseKillRule(owner.killRule ?? owner.spec?.stopRule);
    const results = db
      .prepare(`SELECT g.rung,g.lower FROM research_rungs g
      JOIN runs r ON r.id=g.run JOIN workflow_nodes n ON n.id=r.node AND n.project=r.project
      WHERE g.project=? AND g.branch=? AND (g.rung!=? OR r.node=?)
      AND json_extract(n.payload,'$.key') NOT IN ('repro','preflight') ORDER BY g.rowid`)
      .all(id, owner.id, owner.rung, nodeId)
      .map((row) => ({
        rung: row.rung as ResearchBranch["rung"],
        lowerGain95: Number(row.lower),
        integrity: "trusted" as const,
      }));
    const decision = evaluateLadder(owner.rung, results, owner.spentGpuHours, rule);
    const hasBudget =
      snapshot.project.uncappedCompute ||
      (owner.spec &&
        owner.spentGpuHours + owner.spec.resources.gpus * owner.spec.resources.hours <=
          owner.budgetGpuHours +
            releasedBranchHours(snapshot).reduce((sum, donor) => sum + donor.hours, 0));
    const prune = (reason: string): WorkflowEvent => {
      closeRevisions(snapshot, owner.id, runs);
      return { type: "branch-pruned", branchId: owner.id, reason };
    };
    const done = (terminal: boolean): WorkflowEvent => {
      if (terminal) {
        closeRevisions(snapshot, owner.id, runs);
        ledger.putBranch({ ...owner, status: "done" });
      }
      return { type: "node-finished", nodeId };
    };
    let event: WorkflowEvent;
    if (passing && finished.prepared) stages.commit({ snapshot, node }, finished.prepared);
    if (finished.trial) {
      const { checkpoint, failed, keep } = finished;
      const run = runs.at(-1);
      if (checkpoint && keep)
        db.prepare("UPDATE research_trial_checkpoints SET best=? WHERE project=? AND branch=?").run(
          checkpoint,
          id,
          owner.id,
        );
      if (failed && run?.verdict === "keep") ledger.putRun({ ...run, verdict: "crash" });
      stages.commit(
        { snapshot, node },
        {
          kind: "trial",
          output: { runId: run?.id, verdict: failed ? "crash" : (run?.verdict ?? "crash") },
        },
      );
      const attempts = snapshot.nodes.filter(
        (candidate) => candidate.key === node.key && candidate.branchId === owner.id,
      ).length;
      if (!checkpoint) event = prune("Trial checkpoint restoration failed");
      else if (decision.type === "prune") event = prune(decision.reason);
      else if (hasBudget && attempts < (owner.spec?.trialLimit ?? DEFAULT_HILLCLIMB_TRIAL_LIMIT))
        event = { type: "retry-branch", nodeId };
      else {
        const trialNodes = new Set(
          snapshot.nodes
            .filter((candidate) => candidate.key === node.key && candidate.branchId === owner.id)
            .map(({ id }) => id),
        );
        const retained =
          keep ||
          snapshot.runs.some(
            (candidate) =>
              candidate.nodeId !== nodeId &&
              candidate.nodeId &&
              trialNodes.has(candidate.nodeId) &&
              candidate.verdict === "keep",
          );
        event = retained ? done(true) : prune("Hillclimb ended without an improving trial");
      }
    } else if (!passing) {
      const repair =
        snapshot.project.directorWorkers &&
        hasBudget &&
        !finished.failed &&
        runs.some((run) => run.status === "failed" && !run.stopReason) &&
        !runs.some(
          (run) =>
            run.status === "cancelled" ||
            (run.integrity === "rejected" && run.status === "finished"),
        ) &&
        !snapshot.nodes.some(
          (previous) =>
            previous.key === node.key &&
            previous.branchId === node.branchId &&
            node.parentIds.includes(previous.id) &&
            snapshot.runs.some((run) => run.nodeId === previous.id && run.status === "failed"),
        );
      event = repair ? { type: "retry-branch", nodeId } : prune("No passing run for " + node.key);
    } else if (node.key === "experiment" && decision.type === "prune") {
      event = prune(decision.reason);
    } else if (node.key === "experiment" && decision.type === "promote" && hasBudget) {
      event = { type: "evaluate-rung", branchId: owner.id, nodeId, results, rule };
    } else {
      event = done(
        node.key === "experiment" ||
          (node.key === "repro" &&
            !Object.entries(readFlow(snapshot).nodes).some(
              ([key, n]) => n.agent === "experimenter" && key !== "repro",
            )),
      );
    }
    advance(id, [event]);
    db.prepare("UPDATE research_rungs SET applied=1 WHERE project=? AND branch=?").run(
      id,
      owner.id,
    );
  };
  const waitingForEvidence = db.prepare(`SELECT 1 FROM research_collection_holds h
    JOIN runs r ON r.id=h.run
    JOIN workflow_nodes n ON n.project=r.project AND n.id=r.node
    WHERE r.node=? AND (h.next_retry IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM runs p WHERE p.project=r.project AND p.node=r.node
        AND json_extract(p.payload,'$.status')='finished'
        AND json_extract(p.payload,'$.integrity') IN ('trusted','preliminary')
        AND (json_extract(n.payload,'$.key') NOT IN ('repro','preflight')
          OR json_extract(p.payload,'$.verdict')='keep')
    )) LIMIT 1`);
  const completionLock = yield* Semaphore.make(1);
  const finishTurn = Effect.fn("ResearchWorkflowService.finishTurn")(function* (
    threadId: ThreadId,
    failed: boolean,
    sequence?: number,
    runId?: RunId,
    deferredOnly = false,
  ) {
    const row = db
      .prepare("SELECT project,node,workspace FROM research_sessions WHERE thread=?")
      .get(threadId);
    if (!row) return;
    const id = ResearchProjectId.make(String(row.project));
    const nodeId = WorkflowNodeId.make(String(row.node));
    const snapshot = ledger.snapshot(id);
    const node = snapshot.nodes.find((candidate) => candidate.id === nodeId);
    const requirement = node && stages.requirement(node);
    const records = runId
      ? yield* threads.getThreadRecords(
          threadId,
          requirement ? ["messages", "runs"] : ["messages"],
          {
            messageRunIds: [runId],
            messageRoles: ["assistant"],
            runIds: [runId],
          },
        )
      : undefined;
    const summary = records?.messages.findLast(
      (m) => m.runId === runId && m.role === "assistant" && !m.streaming,
    )?.text;
    const turn = records?.runs?.find((run) => run.id === runId);
    const output = turn?.output;
    const criticFamily =
      node?.agent === "critic"
        ? db.prepare("SELECT family FROM research_routes WHERE thread=?").get(threadId)?.family
        : undefined;
    const awaitingEvaluation =
      node &&
      stages.hasIdeaEvidence(node) &&
      db
        .prepare("SELECT 1 FROM research_controls WHERE node=? AND action='evaluate-ideas'")
        .get(nodeId);
    const isDeferred = (state: typeof snapshot) =>
      nodeBranch(state, nodeId)?.paused ||
      state.runs.some((r) => r.nodeId === nodeId && !r.endedAt) ||
      !!waitingForEvidence.get(nodeId);
    const deferredAtRead = isDeferred(snapshot);
    const ready = node?.status === "running" && !deferredAtRead && !awaitingEvaluation;
    const owner = nodeBranch(snapshot, nodeId);
    const trial =
      owner?.kind === "hillclimb" &&
      node?.agent === "experimenter" &&
      !["repro", "preflight"].includes(node.key);
    const writer = node?.agent === "writer";
    const proof = node?.key === "prove" && node.agent === "prover";
    const nodeRuns = snapshot.runs.filter((run) => run.nodeId === nodeId);
    const replacement =
      failed && ready && runId
        ? yield* routing.fallback(snapshot, node, owner, threadId, runId)
        : undefined;
    const keep = !failed && nodeRuns.at(-1)?.verdict === "keep";
    const prepared =
      !failed && node?.status === "running" && requirement && !awaitingEvaluation && !deferredAtRead
        ? yield* Effect.tryPromise({
            try: (signal) =>
              Promise.resolve(
                requirement.prepare(
                  {
                    snapshot,
                    node,
                    criticFamily:
                      criticFamily === "openai" ||
                      criticFamily === "anthropic" ||
                      criticFamily === "google"
                        ? criticFamily
                        : undefined,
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
    const workspace = () =>
      typeof row.workspace === "string"
        ? Effect.succeed(row.workspace)
        : threads
            .getThreadRecords(threadId, [])
            .pipe(Effect.map((record) => record.thread.worktreePath));
    const checkpoint =
      ready && trial
        ? yield* workspace().pipe(
            Effect.flatMap((cwd) =>
              cwd
                ? compute.settleTrial(cwd, id, owner.id, nodeId, keep)
                : Effect.fail(new ResearchOperationError({ operation: "Missing trial workspace" })),
            ),
            Effect.result,
          )
        : undefined;
    const baseline =
      ready &&
      owner?.kind === "hillclimb" &&
      node.key === "preflight" &&
      prepared?._tag === "Success"
        ? yield* workspace().pipe(
            Effect.flatMap((cwd) =>
              cwd
                ? compute.prepareTrial(cwd, id, owner.id)
                : Effect.fail(
                    new ResearchOperationError({ operation: "Missing baseline workspace" }),
                  ),
            ),
            Effect.result,
          )
        : undefined;
    const narrative =
      writer && ready && !failed && summary?.trim() && (yield* reports.isPublishable(id))
        ? summary
        : undefined;
    if (narrative) yield* reports.html(id, narrative);
    const attempts =
      proof && ready && prepared?._tag === "Success"
        ? decodeProofAttempts(output?.value).claims
        : undefined;
    const proofs =
      attempts && node
        ? yield* Effect.forEach(stages.approvedLeanClaims({ snapshot, node }), (claim) =>
            Effect.gen(function* () {
              const attempt = attempts.find(({ name }) => name === claim.name);
              const term = attempt?.proof ?? attempt?.counterexample;
              const counterexample = !attempt?.proof && !!attempt?.counterexample;
              const audit =
                term && claim.formalStatement
                  ? yield* compute.verifyLean(claim.formalStatement, term, counterexample)
                  : undefined;
              return {
                ...claim,
                status: audit
                  ? ((counterexample ? "disproved" : "proven") as "disproved" | "proven")
                  : ("open" as const),
                axioms: audit?.axioms ?? [],
              };
            }),
          )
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
          if (deferredAtRead || isDeferred(snapshot)) {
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
            } else if (
              node.agent === "planner" &&
              turn?.ordinal === 1 &&
              output &&
              prepared?._tag === "Failure" &&
              prepared.failure.operation !== unsupportedPlan
            ) {
              ledger.putNode({ ...node, summary: prepared.failure.operation });
              db.prepare("INSERT INTO research_controls VALUES(?,?,'repair-plan')").run(
                NodeCrypto.randomUUID(),
                nodeId,
              );
            } else if (
              replacement &&
              compute.canDirect(id) &&
              !snapshot.runs.some((run) => run.nodeId === nodeId)
            ) {
              const next = ThreadId.make(NodeCrypto.randomUUID());
              db.prepare(
                "UPDATE research_sessions SET thread=?, launched=0, started_at=NULL, workspace=? WHERE node=? AND thread=?",
              ).run(next, replacement.workspace, nodeId, threadId);
              db.prepare("INSERT INTO research_routes VALUES(?,?,?)").run(
                next,
                replacement.route.family,
                replacement.route.model,
              );
              if (snapshot.project.threadId === threadId)
                ledger.putProject({ ...snapshot.project, threadId: next });
              ledger.recordCorrection(
                id,
                "Retry unavailable research provider",
                canonicalJson({
                  nodeId,
                  previousThread: threadId,
                  thread: next,
                  model: replacement.route.model,
                }),
                timestamp(),
              );
            } else if (proof && proofs) {
              for (const claim of proofs) ledger.putLeanClaim(claim);
              stages.commit({ snapshot, node }, { kind: "lean-outcome", output: proofs });
              advance(id, [{ type: "node-finished", nodeId }]);
            } else if (writer) {
              if (narrative && Report.findingReviewState(snapshot.findings).publishable) {
                stages.commit({ snapshot, node }, { kind: "report", output: { narrative } });
                ledger.putNode({ ...node, summary: narrative.slice(0, 4096) });
                advance(id, [{ type: "node-finished", nodeId }]);
              } else advance(id, [{ type: "node-finished", nodeId, failed: true }]);
            } else if (
              owner &&
              (trial ||
                node.key === "experiment" ||
                node.key === "repro" ||
                node.key === "preflight")
            ) {
              completeExperiment(snapshot, node, owner, {
                trial,
                failed,
                keep,
                prepared: prepared?._tag === "Success" ? prepared.success : undefined,
                baselineReady: baseline?._tag !== "Failure",
                checkpoint: checkpoint?._tag === "Success" ? checkpoint.success : undefined,
              });
            } else if (prepared?._tag === "Success") {
              stages.commit({ snapshot, node }, prepared.success);
              if (prepared.success.followup && node.agent === "critic") {
                advance(id, [{ type: "retry-branch", nodeId }]);
              } else if (prepared.success.followup) {
                db.prepare("INSERT INTO research_controls VALUES(?,?,'evaluate-ideas')").run(
                  NodeCrypto.randomUUID(),
                  nodeId,
                );
              } else {
                ledger.putNode({ ...node, summary: summary?.slice(0, 4096) });
                const cohort = node.agent === "planner" && allocateBranches(id, node.id);
                const analysis =
                  cohort && snapshot.nodes.findLast((node) => node.key === "analyze");
                advance(id, [
                  { type: "node-finished", nodeId },
                  ...(analysis ? [{ type: "edit-node" as const, nodeId: analysis.id }] : []),
                ]);
                if (
                  node.key === "analyze" &&
                  allocatesExperimentBranches(readFlow(snapshot)) &&
                  snapshot.branches.every(
                    (branch) => branch.status === "pruned" || branch.status === "failed",
                  ) &&
                  snapshot.nodes.filter(({ key }) => key === "plan").length === 1
                ) {
                  const ideas = snapshot.nodes.findLast(({ key }) => key === "ideas");
                  if (ideas) {
                    for (const branch of snapshot.branches)
                      ledger.putBranch({ ...branch, budgetGpuHours: branch.spentGpuHours });
                    advance(id, [{ type: "loop-back", nodeId: ideas.id, fromNodeId: node.id }]);
                  }
                }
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
      .prepare(`SELECT s.thread,s.node,t.failed,t.run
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
      if (waitingForEvidence.get(String(row.node))) continue;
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
    yield* routing.stopStalledRetries();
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
    yield* resumeFinishedTurns();
    yield* retryPending();
    yield* store.changes.pipe(
      Stream.runForEach(() => resumeFinishedTurns()),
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
    ...(yield* makeBundleActions),
    updateCallerWorkflow: Effect.fn("ResearchWorkflowService.updateCallerWorkflow")(function* (
      projectId: ProjectId,
      source: string,
    ) {
      const project = yield* callerResearchProject(projectId);
      return yield* updateWorkflow(project.id, source);
    }),
    generateCallerWorkflow: Effect.fn("ResearchWorkflowService.generateCallerWorkflow")(function* (
      projectId: ProjectId,
      prompt: string,
    ) {
      const project = yield* callerResearchProject(projectId);
      return yield* generateWorkflow({ prompt, currentSource: storedSource(project) });
    }),
    generateWorkflow,
    updateWorkflow,
    previewPaper,
    startProject,
    activateProject,
    activateCallerProject,
    setLoopPaused,
    answer,
    finding,
    branch,
    compareRuns,
    revisePlan,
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
export const layer = Layer.effect(ResearchWorkflowService, make).pipe(
  Layer.provide(Report.layer),
  Layer.provide(VcsProcess.layer),
);
