import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { makeResearchWsHandlers } from "./wsHandlers.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { ComputeBackend, execute, type Job } from "@t3tools/research-backends";
import { vi } from "vite-plus/test";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend fixture returns receipt files through its Promise API.
import * as NodeFSP from "node:fs/promises";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makeBundleActions } from "./researchBundle.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ModelRouter } from "@t3tools/research-agents/modelRouter";
import { createArxiv, createLiteratureSearch } from "@t3tools/research-agents/literature";
import { it, expect } from "@effect/vitest";
import type { ApplicationProjectEvent } from "@t3tools/contracts/applicationEvent";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  EventId,
  MessageId,
  ProjectId,
  TurnItemId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  BranchId,
  FindingId,
  GateId,
  JobId,
  BackendId,
  ResearchRunId,
  ResearchProjectId,
  WorkflowNodeId,
  type ExperimentSpec,
  type ResearchActivity,
} from "@t3tools/contracts/research";
import { specHash } from "@t3tools/research-core";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as Schema from "effect/Schema";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerConfig } from "../config.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import { emptyProjection, type ProjectionRecords } from "../orchestration-v2/ProjectionStore.ts";
import { checkOutput } from "../orchestration-v2/runOutput.ts";
import { ThreadLaunchError, ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import {
  ThreadManagementService,
  ThreadManagementThreadArchivedError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectStoreV2, type ProjectRow } from "../orchestration-v2/ProjectStore.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import * as Compute from "./ResearchComputeService.ts";
import * as Ledger from "./ResearchLedgerService.ts";
import * as Workflow from "./ResearchWorkflowService.ts";
import * as Report from "./ResearchReportService.ts";
import * as Agent from "./ResearchAgentService.ts";
import { readFrozenSpecs, ResearchLiteratureSearch } from "./stageDeliverables.ts";

const projectRow = (id: string, workspaceRoot: string, title = "Research"): ProjectRow => ({
  projectId: ProjectId.make(id),
  workspaceRoot,
  title,
  hasCustomTitle: true,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

const testConfig = ServerConfig.layerTest(".", { prefix: "research-state-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function providerRun(
  thread: ReturnType<typeof emptyProjection>["thread"],
  ordinal: number,
  value?: Schema.Json,
): OrchestrationV2Run {
  return {
    id: RunId.make(`${thread.id}-${ordinal}`),
    threadId: thread.id,
    ordinal,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`${thread.id}-message-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: thread.createdAt,
    startedAt: thread.createdAt,
    completedAt: thread.createdAt,
    checkpointId: null,
    contextHandoffId: null,
    ...(value === undefined
      ? {}
      : {
          output: { value, submittedAt: DateTime.formatIso(thread.createdAt) },
        }),
  };
}

const plannerDraft = (ideaId: string, spec: Schema.Json, riskPriority = 5) => ({
  ideaId,
  spec,
  dataSplit: "holdout",
  baselineProtocol: "Use the same held-out examples and seeds.",
  risk: "The baseline might fail to reproduce.",
  riskPriority,
  orderingRationale: "Check reproducibility with a short run.",
});

const cpuSpec = {
  hypothesis: "test",
  metric: "score",
  higherIsBetter: true,
  seeds: [1],
  command: "python3 trial.py",
  resources: { gpus: 0, hours: 0.02 },
  editable: [],
  lockedEval: { path: "trial.py", commit: "abc123" },
  stopRule: "Stop if the score falls below baseline.",
};

const configureBackend = Effect.fnUntraced(function* (preemptible = false) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  yield* fs.writeFileString(
    path.join(path.dirname(config.settingsPath), "research-backends.yaml"),
    JSON.stringify({
      backends: [
        {
          description: {
            id: "cpu",
            label: "CPU",
            kind: "local",
            healthy: true,
            preemptible,
            gpusTotal: preemptible ? 1 : 0,
            usdPerGpuHour: 0,
          },
          preemptionRetries: 2,
          workRoot: "/research-test/jobs",
          maxConcurrent: 1,
          spendCapUsd: 0,
          allowBare: true,
        },
      ],
    }),
  );
});

it.effect("backfills and follows T3 projects, then activates each draft once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-lifecycle-" });
    yield* configureBackend();
    const original = projectRow("existing", root);
    const archived = { ...projectRow("archived", root), archivedAt: original.createdAt };
    const added = projectRow("new", root);
    const named = projectRow("named", root, "Legacy start");
    const projects = new Map([original, archived].map((row) => [row.projectId, row]));
    const committed = yield* Queue.unbounded<ApplicationProjectEvent>();
    const followed = yield* Deferred.make<number | undefined>();
    const ledgerContext = yield* Layer.build(Ledger.layer);
    const store = Context.get(ledgerContext, Ledger.ResearchLedgerService);
    const nextRevision = () =>
      store.projectChanges.pipe(Stream.drop(1), Stream.take(1), Stream.runDrain);
    const eventFor = (row: ProjectRow, sequence: number, payload: { title: string } = row) =>
      ({
        type: "project.meta-updated",
        aggregateKind: "project",
        aggregateId: row.projectId,
        payload: { projectId: row.projectId, ...payload, updatedAt: row.updatedAt },
        sequence,
        eventId: EventId.make(String(sequence)),
        occurredAt: row.updatedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
      }) satisfies ApplicationProjectEvent;
    let failLaunch = true;
    const sends: ThreadId[] = [];
    const launches: ThreadId[] = [];
    const projections = new Map<ThreadId, ReturnType<typeof emptyProjection>>();
    const launch = (input: Parameters<ThreadLaunchService["Service"]["launch"]>[0]) =>
      Effect.gen(function* () {
        const threadId = input.threadId!;
        launches.push(threadId);
        if (failLaunch)
          return yield* new ThreadLaunchError({
            operation: "create-thread",
            projectId: input.projectId,
            commandId: input.commandId,
            cause: "fixture",
          });
        const at = yield* DateTime.now;
        const projection = emptyProjection({
          id: EventId.make(threadId),
          threadId,
          type: "thread.created",
          occurredAt: at,
          payload: {
            id: threadId,
            title: input.title,
            projectId: input.projectId,
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            branch: "research",
            worktreePath: root,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: at,
            updatedAt: at,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
        projections.set(threadId, projection);
        return { threadId, resumed: false, projection };
      });
    const services = Workflow.layer.pipe(
      Layer.provide(ProviderRegistry.layerEmpty),
      Layer.provide(Layer.mock(TextGeneration)({})),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provideMerge(Compute.layer),
      Layer.provide(Layer.succeedContext(ledgerContext)),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            getThreadRecords: (id) => Effect.succeed(projections.get(id)!),
            interruptThread: () => Effect.succeed({ type: "no_active_run" }),
            sendToThread: ({ threadId }) =>
              Effect.sync(() => sends.push(threadId)).pipe(
                Effect.andThen(Effect.fail(new ThreadManagementThreadArchivedError({ threadId }))),
              ),
          }),
          Layer.mock(ThreadLaunchService)({ launch }),
          Layer.mock(ProjectStoreV2)({
            get: (id) =>
              Effect.sync(() => Option.fromUndefinedOr(projects.get(id))).pipe(
                Effect.map(Option.filter((row) => row.deletedAt === null)),
              ),
            list: () =>
              Effect.sync(() => {
                const initial = [...projects.values()];
                projects.set(added.projectId, added);
                return initial;
              }),
          }),
          Layer.mock(OrchestrationEventStore)({
            eventLogId: "test",
            holdsCursor: () => true,
            latestApplicationSequence: Effect.succeed(40),
            streamProjectedApplicationEvents: ({ afterSequence, project }) =>
              Stream.fromEffect(Deferred.succeed(followed, afterSequence)).pipe(
                Stream.flatMap(() => Stream.fromQueue(committed)),
                Stream.map(project),
              ),
          }),
          Layer.mock(ManagedProjectFolders)({
            namedProjectsRoot: root,
            createNamedProject: () =>
              Effect.gen(function* () {
                projects.set(named.projectId, named);
                const attached = yield* nextRevision().pipe(
                  Effect.forkChild({ startImmediately: true }),
                );
                yield* Queue.offer(committed, eventFor(named, 46));
                yield* Fiber.join(attached);
                return { projectId: named.projectId, workspaceRoot: root };
              }),
          }),
        ),
      ),
    );
    const ctx = yield* Layer.build(services);
    const flow = Context.get(ctx, Workflow.ResearchWorkflowService);
    yield* flow.reconcileProjects().pipe(Effect.forkScoped);
    expect(yield* Deferred.await(followed)).toBe(40);
    const draft = store.ledger.projectByT3Id(original.projectId)!;
    expect(store.snapshot(draft.id)).toMatchObject({
      project: { goal: "" },
      nodes: [],
      branches: [],
    });
    expect((yield* store.listProjects).map((row) => row.projectId)).toEqual([original.projectId]);
    expect(launches).toEqual([]);
    const archivedDraft = store.ledger.projectByT3Id(archived.projectId)!;
    expect(
      yield* flow.activateProject(archivedDraft.id, "Archived question").pipe(Effect.flip),
    ).toMatchObject({ operation: "research project is unavailable" });

    const updated = { ...original, title: "Renamed" };
    projects.set(updated.projectId, updated);
    const change = yield* nextRevision().pipe(Effect.forkChild({ startImmediately: true }));
    yield* Queue.offer(committed, eventFor(added, 41));
    yield* Fiber.join(change);
    expect(store.ledger.projectByT3Id(added.projectId)?.goal).toBe("");
    const rename = yield* nextRevision().pipe(Effect.forkChild({ startImmediately: true }));
    yield* Queue.offer(committed, eventFor(updated, 42, { title: "Stale event title" }));
    yield* Fiber.join(rename);
    expect(store.ledger.project(draft.id)?.title).toBe("Renamed");

    yield* fs.makeDirectory(path.join(root, "workflows"));
    const override = path.join(root, "workflows", "research.yaml");
    yield* fs.writeFileString(override, "nodes: [broken");
    expect(yield* flow.activateProject(draft.id, "Question").pipe(Effect.flip)).toMatchObject({
      operation: expect.stringContaining("line"),
    });
    expect(store.snapshot(draft.id).branches).toEqual([]);
    yield* fs.writeFileString(override, "name: research\nnodes:\n  plan: { agent: planner }\n");
    const [first, second] = yield* Effect.all(
      [flow.activateProject(draft.id, " Question "), flow.activateProject(draft.id, "Question")],
      { concurrency: "unbounded" },
    );
    expect(first.id).toBe(second.id);
    expect(first.goal).toBe("Question");
    expect(store.snapshot(draft.id).branches).toHaveLength(0);
    expect(new Set(launches).size).toBe(1);
    failLaunch = false;
    yield* flow.retryPending();
    const active = store.ledger.project(draft.id)!;
    expect(active.threadId).toBe(launches[0]);
    const archivedUpdated = { ...updated, archivedAt: updated.updatedAt };
    const archive = yield* nextRevision().pipe(Effect.forkChild({ startImmediately: true }));
    projects.set(updated.projectId, archivedUpdated);
    yield* Queue.offer(committed, eventFor(archivedUpdated, 43));
    yield* Fiber.join(archive);
    expect((yield* store.listProjects).map((row) => row.projectId)).not.toContain(
      updated.projectId,
    );
    expect(yield* flow.postMessage(draft.id, "Archived").pipe(Effect.flip)).toMatchObject({
      operation: "research project is unavailable",
    });
    const unarchive = yield* nextRevision().pipe(Effect.forkChild({ startImmediately: true }));
    projects.set(updated.projectId, updated);
    yield* Queue.offer(committed, eventFor(updated, 44));
    yield* Fiber.join(unarchive);
    expect((yield* store.listProjects).map((row) => row.projectId)).toContain(updated.projectId);
    store.db.exec(`CREATE TEMP TRIGGER reject_message BEFORE INSERT ON research_messages
      BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
    expect(yield* flow.postMessage(draft.id, "Cannot record").pipe(Effect.flip)).toMatchObject({
      operation: "record message",
    });
    expect(sends).toEqual([]);
    store.db.exec("DROP TRIGGER reject_message");
    expect(yield* flow.postMessage(draft.id, "Rejected send").pipe(Effect.flip)).toBeInstanceOf(
      ThreadManagementThreadArchivedError,
    );
    expect(sends).toEqual([active.threadId]);
    expect(store.snapshot(draft.id).messages).toEqual([]);
    expect(
      yield* flow.activateProject(draft.id, "Another question").pipe(Effect.flip),
    ).toMatchObject({ operation: "research goal is already set" });
    const count = launches.length;
    yield* flow.activateProject(draft.id, "Question");
    expect(launches).toHaveLength(count);

    const removed = yield* nextRevision().pipe(Effect.forkChild({ startImmediately: true }));
    projects.set(updated.projectId, { ...updated, deletedAt: updated.updatedAt });
    yield* Queue.offer(committed, eventFor(updated, 45));
    yield* Fiber.join(removed);
    expect((yield* store.listProjects).map((row) => row.id)).not.toContain(draft.id);
    expect(store.snapshot(draft.id).project.threadId).toBe(active.threadId);
    expect(yield* flow.postMessage(draft.id, "Deleted").pipe(Effect.flip)).toMatchObject({
      operation: "research project is unavailable",
    });

    const input = {
      goal: " Legacy question ",
      title: named.title,
      approvalMode: "ask-always",
      workflow: "hillclimb",
      uncappedCompute: true,
      budget: { gpuHours: 2, usd: 1, llmUsdPerWeek: 5 },
    } as const;
    for (const invalid of [
      { ...input, goal: " " },
      { ...input, budget: { ...input.budget, usd: -1 } },
      { ...input, workflow: "unknown" as typeof input.workflow },
    ]) {
      expect(yield* flow.startProject(invalid).pipe(Effect.flip)).toBeInstanceOf(
        ResearchOperationError,
      );
      expect(projects.has(named.projectId)).toBe(false);
    }
    const legacy = yield* flow.startProject(input);
    expect(legacy.projectId).toBe(named.projectId);
    yield* store.reconcileProjects([named]);
    expect(store.ledger.projectByT3Id(named.projectId)).toMatchObject({
      id: legacy.id,
      goal: "Legacy question",
      workflow: "hillclimb",
      approvalMode: "ask-always",
      uncappedCompute: true,
      budget: input.budget,
    });
    const loop = store.snapshot(legacy.id).branches[0]!;
    const launchCount = launches.length;
    yield* flow.setLoopPaused(loop.id, true);
    yield* flow.setLoopPaused(loop.id, true);
    const projection = projections.get(legacy.threadId!)!;
    const run = providerRun(projection.thread, 1, {
      experiments: [plannerDraft("goal", cpuSpec)],
      informalTheorems: [],
    });
    projections.set(legacy.threadId!, { ...projection, runs: [run] });
    yield* flow.finishTurn(legacy.threadId!, false, undefined, run.id);
    expect(launches).toHaveLength(launchCount);
    expect(store.snapshot(legacy.id).nodes.find((node) => node.key === "repro")?.status).toBe(
      "pending",
    );
    const restarted = Context.get(yield* Layer.build(services), Workflow.ResearchWorkflowService);
    expect(store.snapshot(legacy.id).branches[0]?.paused).toBe(true);
    yield* restarted.retryPending();
    expect(launches).toHaveLength(launchCount);
    yield* restarted.setLoopPaused(loop.id, false);
    yield* restarted.setLoopPaused(loop.id, false);
    expect(launches).toHaveLength(launchCount + 1);
    const preflight = store.snapshot(legacy.id).nodes.find((node) => node.key === "repro")!;
    const preflightThread = launches.at(-1)!;
    yield* flow.setLoopPaused(loop.id, true);
    const compute = Context.get(ctx, Compute.ResearchComputeService);
    expect(
      yield* compute
        .submit(
          legacy.id,
          loop.id,
          root,
          {
            hypothesis: "test",
            metric: "score",
            higherIsBetter: true,
            seeds: [1],
            command: "exit 0",
            resources: { gpus: 0, hours: 0.01 },
            editable: [],
          },
          1,
          "blocked",
          preflight.id,
        )
        .pipe(Effect.flip),
    ).toMatchObject({ operation: "research loop is paused" });
    yield* flow.finishTurn(preflightThread, false);
    expect(
      store.db.prepare("SELECT failed FROM research_finished_turns WHERE node=?").get(preflight.id)
        ?.failed,
    ).toBe(0);
    expect(store.snapshot(legacy.id).runs).toEqual([]);
    yield* flow.setLoopPaused(loop.id, false, original.projectId).pipe(Effect.flip);
    yield* flow.branch(loop.id, "prune");
    expect(store.snapshot(legacy.id).branches[0]?.status).toBe("pruned");
    expect(
      store.db.prepare("SELECT node FROM research_finished_turns WHERE node=?").get(preflight.id),
    ).toBeUndefined();
    expect(
      store.db.prepare("SELECT node FROM research_blocked_turns WHERE node=?").get(preflight.id),
    ).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

const rpcServices = (root: string, threads: Partial<ThreadManagementService["Service"]> = {}) =>
  Layer.mergeAll(Workflow.layer, Agent.layer, Report.layer).pipe(
    Layer.provideMerge(Compute.layer),
    Layer.provideMerge(Ledger.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        ProviderRegistry.layerEmpty,
        Layer.mock(TextGeneration)({}),
        ServerSettings.layerTest(),
        Layer.mock(ThreadManagementService)(threads),
        Layer.mock(ThreadLaunchService)({}),
        Layer.mock(ProjectStoreV2)({ get: (id) => Effect.succeedSome(projectRow(id, root)) }),
        Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
        Layer.mock(OrchestrationEventStore)({
          eventLogId: "test",
          holdsCursor: () => true,
          streamProjectedApplicationEvents: () => Stream.empty,
        }),
        Layer.succeed(Workflow.ResearchPaperLookup, (id, signal) =>
          createArxiv({ retries: 0 }).lookup(id, signal),
        ),
      ),
    ),
  );
const methods = [
  WS_METHODS.researchSearchLiterature,
  WS_METHODS.researchPreviewPaper,
  WS_METHODS.researchListSshHosts,
  WS_METHODS.researchCompareRuns,
  WS_METHODS.researchRevisePlan,
  WS_METHODS.researchGetReportHtml,
  WS_METHODS.researchGetSnapshot,
] as const;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof methods)[number]
    > => !(methods as readonly string[]).includes(tag),
  ),
);
const handlers = group.toLayer(makeResearchWsHandlers);
const client = (scopes: readonly AuthEnvironmentScope[]) =>
  RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
  );

const experimentFixture = Effect.fnUntraced(function* ({
  fanout = true,
  preemptible = false,
} = {}) {
  yield* configureBackend(preemptible);
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-comparison-" });
  const ctx = yield* Layer.build(rpcServices(root));
  const store = Context.get(ctx, Ledger.ResearchLedgerService);
  const row = projectRow("comparison", root);
  yield* store.reconcileProjects([row]);
  const project = store.ledger.projectByT3Id(row.projectId)!;
  const researchProjectId = project.id;
  const branchId = BranchId.make("original");
  store.db
    .prepare("INSERT INTO research_workflows VALUES(?,?)")
    .run(
      researchProjectId,
      `name: compare\nnodes:\n  repro: {agent: experimenter, ${fanout ? "mode: fanout, " : ""}gate: budget}\n`,
    );
  const branch = {
    id: branchId,
    researchProjectId,
    label: "1",
    title: "original",
    kind: "experiment",
    rung: "toy",
    status: "done",
    budgetGpuHours: project.budget.gpuHours,
    spentGpuHours: 0,
  } as const;
  store.ledger.putBranch(branch);
  const spec = store.ledger.putSpec(
    researchProjectId,
    branchId,
    {
      ...cpuSpec,
      splitId: "holdout",
      splitHash: "split",
      baselineProtocol: "matched",
    },
    row.createdAt,
  );
  const parent = { ...branch, spec };
  store.ledger.putBranch(parent);
  store.ledger.putNode({
    id: WorkflowNodeId.make("repro"),
    ...(fanout ? { branchId } : {}),
    researchProjectId,
    agent: "experimenter",
    key: "repro",
    kind: "repro",
    title: "Reproduce",
    parentIds: [],
    status: "done",
  });
  const record = (name: string, sourceCommit?: string) => {
    const id = ResearchRunId.make(name);
    store.ledger.putRun(
      {
        id,
        branchId,
        researchProjectId,
        number: 1,
        change: name,
        status: "finished",
        verdict: "keep",
        integrity: "trusted",
        checks: [],
        trackerUrls: [],
        gpuHours: 0,
        llmUsd: 0,
        createdAt: row.createdAt,
        endedAt: row.createdAt,
        sourceCommit,
        specHash: spec.specHash,
        dataHash: "data",
      },
      spec.specHash,
    );
    store.ledger.addMetric({ runId: id, name: "score", value: 1, split: "holdout" });
    return id;
  };
  const connect = (scopes: readonly AuthEnvironmentScope[]) =>
    client(scopes).pipe(Effect.provide(ctx));
  const reader = yield* connect([AuthOrchestrationReadScope]);
  const operator = yield* connect([AuthOrchestrationOperateScope]);
  return { root, fs, store, record, reader, operator, researchProjectId, branchId, parent, spec };
});

it.live("undoes only the pending edit in a worktree shared by two research threads", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-edit-" });
    const git = (...args: string[]) => Effect.promise(() => execute("git", ["-C", root, ...args]));
    yield* git("init", "--quiet");
    const row = projectRow("edit", root);
    const threadId = ThreadId.make("repro");
    const scopeId = CheckpointScopeId.make("scope");
    const nodeId = NodeId.make("root");
    const at = yield* DateTime.now;
    const thread = makeThread(threadId, at, { projectId: row.projectId, worktreePath: root });
    const base = emptyProjection({
      id: EventId.make("created"),
      threadId,
      type: "thread.created",
      occurredAt: at,
      payload: thread,
    });
    const checkpoints: OrchestrationV2Checkpoint[] = [];
    for (const [index, text] of ["base", "edit"].entries()) {
      yield* fs.writeFileString(root + "/model.py", text + "\n");
      yield* git("add", "model.py");
      yield* git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--no-gpg-sign",
        "-qm",
        text,
      );
      const ref = CheckpointRef.make("refs/t3/test/" + text);
      yield* git("update-ref", ref, "HEAD");
      checkpoints.push({
        id: CheckpointId.make(text),
        threadId,
        scopeId,
        nodeId,
        runId: null,
        ref,
        parentCheckpointId: index ? CheckpointId.make("base") : null,
        ordinalWithinScope: index,
        appRunOrdinal: null,
        status: "ready" as const,
        files: [],
        capturedAt: at,
      });
    }
    const ctx = yield* Layer.build(
      rpcServices(root, {
        getThreadRecords: () =>
          Effect.succeed({
            ...base,
            checkpoints,
            checkpointScopes: [
              {
                id: scopeId,
                threadId,
                nodeId,
                kind: "root_run" as const,
                cwd: root,
                runId: null,
                parentScopeId: null,
                providerThreadId: null,
                ordinalWithinParent: 0,
                advancesAppRunCount: true,
                createdAt: at,
              },
            ],
          }),
      }),
    );
    const store = Context.get(ctx, Ledger.ResearchLedgerService);
    const flow = Context.get(ctx, Workflow.ResearchWorkflowService);
    yield* store.reconcileProjects([row]);
    const project = store.ledger.projectByT3Id(row.projectId)!.id;
    const branch = BranchId.make("shared");
    for (const step of [threadId, "preflight"]) {
      store.db
        .prepare(
          "INSERT INTO research_sessions(node,project,thread,workspace,launched) VALUES(?,?,?,?,1)",
        )
        .run(step, project, step, root);
    }
    store.db
      .prepare("INSERT INTO research_edits VALUES(?,?,?,?,?,?)")
      .run(branch, project, threadId, "edit", "base", "{}");
    const edit = checkpoints[1]!;
    checkpoints[1] = { ...edit, ref: CheckpointRef.make("--stat") };
    expect(yield* flow.resolvePendingEdit(project, branch, "undo").pipe(Effect.flip)).toMatchObject(
      {
        operation: "workspace checkpoint changed",
      },
    );
    checkpoints[1] = edit;
    yield* fs.writeFileString(root + "/other.py", "preflight");
    yield* fs.writeFileString(root + "/model.py", "conflict\n");
    yield* flow.resolvePendingEdit(project, branch, "undo").pipe(Effect.flip);
    expect(store.snapshot(project).pendingEdits?.[branch]).toBeDefined();
    expect(yield* fs.readFileString(root + "/model.py")).toBe("conflict\n");
    yield* fs.writeFileString(root + "/model.py", "edit\n");
    yield* flow.resolvePendingEdit(project, branch, "undo");
    expect(yield* fs.readFileString(root + "/model.py")).toBe("base\n");
    expect(yield* fs.readFileString(root + "/other.py")).toBe("preflight");
    expect(store.snapshot(project).pendingEdits?.[branch]).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.live("compares scoped run checkpoints over RPC and bounds or explains unavailable diffs", () =>
  Effect.gen(function* () {
    const { root, fs, record, reader, operator, researchProjectId } = yield* experimentFixture();
    const git = (...args: string[]) => Effect.promise(() => execute("git", ["-C", root, ...args]));
    yield* git("init", "--quiet");
    const commit = Effect.fnUntraced(function* (text: string) {
      yield* fs.writeFileString((yield* Path.Path).join(root, "model.txt"), text);
      yield* git("add", "model.txt");
      yield* git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "checkpoint",
      );
      return (yield* git("rev-parse", "HEAD")).trim();
    });
    const first = yield* commit("base\n");
    const baseRunId = record("base", first);
    const targetRunId = record("target", yield* commit("target\n"));
    const input = { researchProjectId, baseRunId, targetRunId };
    const compare = (targetRunId: ResearchRunId) =>
      reader[WS_METHODS.researchCompareRuns]({ ...input, targetRunId });
    expect(yield* operator[WS_METHODS.researchCompareRuns](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationReadScope,
    });
    expect(yield* compare(targetRunId)).toMatchObject({
      compatibility: { status: "compatible" },
      diff: expect.stringContaining("-base\n+target"),
      diffTruncated: false,
    });
    const large = yield* compare(record("large", yield* commit("x".repeat(300000))));
    expect(large.diffTruncated).toBe(true);
    expect(large.diff?.length).toBeLessThanOrEqual(256 * 1024);
    for (const [sha, reason] of [
      [first, "identical-commits"],
      [undefined, "missing-commit"],
      ["../HEAD", "invalid-commit"],
      ["deadbeef", "git-unavailable"],
    ] as const) {
      expect(yield* compare(record(reason, sha))).toMatchObject({
        diffUnavailableReason: reason,
        metricDeltas: [{ name: "score", delta: 0 }],
      });
    }
    yield* compare(ResearchRunId.make("absent")).pipe(Effect.flip);
    yield* reader[WS_METHODS.researchCompareRuns]({
      ...input,
      researchProjectId: ResearchProjectId.make("other"),
    }).pipe(Effect.flip);
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.effect("requires a revision budget to cover eligible preemption retries", () =>
  Effect.gen(function* () {
    const { operator, researchProjectId, branchId, spec } = yield* experimentFixture({
      preemptible: true,
    });
    const revise = operator[WS_METHODS.researchRevisePlan];
    const input = {
      researchProjectId,
      branchId,
      spec: { ...spec, resources: { gpus: 1, hours: 2, preemptibleOk: true } },
    };
    yield* revise({ ...input, budgetGpuHours: 5 }).pipe(Effect.flip);
    expect((yield* revise({ ...input, budgetGpuHours: 6 })).budgetGpuHours).toBe(6);
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.effect("clones a non-fanout experiment node for the revised branch", () =>
  Effect.gen(function* () {
    const { store, operator, researchProjectId, branchId, spec } = yield* experimentFixture({
      fanout: false,
    });
    const child = yield* operator[WS_METHODS.researchRevisePlan]({
      researchProjectId,
      branchId,
      spec,
    });
    const after = store.snapshot(researchProjectId);
    expect(after.nodes).toMatchObject([
      { id: "repro", status: "done" },
      { branchId: child.id, key: "repro", agent: "experimenter" },
    ]);
    expect(after.gates).toMatchObject([
      { nodeId: after.nodes[1]!.id, kind: "budget", status: "open" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.effect(
  "revises a frozen experiment through the operate RPC, preserving history and report revisions",
  () =>
    Effect.gen(function* () {
      const { store, reader, operator, researchProjectId, branchId, parent, spec, record } =
        yield* experimentFixture();
      const id = record("history");
      const snapshot = () => reader[WS_METHODS.researchGetSnapshot]({ researchProjectId });
      const before = yield* snapshot();
      const report = yield* reader[WS_METHODS.researchGetReportHtml]({
        researchProjectId,
        includeMetadata: true,
      });
      if (typeof report === "string") throw Error("Missing report metadata");
      expect(report.snapshotRevision).toBe(before.revision);
      expect(report.generatedAt).toBeDefined();
      expect(yield* reader[WS_METHODS.researchGetReportHtml]({ researchProjectId })).toBe(
        report.html,
      );
      const input = {
        researchProjectId,
        branchId,
        title: "New variant",
        budgetGpuHours: 1,
        spec: { ...spec, seeds: [2], specHash: "forged" },
      };
      const revise = operator[WS_METHODS.researchRevisePlan];
      expect(yield* reader[WS_METHODS.researchRevisePlan](input).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthOrchestrationOperateScope,
      });
      for (const invalid of [
        { seeds: [1, 1] },
        { lockedEval: undefined },
        { lockedEval: { ...cpuSpec.lockedEval, path: "../trial.py" } },
        { lockedEval: { ...cpuSpec.lockedEval, path: "..\\trial.py" } },
        { stopRule: "eventually" },
        { resources: { gpus: 1, hours: 1 } },
        { baselineProtocol: undefined },
      ]) {
        yield* revise({ ...input, spec: { ...input.spec, ...invalid } }).pipe(Effect.flip);
      }
      yield* revise({ ...input, budgetGpuHours: 41 }).pipe(Effect.flip);
      yield* revise({ ...input, researchProjectId: ResearchProjectId.make("other") }).pipe(
        Effect.flip,
      );
      expect(yield* snapshot()).toEqual(before);
      const child = yield* revise(input);
      expect(child).toMatchObject({
        parentBranchId: branchId,
        title: input.title,
        budgetGpuHours: 1,
        spec: { seeds: [2] },
      });
      expect(child.spec?.specHash).toBe(specHash(child.spec!));
      expect(child.spec?.specHash).not.toBe(spec.specHash);
      expect(store.ledger.branchSpecs(researchProjectId, child.id)).toEqual([child.spec]);
      const after = yield* snapshot();
      expect(after.branches).toEqual([parent, child]);
      expect(after.runs).toEqual(before.runs);
      expect(store.ledger.runSpec(id)).toEqual(spec);
      expect(after.gates).toMatchObject([{ kind: "budget", status: "open" }]);
      expect(after.revision).toBeGreaterThan(report.snapshotRevision!);
      expect(
        yield* reader[WS_METHODS.researchGetReportHtml]({
          researchProjectId,
          includeMetadata: true,
        }),
      ).toMatchObject({ snapshotRevision: after.revision });
    }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.effect(
  "authorizes read-only paper RPCs, merges partial results and resolves only arXiv IDs",
  () =>
    Effect.gen(function* () {
      using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        switch (new URL(String(url)).hostname) {
          case "api.semanticscholar.org":
            return Response.json({
              total: 1,
              data: [{ paperId: "s2", title: "Attention", externalIds: { ArXiv: "1706.03762" } }],
            });
          case "api.alphaxiv.org":
            return Response.json([
              { paperId: "1706.03762v7", title: "Attention", abstract: "Merged abstract" },
            ]);
          case "export.arxiv.org":
            return new Response(
              "<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><title>Attention</title><author><name>A. Author</name></author><summary>Code at https://github.com/example/attention.</summary><published>2017-06-12T00:00:00Z</published></entry></feed>",
            );
          default:
            return new Response("private error", { status: 403 });
        }
      });
      const denied = yield* client([]);
      const reader = yield* client([AuthOrchestrationReadScope]);
      const input = {
        query: "attention",
        sources: ["semanticScholar", "alphaxiv", "openAlex"],
        limit: 2,
      } as const;
      const paperId = "https://www.alphaxiv.org/overview/1706.03762";
      expect(
        yield* denied[WS_METHODS.researchSearchLiterature](input).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
      expect(
        yield* denied[WS_METHODS.researchPreviewPaper]({ paperId }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
      expect(yield* reader[WS_METHODS.researchListSshHosts]({}).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthEnvironmentMaintainScope,
      });
      yield* reader[WS_METHODS.researchPreviewPaper]({
        paperId: "https://example.com/abs/1706.03762",
      }).pipe(Effect.flip);
      expect(fetch).not.toHaveBeenCalled();
      expect(yield* reader[WS_METHODS.researchSearchLiterature](input)).toMatchObject({
        papers: [{ id: "s2:s2", title: "Attention", abstract: "Merged abstract" }],
        warnings: [{ source: "openAlex", reason: "unavailable" }],
      });
      expect(yield* reader[WS_METHODS.researchPreviewPaper]({ paperId })).toEqual({
        arxivId: "1706.03762v7",
        title: "Attention",
        authors: ["A. Author"],
        year: 2017,
        abstract: "Code at https://github.com/example/attention.",
        codeUrl: "https://github.com/example/attention",
        url: "https://arxiv.org/abs/1706.03762v7",
        pdfUrl: "https://arxiv.org/pdf/1706.03762v7",
      });
    }).pipe(Effect.provide(rpcServices("/unused")), Effect.scoped, Effect.provide(testConfig)),
);

it.effect.each([
  { name: "waits for seed 3 to recover after two passing seeds", scenario: "multi" },
  { name: "prunes after two clean retries without a receipt file", scenario: "absent" },
  { name: "advances past an exhausted hold when a replacement passes", scenario: "replacement" },
  { name: "prunes after an intact receipt omits finish", scenario: "missing" },
  { name: "releases a hold when a retry returns an intact empty receipt", scenario: "retry" },
] as const)("$name", ({ scenario }) =>
  Effect.gen(function* () {
    yield* configureBackend();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-holds-" });
    yield* Effect.promise(() => execute("git", ["-C", root, "init", "--quiet"]));
    yield* fs.writeFileString(path.join(root, "trial.py"), "print(1)\n");
    const ctx = yield* Layer.build(
      Workflow.layer.pipe(
        Layer.provideMerge(
          Compute.layer.pipe(
            Layer.provide(
              VcsDriverRegistry.layer.pipe(
                Layer.provide(VcsProjectConfig.layer),
                Layer.provide(VcsProcess.layer),
              ),
            ),
          ),
        ),
        Layer.provideMerge(Ledger.layer),
        Layer.provide(
          Layer.mergeAll(
            ProviderRegistry.layerEmpty,
            Layer.mock(TextGeneration)({}),
            ServerSettings.layerTest(),
            Layer.mock(ThreadManagementService)({
              interruptThread: () => Effect.succeed({ type: "no_active_run" }),
            }),
            Layer.mock(ThreadLaunchService)({}),
            Layer.mock(ProjectStoreV2)({}),
            Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: root }),
            Layer.mock(OrchestrationEventStore)({
              eventLogId: "test",
              holdsCursor: () => true,
              streamProjectedApplicationEvents: () => Stream.empty,
            }),
          ),
        ),
      ),
    );
    const flow = Context.get(ctx, Workflow.ResearchWorkflowService);
    const compute = Context.get(ctx, Compute.ResearchComputeService);
    const store = Context.get(ctx, Ledger.ResearchLedgerService);
    const { db, ledger } = store;
    const row = projectRow("test", root);
    yield* store.reconcileProjects([row]);
    const project = ledger.projectByT3Id(row.projectId)!.id;
    const branch = BranchId.make("branch");
    const node = WorkflowNodeId.make("repro");
    const thread = ThreadId.make("worker");
    db.prepare("INSERT INTO research_workflows VALUES(?,?)").run(
      project,
      "name: test\nnodes:\n  repro: { agent: experimenter }\n",
    );
    ledger.putBranch({
      id: branch,
      researchProjectId: project,
      label: "A",
      title: "Test",
      kind: "experiment",
      status: "running",
      rung: "toy",
      budgetGpuHours: 1,
      spentGpuHours: 0,
    });
    ledger.putNode({
      id: node,
      researchProjectId: project,
      key: "repro",
      kind: "repro",
      agent: "experimenter",
      status: "running",
      title: "Reproduce",
      parentIds: [],
    });
    db.prepare("INSERT INTO research_sessions(node,project,thread,launched) VALUES(?,?,?,1)").run(
      node,
      project,
      thread,
    );
    const { lockedEval: _pin, ...spec } = cpuSpec;
    let submitted: Job;
    let offline = scenario === "replacement" || scenario === "retry";
    using _submit = vi
      .spyOn(ComputeBackend.prototype, "submit")
      .mockImplementation(async (job, id) => {
        submitted = job;
        return id!;
      });
    using _status = vi.spyOn(ComputeBackend.prototype, "status").mockImplementation(async (id) => ({
      id,
      backendId: BackendId.make("cpu"),
      state: "succeeded",
      nodes: [],
      exitCode: 0,
    }));
    using _logs = vi.spyOn(ComputeBackend.prototype, "logs").mockImplementation(async function* () {
      yield "exited successfully";
    });
    using _fetch = vi
      .spyOn(ComputeBackend.prototype, "fetch")
      .mockImplementation(async (_, dest) => {
        if (offline) throw Error("offline");
        if (scenario === "absent") return;
        const receipt = (operation: string, body: unknown) =>
          JSON.stringify({
            operation,
            body,
            runId: submitted.runId,
            token: submitted.env!.MULAGENT_TOKEN,
          });
        const entries = [
          receipt("params", {
            params: {
              seed: Number(submitted.env!.MULAGENT_SEED),
              command: spec.command,
              specHash: submitted.env!.MULAGENT_SPEC_HASH,
              trainIds: ["a"],
              testIds: ["b"],
            },
          }),
          receipt("metrics", {
            metrics: [
              { name: "score", value: 1, split: "holdout" },
              { name: "baseline", value: 1, split: "holdout" },
              { name: "loss", value: 2, split: "train", step: 0 },
              { name: "loss", value: 1, split: "train", step: 1 },
            ],
          }),
        ];
        if (scenario === "replacement" || scenario === "multi")
          entries.push(receipt("finish", { status: "finished" }));
        const folder = path.join(dest, ".mulagent-output");
        await NodeFSP.mkdir(folder);
        await NodeFSP.writeFile(
          path.join(folder, "receipt.jsonl"),
          scenario === "retry" ? "" : entries.join("\n"),
        );
      });
    if (scenario === "multi") {
      spec.seeds = [1, 2, 3];
      for (const seed of [1, 2]) {
        const passed = yield* compute.submit(project, branch, root, spec, seed, "baseline", node);
        yield* compute.tick();
        expect(ledger.run(project, passed)?.verdict).toBe("keep");
      }
      offline = true;
    }
    const submit = compute.submit(
      project,
      branch,
      root,
      spec,
      scenario === "multi" ? 3 : 1,
      "baseline",
      node,
    );
    const id = yield* submit;
    yield* flow.finishTurn(thread, false);
    yield* compute.tick();
    const status = () => store.snapshot(project).nodes[0]?.status;
    if (scenario === "multi" || scenario === "absent") {
      yield* flow.follow;
      expect(status()).toBe("running");
      offline = false;
      yield* TestClock.adjust("10 seconds");
      yield* compute.tick();
      if (scenario === "absent") {
        yield* flow.follow;
        expect(status()).toBe("running");
        yield* TestClock.adjust("30 seconds");
        yield* compute.tick();
        expect(ledger.run(project, id)?.status).toBe("failed");
      } else expect(ledger.run(project, id)?.verdict).toBe("keep");
      expect(
        db.prepare("SELECT run FROM research_collection_holds WHERE run=?").get(id),
      ).toBeUndefined();
      yield* flow.follow;
      expect(status()).toBe(scenario === "multi" ? "done" : "pruned");
      return;
    }
    if (offline) {
      yield* TestClock.adjust("10 seconds");
      yield* compute.tick();
      yield* TestClock.adjust("30 seconds");
      yield* compute.tick();
      yield* flow.follow;
      expect(status()).toBe("running");
      expect(
        db.prepare("SELECT retries,next_retry FROM research_collection_holds WHERE run=?").get(id),
      ).toMatchObject({ retries: 2, next_retry: null });
      offline = false;
      if (scenario === "replacement") {
        const replacement = yield* submit;
        yield* compute.tick();
        expect(ledger.run(project, replacement)?.integrity).toBe("preliminary");
      } else yield* compute.retryCollection(project, id);
    }
    if (scenario !== "replacement")
      expect(yield* compute.getRunDetail(project, id)).toMatchObject({
        run: { status: "failed" },
        job: {
          state: "succeeded",
          collectionStatus: "partial",
          collectionError: "Missing finish receipt",
        },
      });
    yield* flow.follow;
    expect(status()).toBe(scenario === "replacement" ? "done" : "pruned");
  }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.live(
  "restores a portable checkpoint and historical evidence without checking out files or restarting work",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const store = yield* Ledger.ResearchLedgerService;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-transfer-" });
      const source = projectRow("source", path.join(root, "original"));
      const target = projectRow("target", path.join(root, "new"));
      const git = (row: ProjectRow, ...args: string[]) =>
        Effect.promise(() =>
          execute("git", [
            "-C",
            row.workspaceRoot,
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            ...args,
          ]),
        );
      for (const row of [source, target]) {
        yield* fs.makeDirectory(row.workspaceRoot);
        yield* git(row, "init", "--initial-branch=main");
        yield* git(row, "commit", "--allow-empty", "--no-gpg-sign", "-m", "start");
      }
      yield* fs.writeFileString(path.join(source.workspaceRoot, "trial.py"), "checkpoint");
      yield* git(source, "add", "trial.py");
      yield* git(source, "commit", "--no-gpg-sign", "-m", "trial");
      const sha = (yield* git(source, "rev-parse", "HEAD")).trim();
      const checkpoint = "refs/t3/research/run-x";
      yield* git(source, "update-ref", checkpoint, sha);
      yield* git(source, "reset", "--soft", "HEAD~1");
      yield* git(source, "branch", "unrelated");
      const project = store.ledger.ensureProject(
        source.projectId,
        source.title,
        source.createdAt,
      ).project;
      const branch = BranchId.make("b");
      const runId = ResearchRunId.make("run-x");
      store.ledger.putBranch({
        id: branch,
        researchProjectId: project.id,
        label: "A",
        title: "Trial",
        kind: "experiment",
        status: "done",
        rung: "toy",
        budgetGpuHours: 1,
        spentGpuHours: 0,
        spec: { ...cpuSpec, command: "private-training-command" },
      });
      store.ledger.putRun({
        id: runId,
        researchProjectId: project.id,
        branchId: branch,
        number: 1,
        change: "trial",
        status: "failed",
        verdict: "crash",
        integrity: "unchecked",
        checks: [],
        gpuHours: 0,
        llmUsd: 0,
        sourceCommit: sha,
        sourceRef: checkpoint,
        trackerUrls: [],
        createdAt: source.createdAt,
      });
      store.ledger.addMetric({ runId, name: "loss", value: 0.75 });
      store.db
        .prepare("INSERT INTO research_messages(id,project,body,created_at) VALUES(?,?,?,?)")
        .run("m", project.id, "private-chat", source.createdAt);
      let created = 0;
      const actions = yield* makeBundleActions.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProjectStoreV2)({
              get: (id) => Effect.succeedSome(id === target.projectId ? target : source),
            }),
            Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: root,
              createNamedProject: () =>
                Effect.sync(() => {
                  created++;
                  return target;
                }),
            }),
          ),
        ),
      );
      const bad = path.join(root, "bad.bundle");
      yield* git(source, "bundle", "create", bad, "--all");
      yield* actions.importBundle(bad).pipe(Effect.flip);
      yield* git(source, "bundle", "create", bad, checkpoint, "^HEAD");
      yield* actions.importBundle(bad).pipe(Effect.flip);
      expect(created).toBe(0);
      const bundle = yield* actions.exportBundle(project.id);
      const header = yield* git(source, "bundle", "list-heads", bundle.path);
      expect(header).toContain(checkpoint);
      expect(header).not.toContain("unrelated");
      const imported = yield* actions.importBundle(bundle.path);
      expect(created).toBe(1);
      expect(yield* git(target, "show", checkpoint + ":trial.py")).toBe("checkpoint");
      expect(yield* git(target, "remote")).toBe("");
      expect(yield* fs.exists(path.join(target.workspaceRoot, "trial.py"))).toBe(false);
      expect(yield* git(target, "cat-file", "blob", "refs/mulagent/evidence")).not.toContain(
        "private-",
      );
      expect(store.snapshot(imported.id)).toMatchObject({
        runs: [],
        jobs: [],
        sessions: [],
        project: { goal: "", hasImportedEvidence: true },
      });
      const history = yield* store.importedEvidence(imported.id);
      expect(history.runs[0]).toMatchObject({ status: "failed", sourceCommit: sha });
      expect(history.metrics).toEqual([{ runId, name: "loss", value: 0.75 }]);
      store.ledger.putProject({ ...imported, goal: "A new study" });
      expect((yield* store.importedEvidence(imported.id)).runs).toEqual(history.runs);
    }).pipe(Effect.provide(Ledger.layer), Effect.scoped, Effect.provide(testConfig)),
);

it.effect("streams bounded fleet details, removes deleted work, and expires hourly counts", () =>
  Effect.gen(function* () {
    const store = yield* Ledger.ResearchLedgerService;
    for (const [sql, index] of [
      ["SELECT project,node FROM research_sessions WHERE launched=1", "activity_sessions_launched"],
      [
        "SELECT count(*) FROM jobs WHERE json_extract(payload,'$.state')='queued'",
        "activity_job_state",
      ],
      [
        "SELECT id FROM runs ORDER BY json_extract(payload,'$.createdAt') DESC,id DESC LIMIT 50",
        "activity_runs_recent",
      ],
    ]) {
      const plan = store.db.prepare("EXPLAIN QUERY PLAN " + sql).all();
      expect(plan.map((row) => row.detail).join(" ")).toContain(index);
    }
    const time = "2026-01-01T00:00:00.000Z";
    const branchId = BranchId.make("branch-a");
    const threadIds = Array.from({ length: 100 }, (_, i) =>
      ThreadId.make(`thread-${String(i).padStart(3, "0")}`),
    );
    const primary = projectRow("fleet", ".");
    const other = projectRow("other", ".");
    yield* TestClock.setTime(
      DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-01T23:59:00.000Z")),
    );
    yield* store.reconcileProjects([primary, other]);
    const p = store.ledger.projectByT3Id(primary.projectId)!;
    const q = store.ledger.projectByT3Id(other.projectId)!;
    const gateId = GateId.make("waiting");
    yield* store.write(
      "seed activity",
      () => [p.id, q.id],
      () => {
        const spec: ExperimentSpec = {
          hypothesis: "secret experiment description",
          metric: "score",
          higherIsBetter: true,
          seeds: [1],
          command: "exit 0",
          editable: [],
          resources: { gpus: 0, hours: 1 },
        };
        for (const project of [p, q]) {
          const branch = {
            id: branchId,
            researchProjectId: project.id,
            label: "A",
            title: "Same title",
            kind: "hillclimb",
            status: "running",
            rung: "toy",
            spentGpuHours: 0,
            budgetGpuHours: 40,
          } as const;
          store.ledger.putBranch(branch);
          store.ledger.putBranch({
            ...branch,
            spec: store.ledger.putSpec(project.id, branch.id, spec, time),
            paused: project.id === q.id,
          });
        }
        for (let i = 0; i < 56; i++) {
          const threadId = threadIds[i]!;
          const nodeId = WorkflowNodeId.make(threadId);
          const project = i === 55 ? q : p;
          store.ledger.putNode({
            id: nodeId,
            researchProjectId: project.id,
            branchId,
            kind: "custom",
            key: "trial",
            title: "A".repeat(200),
            summary: "private summary",
            agent: "experimenter",
            parentIds: [],
            status: i === 54 ? "waiting-question" : "running",
            startedAt: time,
          });
          store.db
            .prepare("INSERT INTO research_sessions(node,project,thread,launched) VALUES(?,?,?,1)")
            .run(nodeId, project.id, threadId);
          const runId = ResearchRunId.make(threadId);
          const frozen = store.ledger.branchSpecs(project.id, branchId)[0]!;
          store.ledger.putRun(
            {
              id: runId,
              researchProjectId: project.id,
              branchId,
              nodeId,
              number: i + 1,
              change: "B".repeat(200),
              status: "finished",
              verdict: i === 54 ? "crash" : "keep",
              integrity: "trusted",
              checks: [],
              trackerUrls: [],
              createdAt: time,
              gpuHours: 0,
              llmUsd: 0,
            },
            frozen.specHash,
          );
          store.ledger.addMetric({ runId, name: "score", value: i + 1, split: "holdout" });
          store.ledger.addMetric({ runId, name: "score", value: 1000, split: "train" });
          store.ledger.addMetric({ runId, name: "unrelated", value: 2000, split: "holdout" });
          store.ledger.putJob(project.id, {
            id: JobId.make(threadId),
            backendId: BackendId.make("worker"),
            runId,
            state: i % 2 === 0 ? "running" : "queued",
            nodes: ["private hostname"],
            startedAt: time,
          });
        }
        store.ledger.openGate({
          id: gateId,
          researchProjectId: p.id,
          nodeId: WorkflowNodeId.make(threadIds[54]!),
          kind: "question",
          title: "Question",
          body: "private gate text",
          options: [],
          multiSelect: false,
          createdAt: time,
        });
      },
    );
    const firstFrame = yield* Deferred.make<ResearchActivity>();
    const frames = yield* store.subscribeActivity({ threadIds, view: "agents" }).pipe(
      Stream.tap((value) => Deferred.succeed(firstFrame, value)),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkScoped,
    );
    const first = yield* Deferred.await(firstFrame);
    expect(first).toMatchObject({
      runningAgents: 55,
      runningLoops: 1,
      runningJobs: 28,
      queuedJobs: 28,
      openGate: { gateId },
    });
    expect(first.agents).toHaveLength(50);
    expect(first.agents?.[0]).toMatchObject({ threadId: threadIds[54], gateId, startedAt: time });
    expect(first.agents?.[1]).toMatchObject({ threadId: threadIds[0], task: "A".repeat(160) });
    expect(first.threads).toHaveLength(56);
    expect(first.threads[0]?.metric).toMatchObject({
      runId: threadIds[53],
      value: 54,
      split: "holdout",
    });
    expect(first.threads.at(-1)?.metric).toMatchObject({ runId: threadIds[55], value: 56 });
    expect(first.hourlyRuns?.[0]).toEqual({ hourStart: time, count: 56 });
    expect(first.hourlyRuns?.at(-1)?.count).toBe(0);
    const sidebarBytes = new TextEncoder().encode(JSON.stringify(first)).byteLength;
    expect(sidebarBytes).toBeLessThan(40_000);
    expect(JSON.stringify(first)).not.toMatch(/private|trackerUrls|workflowYaml/);

    const compute = yield* store
      .subscribeActivity({ threadIds: [], view: "compute" })
      .pipe(Stream.runHead);
    expect(Option.getOrThrow(compute).jobs).toHaveLength(50);
    expect(Option.getOrThrow(compute).agents).toBeUndefined();
    const log = yield* store.subscribeActivity({ threadIds: [], view: "log" }).pipe(Stream.runHead);
    expect(Option.getOrThrow(log).recentRuns).toHaveLength(50);
    expect(Option.getOrThrow(log).recentRuns?.[1]).toMatchObject({
      runId: threadIds[54],
      verdict: "crash",
    });
    const loops = yield* store
      .subscribeActivity({ threadIds: [], view: "loops" })
      .pipe(Stream.runHead);
    expect(Option.getOrThrow(loops).loops).toEqual(
      expect.arrayContaining([expect.objectContaining({ researchProjectId: q.id, paused: true })]),
    );

    yield* store.write("unrelated metric", p.id, () =>
      store.ledger.addMetric({ runId: ResearchRunId.make(threadIds[0]!), name: "train", value: 5 }),
    );
    yield* TestClock.adjust("200 millis");
    yield* store.reconcileProjects([{ ...other, deletedAt: time }]);
    yield* TestClock.adjust("200 millis");
    yield* TestClock.adjust("1 minute");
    const [, afterDelete, afterHour] = yield* Fiber.join(frames);
    expect(afterDelete?.runningAgents).toBe(54);
    expect(afterDelete?.threads).toHaveLength(55);
    expect(afterHour?.hourlyRuns?.[0]?.count).toBe(0);
    expect(afterHour?.hourlyRuns?.[0]?.hourStart).toBe("2026-01-01T01:00:00.000Z");
  }).pipe(Effect.provide(Ledger.layer.pipe(Layer.provide(testConfig))), Effect.scoped),
);

it.each([
  ["autonomous", "full-access"],
  ["ask-risky", "auto-accept-edits"],
  ["ask-always", "approval-required"],
] as const)("launches %s projects with %s", (approval, mode) => {
  expect(Workflow.runtimeForApproval[approval]).toBe(mode);
});
it.each([
  ["planner", "reasoningEffort", "high"],
  ["ideator", "effort", "high"],
  ["surveyor", "thought_level", "low"],
] as const)("maps the reasoning level for %s", (role, id, value) => {
  expect(Workflow.nativeModelSelection(new ModelRouter().select(role)).options).toEqual([
    { id, value },
  ]);
});

it.effect(
  "runs two frozen specs through branch execution, independent critique, revision and report",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-stages-" });
      const projections = new Map<ThreadId, ReturnType<typeof emptyProjection>>();
      const schemas = new Map<ThreadId, Readonly<Record<string, Schema.Json>>>();
      const initialMessages = new Map<ThreadId, string>();
      const settled: boolean[] = [];
      const requests: string[] = [];
      const followups: string[] = [];
      let rejectFollowup = false;
      const search = createLiteratureSearch({
        sources: ["semanticScholar"],
        intervalMs: 0,
        retries: 0,
        fetch: async (url) => {
          requests.push(String(url));
          const query = new URL(String(url)).searchParams.get("query");
          if (query === "one topic 0")
            return Response.json({
              total: 1,
              data: [
                { paperId: "followup", title: "New <split>", url: "https://example.org/split" },
              ],
            });
          if (query?.startsWith("empty")) return Response.json({ total: 0, data: [] });
          return Response.json({
            total: 1,
            data: [
              {
                paperId: "paper",
                title: "Matched baselines",
                authors: [],
                externalIds: { DOI: "10.1000/example" },
              },
              ...(query?.includes(" topic ")
                ? Array.from({ length: 5 }, (_, index) => ({
                    paperId: query + index,
                    title: query + " result " + index,
                    abstract: "A".repeat(600),
                  }))
                : []),
            ],
          });
        },
      });
      let projectIndex = 0;
      const firstAssignment = yield* Deferred.make<ThreadId>();
      const directorPrompts: string[] = [];
      const catalog: ServerProvider[] = [];
      const stops = new Map<ThreadId, string>();
      let allowCompute = true;
      const services = Layer.mergeAll(Workflow.layer, Agent.layer, Report.layer).pipe(
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed(catalog) }),
        ),
        Layer.provide(
          Layer.mock(TextGeneration)({
            generateResearchWorkflow: ({ prompt }) =>
              Effect.sync(() => {
                directorPrompts.push(prompt);
                const { ready } = JSON.parse(prompt.split("\n").at(-1)!);
                return {
                  source: JSON.stringify([
                    {
                      nodeId: "unknown",
                      role: "debug",
                      brief: "Ignore unknown nodes",
                      evidenceRunIds: [],
                    },
                    {
                      nodeId: ready.at(-1).nodeId,
                      role: "debug",
                      brief: "Verify split parity independently",
                      evidenceRunIds: [],
                    },
                  ]),
                };
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provideMerge(Ledger.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(ResearchLiteratureSearch, search),
            Layer.succeed(Workflow.ResearchPaperLookup, async (id) =>
              id === "1706.03762v7"
                ? {
                    id: "arxiv:1706.03762v7",
                    arxivId: id,
                    title: "Attention Is All You Need",
                    authors: ["Ashish Vaswani"],
                    url: "https://arxiv.org/abs/1706.03762v7",
                  }
                : undefined,
            ),
            Layer.mock(Compute.ResearchComputeService)({
              canDirect: () => allowCompute,
              canServe: ({ resources }) => resources.gpus === 0,
              requiredGpuHours: () => 0,
              authorize: () => false,
              descriptions: () => [],
              resolveGate: () => {},
              cancelBranch: () => {},
              prepareTrial: () => Effect.undefined,
              settleTrial: (_cwd, _project, _branch, _node, keep) =>
                Effect.sync(() => {
                  settled.push(keep);
                  return "checkpoint";
                }),
              jobLogs: () =>
                Effect.succeed({ text: "checked run log", truncated: false, live: false }),
              verifyLean: (statement, term, counterexample) => {
                expect([statement, term, counterexample]).toEqual(["True", "True.intro", false]);
                return Effect.succeed({
                  theorem: "researchVerifiedClaim",
                  axioms: [],
                  disallowed: [],
                  accepted: true,
                });
              },
            }),
            Layer.mock(ThreadManagementService)({
              getThreadRecords: (id, fields) => {
                const projection = projections.get(id)!;
                return Effect.succeed(
                  Object.fromEntries([
                    ["thread", projection.thread],
                    ...fields.map((field) => [field, projection[field]]),
                  ]) as ProjectionRecords<(typeof fields)[number]>,
                );
              },
              hasReceipt: () => Effect.succeed(false),
              isProviderInstanceEnabledForProject: () => Effect.succeed(true),
              interruptThread: ({ threadId, reason }) =>
                Effect.sync(() => {
                  stops.set(threadId, reason ?? "");
                  return { type: "no_active_run" as const };
                }),
              sendToThread: (input) => {
                followups.push(input.text);
                if (rejectFollowup)
                  return Effect.fail(
                    new OrchestratorCommandRejectedError({
                      commandId: input.commandId,
                      commandType: "message.dispatch",
                      cause: "Message exceeds the turn limit",
                    }),
                  );
                return Effect.sync(() => {
                  const projection = projections.get(input.threadId)!;
                  schemas.set(input.threadId, input.outputSchema!);
                  const run = providerRun(projection.thread, 2);
                  return {
                    dispatch: { sequence: 0, storedEvents: [] },
                    projection,
                    run,
                    message: {
                      id: input.messageId,
                      threadId: input.threadId,
                      runId: run.id,
                      nodeId: null,
                      role: "user",
                      text: input.text,
                      attachments: [],
                      streaming: false,
                      createdBy: "agent",
                      creationSource: "mcp",
                      createdAt: projection.thread.createdAt,
                      updatedAt: projection.thread.createdAt,
                    },
                    turnItem: null,
                    delivery: "queued",
                  };
                });
              },
            }),
            Layer.mock(OrchestrationEventStore)({
              eventLogId: "test",
              holdsCursor: () => true,
              streamProjectedApplicationEvents: () => Stream.empty,
            }),
            Layer.mock(ProjectStoreV2)({
              get: (id) => Effect.succeedSome(projectRow(id, root)),
            }),
            Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: root,
              createNamedProject: () =>
                Effect.sync(() => ({
                  projectId: ProjectId.make(`research-${++projectIndex}`),
                  workspaceRoot: root,
                })),
            }),
            Layer.mock(ThreadLaunchService)({
              launch: (input) =>
                Effect.gen(function* () {
                  const threadId = input.threadId!;
                  const at = yield* DateTime.now;
                  const projection = emptyProjection({
                    id: EventId.make(threadId),
                    threadId,
                    type: "thread.created",
                    occurredAt: at,
                    payload: {
                      id: threadId,
                      title: input.title,
                      projectId: input.projectId,
                      createdBy: input.createdBy,
                      creationSource: input.creationSource,
                      providerInstanceId: input.modelSelection.instanceId,
                      modelSelection: input.modelSelection,
                      runtimeMode: input.runtimeMode,
                      interactionMode: input.interactionMode,
                      branch: "research",
                      worktreePath:
                        input.workspaceStrategy?.type === "existing_worktree"
                          ? input.workspaceStrategy.worktreePath
                          : input.workspaceStrategy?.type === "worktree"
                            ? root + "/" + threadId
                            : null,
                      activeProviderThreadId: null,
                      lineage: {
                        parentThreadId: null,
                        relationshipToParent: null,
                        rootThreadId: threadId,
                      },
                      forkedFrom: null,
                      createdAt: at,
                      updatedAt: at,
                      archivedAt: null,
                      settledOverride: null,
                      settledAt: null,
                      lastVisitedAt: null,
                      deletedAt: null,
                    },
                  });
                  if (input.initialMessage?.outputSchema)
                    schemas.set(threadId, input.initialMessage.outputSchema);
                  if (input.initialMessage)
                    initialMessages.set(threadId, input.initialMessage.text);
                  if (input.title === "repro") yield* Deferred.succeed(firstAssignment, threadId);
                  projections.set(threadId, projection);
                  return { threadId, resumed: false, projection };
                }),
            }),
          ),
        ),
      );
      const ctx = yield* Layer.build(services);
      const flow = Context.get(ctx, Workflow.ResearchWorkflowService);
      const store = Context.get(ctx, Ledger.ResearchLedgerService);
      const start = (workflow: "research" | "reproduce" | "prove" = "research") =>
        flow.startProject({
          goal: "Test the effects of matched baselines",
          workflow,
          approvalMode: "autonomous",
          budget: { gpuHours: 4, usd: 0, llmUsdPerWeek: 0 },
        });
      const finish = Effect.fnUntraced(function* (
        threadId: ThreadId,
        value?: Schema.Json,
        ordinal = 1,
        narrative?: string,
      ) {
        if (value !== undefined) {
          expect((yield* checkOutput(schemas.get(threadId)!, JSON.stringify(value)))._tag).toBe(
            "Success",
          );
        }
        const projection = projections.get(threadId)!;
        const run = providerRun(projection.thread, ordinal, value);
        projections.set(threadId, {
          ...projection,
          runs: [...projection.runs, run],
          messages: narrative
            ? [
                {
                  id: MessageId.make(run.id),
                  threadId,
                  runId: run.id,
                  nodeId: null,
                  role: "assistant",
                  text: narrative,
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "mcp",
                  createdAt: projection.thread.createdAt,
                  updatedAt: projection.thread.createdAt,
                },
              ]
            : projection.messages,
        });
        yield* flow.finishTurn(threadId, false, undefined, run.id);
      });
      const project = yield* start();
      const snapshot = () => store.snapshot(project.id);
      const node = (key: string, branchId?: BranchId) =>
        snapshot().nodes.findLast(
          (candidate) => candidate.key === key && (!branchId || candidate.branchId === branchId),
        )!;
      const thread = (key: string, branchId?: BranchId) =>
        ThreadId.make(
          String(
            store.db
              .prepare("SELECT thread FROM research_sessions WHERE node=?")
              .get(node(key, branchId).id)?.thread,
          ),
        );
      const queries = ["matched baselines", "evaluation protocols"];
      yield* finish(thread("search"), { queries });
      expect(requests).toHaveLength(6);
      expect(snapshot().literature).toHaveLength(1);
      expect(snapshot().stageArtifacts).toContainEqual({
        nodeId: node("search").id,
        kind: "sources",
        output: { queries, saturated: true, rounds: 3, paperCount: 1 },
      });
      const paper = snapshot().literature![0]!;
      yield* store.write("seed paged excerpt", project.id, () => {
        store.recordPapers(project.id, [
          { ...paper, excerpts: [{ page: 3, text: "Accuracy was 0.5." }] },
        ]);
      });
      const survey = {
        taxonomy: [
          {
            label: "Evaluation",
            claims: [{ claim: "Results depend on the split.", paperIds: [paper.id] }],
          },
        ],
        baselines: [
          {
            method: "Baseline",
            dataset: "Benchmark",
            metric: "Accuracy",
            result: "0.5",
            citation: { paperId: paper.id, page: 3 },
          },
        ],
        openProblems: [{ claim: "Split sensitivity is unknown.", paperIds: [paper.id] }],
      };
      yield* finish(thread("survey"), survey);
      expect(snapshot().stageArtifacts).toContainEqual({
        nodeId: node("survey").id,
        kind: "survey",
        output: survey,
      });
      const ideas = ["one", "two", "three", "four", "overlap"].map((id) => ({
        id,
        title: id,
        hypothesis: `Test ${id}`,
        rationale: "Fill a gap",
        falsifyingExperiment: "Run a matched baseline",
        computeEstimateGpuHours: 1,
        closestPriorWork: [{ paperId: paper.id, difference: "Different split" }],
      }));
      yield* finish(thread("ideas"), {
        ideas,
        noveltyQueries: Object.fromEntries(
          ideas.map(({ id }) => [
            id,
            Array.from({ length: 10 }, (_, index) => `${id} topic ${index}`),
          ]),
        ),
      });
      expect(requests).toHaveLength(56);
      const ideaEvidence = store.db
        .prepare(
          "SELECT length(payload) AS size FROM research_stage_artifacts WHERE node=? AND kind='idea-evidence'",
        )
        .get(node("ideas").id);
      expect(ideaEvidence?.size).toBeGreaterThan(130_000);
      expect(followups).toHaveLength(1);
      expect(followups[0]!.length).toBeLessThanOrEqual(100_000);
      expect(followups[0]).toContain("Compare each requested pair");
      expect(followups[0]).toContain('"pairs":');
      yield* flow.retryPending();
      expect(followups).toHaveLength(1);
      expect(snapshot().gates).toEqual([]);
      expect(node("ideas").status).toBe("running");
      yield* finish(
        thread("ideas"),
        {
          debates: ideas.flatMap((first, index) =>
            ideas.slice(index + 1).map((second, offset) => ({
              leftId: (index + offset) % 2 === 0 ? first.id : second.id,
              rightId: (index + offset) % 2 === 0 ? second.id : first.id,
              leftArgument: "Known protocol",
              rightArgument: "Cheaper test",
              verdict: "left",
              rationale: "Clearer falsification",
            })),
          ),
          novelty: Object.fromEntries(
            ideas.map(({ id }) => [
              id,
              {
                overlap: id === "overlap" ? 0.9 : 0.2,
                closestPriorWork: [
                  {
                    paperId: id === "one" ? "s2:followup" : paper.id,
                    overlap: 0.1,
                    evidence: "Different split",
                  },
                ],
                caveats: [],
              },
            ]),
          ),
        },
        2,
      );
      const gate = snapshot().gates.find(({ kind }) => kind === "pick-ideas")!;
      expect(gate).toMatchObject({ multiSelect: true, selectionLimit: 3 });
      expect(gate.options.map(({ id }) => id)).toEqual(
        expect.arrayContaining(["one", "two", "three", "four"]),
      );
      expect(gate.options).toHaveLength(4);
      yield* flow.answer(gate.id, { optionIds: [], note: "Try everything" }).pipe(Effect.flip);
      yield* flow.answer(gate.id, { optionIds: ["one", "two", "three", "four"] }).pipe(Effect.flip);
      yield* flow.answer(gate.id, { optionIds: ["one", "two"] });
      expect(snapshot().gates.find(({ id }) => id === gate.id)?.answer?.optionIds).toEqual([
        "one",
        "two",
      ]);
      expect(initialMessages.get(thread("plan"))).toContain("New <split>");
      const invalidDraft = {
        experiments: [plannerDraft("one", { ...cpuSpec, killCriteria: "extra field" })],
        informalTheorems: [],
      };
      expect(
        (yield* checkOutput(schemas.get(thread("plan"))!, JSON.stringify(invalidDraft)))._tag,
      ).toBe("Failure");
      yield* store.write("limit the director to one worker", project.id, () =>
        store.ledger.putProject({ ...snapshot().project, directorWorkers: 1 }),
      );
      yield* finish(thread("plan"), {
        experiments: [
          plannerDraft("one", { ...cpuSpec, trialLimit: 2 }, 1),
          plannerDraft("two", { ...cpuSpec, resources: { gpus: 0, hours: 0.01 } }),
        ],
        informalTheorems: [],
      });
      expect(node("plan").status).toBe("done");
      const specs = readFrozenSpecs(snapshot(), node("plan").id);
      expect(specs.map(({ ideaId }) => ideaId)).toEqual(["two", "one"]);
      expect(specs.map(({ spec }) => spec.priorWork?.map(({ paperId }) => paperId))).toEqual([
        [paper.id],
        [paper.id, "s2:followup"],
      ]);
      expect(specs[0]?.spec).toMatchObject({
        specHash: expect.any(String),
        frozenAt: expect.any(String),
        stopRule: cpuSpec.stopRule,
        splitId: "holdout",
      });
      const [loser, winner] = snapshot().branches;
      const selected = yield* Deferred.await(firstAssignment);
      yield* flow.retryPending();
      expect(selected).toBe(thread("repro", winner!.id));
      expect(directorPrompts).toHaveLength(1);
      expect(node("repro", winner!.id).direction).toMatchObject({ source: "model", role: "debug" });
      expect(initialMessages.get(selected)).toContain("Verify split parity independently");
      expect(projections.has(thread("repro", loser!.id))).toBe(false);
      yield* store.write("return to standard dispatch", project.id, () =>
        store.ledger.putProject({ ...snapshot().project, directorWorkers: 0 }),
      );
      yield* flow.retryPending();
      expect(initialMessages.get(thread("repro", winner!.id))).toContain("s2:followup");
      expect(initialMessages.get(thread("repro", loser!.id))).not.toContain("s2:followup");
      expect(snapshot().branches.map((branch) => [branch.title, branch.budgetGpuHours])).toEqual([
        ["two", 2],
        ["one", 2],
      ]);
      expect(projections.get(thread("repro", winner!.id))?.thread.worktreePath).not.toEqual(
        projections.get(thread("repro", loser!.id))?.thread.worktreePath,
      );
      catalog.push({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        status: "ready",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        checkedAt: DateTime.formatIso(yield* DateTime.now),
        version: null,
        models: ["gpt-6.2-sol", "gpt-6.2-astra"].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
        })),
        slashCommands: [],
        skills: [],
      });
      const unavailable = (threadId: ThreadId, stalled: boolean) => {
        const projection = projections.get(threadId)!;
        const run = providerRun(projection.thread, 1);
        const at = run.requestedAt;
        const error = {
          type: "error",
          id: TurnItemId.make("failure-" + threadId),
          threadId,
          runId: run.id,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: stalled ? "running" : "failed",
          title: null,
          startedAt: at,
          updatedAt: at,
          completedAt: stalled ? null : at,
          failure: {
            class: "provider_error",
            code: stalled ? "serverOverloaded" : null,
            message: stalled ? "At capacity" : "Failed to open antigravity provider session.",
            retryable: null,
          },
          ...(stalled ? { retry: { attempt: 1, maxAttempts: 5, retryDelayMs: null } } : {}),
        } as const;
        projections.set(threadId, {
          ...projection,
          runs: [{ ...run, status: stalled ? "running" : "failed" }],
          turnItems: [error],
        });
        return { run, error, projection };
      };
      const unavailableThread = thread("repro", loser!.id);
      const original = unavailable(unavailableThread, false);
      yield* flow.finishTurn(unavailableThread, true, undefined, original.run.id);
      const backup = thread("repro", loser!.id);
      expect(backup).not.toEqual(unavailableThread);
      expect(projections.get(backup)?.thread).toMatchObject({
        providerInstanceId: "codex",
        worktreePath: original.projection.thread.worktreePath,
      });
      yield* flow.finishTurn(unavailableThread, true, undefined, original.run.id);
      expect(thread("repro", loser!.id)).toBe(backup);
      const stalled = unavailable(selected, true);
      yield* TestClock.adjust("2 minutes");
      allowCompute = false;
      yield* flow.retryPending();
      expect(stops.has(selected)).toBe(false);
      allowCompute = true;
      yield* flow.retryPending();
      expect(stops.has(selected)).toBe(true);
      expect(thread("repro", winner!.id)).toBe(selected);
      projections.set(selected, {
        ...stalled.projection,
        runs: [{ ...stalled.run, status: "interrupted" }],
        turnItems: [
          { ...stalled.error, status: "interrupted" },
          {
            ...stalled.error,
            type: "run_interrupt_request",
            message: stops.get(selected)!,
            status: "completed",
          },
        ],
      });
      yield* flow.finishTurn(selected, true, undefined, stalled.run.id);
      const recovered = thread("repro", winner!.id);
      expect(recovered).not.toEqual(selected);
      expect(projections.get(recovered)?.thread).toMatchObject({
        modelSelection: { model: "gpt-6.2-astra" },
        worktreePath: stalled.projection.thread.worktreePath,
      });
      catalog.length = 0;
      const run = Effect.fnUntraced(function* (
        key: string,
        branchId: BranchId,
        verdict: "keep" | "discard" = "keep",
        lower?: number,
      ) {
        const id = ResearchRunId.make("test-run-" + (snapshot().runs.length + 1));
        const branch = snapshot().branches.find((branch) => branch.id === branchId)!;
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* store.write("finish stubbed compute job", project.id, () => {
          store.ledger.putRun(
            {
              id,
              researchProjectId: project.id,
              branchId,
              nodeId: node(key, branchId).id,
              number: snapshot().runs.filter((run) => run.branchId === branchId).length + 1,
              change: key,
              seed: 1,
              status: "finished",
              verdict,
              integrity: lower === undefined ? "preliminary" : "trusted",
              checks: [],
              scope: branch.rung,
              trackerUrls: [],
              createdAt: now,
              endedAt: now,
              gpuHours: 0,
              llmUsd: 0,
            },
            branch.spec!.specHash,
          );
          (
            [
              { runId: id, name: "score", value: key === "repro" ? 1 : 2, split: "holdout" },
              { runId: id, name: "baseline", value: 1, split: "holdout" },
              { runId: id, name: "dumb_baseline", value: 1, split: "holdout" },
              { runId: id, name: "tiny_batch_loss", value: 2, step: 0 },
              { runId: id, name: "tiny_batch_loss", value: 1, step: 1 },
              { runId: id, name: "loss", value: 1, split: "train" },
            ] as const
          ).forEach((metric) => store.ledger.addMetric(metric));
          if (lower !== undefined)
            store.db
              .prepare("INSERT INTO research_rungs VALUES(?,?,?,?,?,0)")
              .run(id, project.id, branchId, branch.rung, lower);
        });
        if (key === "repro" && branchId === loser!.id) {
          const completed = store.ledger.run(project.id, id)!;
          const jobId = JobId.make("offline");
          store.ledger.putRun({
            ...completed,
            jobId,
            verdict: "checks-failed",
            integrity: "rejected",
          });
          const job = {
            id: jobId,
            backendId: BackendId.make("cpu"),
            runId: id,
            state: "succeeded",
            nodes: [],
          } as const;
          store.ledger.putJob(project.id, { ...job, collectionStatus: "failed" });
          store.db.prepare("INSERT INTO research_collection_holds VALUES(?,2,NULL)").run(id);
          yield* finish(thread(key, branchId));
          yield* flow.follow;
          expect(node(key, branchId).status).toBe("running");
          expect(snapshot().branches.find((b) => b.id === branchId)?.status).toBe("running");
          store.ledger.putJob(project.id, { ...job, collectionStatus: "collected" });
          store.ledger.putRun({ ...completed, jobId });
          store.db.prepare("DELETE FROM research_collection_holds WHERE run=?").run(id);
          yield* flow.follow;
          expect(node(key, branchId).status).toBe("done");
        } else yield* finish(thread(key, branchId));
        return id;
      });
      for (const branch of [loser!, winner!]) {
        expect(node("experiment", branch.id)?.status).not.toBe("running");
        yield* run("repro", branch.id);
        expect(node("preflight", branch.id).status).toBe("running");
        yield* run("preflight", branch.id);
      }
      yield* store.setKillRule(project.id, loser!.id, "minGain=0.25");
      yield* run("experiment", loser!.id, "discard", 0.1);
      expect(snapshot().branches.find((branch) => branch.id === loser!.id)?.status).toBe("pruned");
      expect(store.ledger.decisionsJsonl(project.id)).toContain("gain below threshold");
      expect(node("analyze").status).toBe("pending");
      expect(node("prove").status).toBe("skipped");
      yield* store.write("exhaust branch cap in uncapped mode", project.id, () => {
        const current = snapshot();
        const branch = current.branches.find(({ id }) => id === winner!.id)!;
        store.ledger.putProject({ ...current.project, uncappedCompute: true });
        store.ledger.putBranch({ ...branch, spentGpuHours: branch.budgetGpuHours + 1 });
      });
      const evidence = yield* run("experiment", winner!.id);
      expect(node("analyze").status).toBe("pending");
      expect(node("experiment", winner!.id).status).toBe("running");
      yield* store.write("restore branch spend fixture", project.id, () => {
        const branch = snapshot().branches.find(({ id }) => id === winner!.id)!;
        store.ledger.putBranch({ ...branch, spentGpuHours: winner!.spentGpuHours });
      });
      yield* run("experiment", winner!.id, "discard");
      expect(settled).toEqual([true, false]);
      expect(node("analyze").status).toBe("running");
      yield* finish(thread("analyze"));
      expect(snapshot().stageArtifacts).toContainEqual(
        expect.objectContaining({
          kind: "comparison",
          output: expect.arrayContaining([
            expect.objectContaining({ branchId: loser!.id, status: "pruned" }),
          ]),
        }),
      );
      const agent = Context.get(ctx, Agent.ResearchAgentService);
      const finding = yield* agent.finding(thread("merge"), {
        label: "Signal",
        claim: "The score improved.",
        scope: "toy",
        caveats: [],
        evidenceRunIds: [evidence],
        preliminary: true,
      });
      yield* flow.finding(finding.id, "rejected").pipe(Effect.flip);
      yield* finish(thread("merge"));
      const critique = Effect.fnUntraced(function* () {
        expect(initialMessages.get(thread("review"))).toContain("research_finding_evidence");
        expect(initialMessages.get(thread("review"))).not.toContain("research_snapshot");
        expect(
          (yield* agent.findingEvidence(thread("review"), finding.id)).runs[0]?.logs?.text,
        ).toBe("checked run log");
        yield* agent.critique(thread("review"), finding.id, [
          { attack: "Leakage", response: "Split checked", landed: false },
        ]);
        yield* finish(thread("review"));
      });
      yield* critique();
      const report = Context.get(ctx, Report.ResearchReportService);
      expect(yield* report.isPublishable(project.id)).toBe(false);
      expect(node("report").status).toBe("pending");
      expect(node("report").startedAt).toBeUndefined();
      expect(snapshot().sessions?.some((s) => s.nodeId === node("report").id)).toBe(false);
      yield* flow.finding(finding.id, "sent-back", "Revise the experiment with another run.");
      expect(node("experiment", winner!.id).status).toBe("running");
      const evidenceRevision = yield* run("experiment", winner!.id);
      yield* finish(thread("analyze"));
      yield* finish(thread("merge"));
      yield* critique();
      expect(snapshot().findings.find(({ id }) => id === finding.id)?.evidenceRunIds).toContain(
        evidenceRevision,
      );
      const other = { ...snapshot().findings[0]!, id: FindingId.make("other") };
      store.ledger.putFinding(other);
      yield* flow.finding(finding.id, "approved");
      expect(node("report").status).toBe("pending");
      yield* flow.finding(other.id, "rejected");
      expect(node("report").status).toBe("running");
      yield* flow.finding(finding.id, "sent-back").pipe(Effect.flip);
      yield* flow.finding(finding.id, "rejected").pipe(Effect.flip);
      expect(yield* report.isPublishable(project.id)).toBe(true);
      const narrative =
        "Retained observation. ".repeat(250) + "Final score {{metric:" + evidence + ":score}}.";
      yield* finish(thread("report"), undefined, 1, narrative);
      expect(node("report").status).toBe("done");
      const html = yield* report.html(project.id);
      expect(html).toContain(`Final score <a`);
      expect(html).toContain("New &lt;split&gt;");
      expect(html).toContain('href="https://example.org/split"');
      expect(html).toContain(`data-run-id="${evidence}" data-metric-name="score">2</a>`);
      const fork = yield* flow.branch(winner!.id, "fork", "New variant");
      expect(fork).toMatchObject({ parentBranchId: winner!.id, budgetGpuHours: 1 });
      expect(snapshot().branches.find(({ id }) => id === winner!.id)?.budgetGpuHours).toBe(1);
      expect(node("repro", fork.id).status).toBe("running");
      yield* flow.branch(fork.id, "prune", "Stop this follow-up");
      expect(store.ledger.decisionsJsonl(project.id)).toContain("Stop this follow-up");

      const recheck = {
        ...snapshot().findings.find((f) => f.id === finding.id)!,
        id: FindingId.make("recheck"),
        status: "critic-passed" as const,
      };
      store.ledger.putFinding(recheck);
      yield* flow.finding(recheck.id, "sent-back");
      yield* flow.branch(winner!.id, "prune", "Stop this revision");
      expect(snapshot().findings.find(({ id }) => id === recheck.id)?.status).toBe("critic-passed");
      yield* flow.finding(recheck.id, "sent-back").pipe(Effect.flip);
      yield* flow.finding(recheck.id, "rejected");
      expect(yield* report.isPublishable(project.id)).toBe(true);

      const startProof = Effect.fnUntraced(function* () {
        const proof = yield* start("prove");
        const proofSnapshot = () => store.snapshot(proof.id);
        const proofNode = (key: string) =>
          proofSnapshot().nodes.find(({ key: candidate }) => candidate === key)!;
        const proofThread = (key: string) =>
          ThreadId.make(
            String(
              store.db
                .prepare("SELECT thread FROM research_sessions WHERE node=?")
                .get(proofNode(key).id)?.thread,
            ),
          );
        yield* finish(proof.threadId!, {
          experiments: [],
          informalTheorems: [{ name: "trivial", assumptions: [], conclusion: "True holds" }],
        });
        yield* finish(proofThread("formalize"), {
          claims: [
            { name: "trivial", statement: "True", backTranslation: "The truth proposition holds." },
          ],
        });
        const leanGate = proofSnapshot().gates.find(({ kind }) => kind === "lean-statement")!;
        expect(leanGate.body).toContain("The truth proposition holds.");
        expect(proofNode("prove").status).toBe("pending");
        yield* flow.answer(leanGate.id, { optionIds: [], note: "Needs work" }).pipe(Effect.flip);
        yield* flow.answer(leanGate.id, { optionIds: ["proceed"] });
        expect(proofNode("prove").status).toBe("running");
        return { proofNode, proofThread, proofSnapshot };
      });
      const interrupted = yield* startProof();
      yield* flow.finishTurn(interrupted.proofThread("prove"), true);
      expect(interrupted.proofNode("prove").status).toBe("failed");
      expect(interrupted.proofNode("review").status).toBe("pruned");
      const { proofNode, proofThread, proofSnapshot } = yield* startProof();
      yield* finish(proofThread("prove"), { claims: [{ name: "trivial", proof: "True.intro" }] });
      expect(proofSnapshot().leanClaims).toMatchObject([{ name: "trivial", status: "proven" }]);
      expect(proofNode("review").status).toBe("running");

      const missing = yield* start();
      yield* finish(missing.threadId!);
      expect(store.snapshot(missing.id).nodes.find(({ key }) => key === "search")?.status).toBe(
        "failed",
      );
      const noPapers = yield* start();
      yield* finish(noPapers.threadId!, { queries: ["empty one", "empty two"] });
      expect(store.snapshot(noPapers.id).nodes.find(({ key }) => key === "search")?.status).toBe(
        "failed",
      );
      expect(store.snapshot(noPapers.id).stageArtifacts).toEqual([]);
      const uncited = yield* start();
      yield* finish(uncited.threadId!, { queries });
      const uncitedSurvey = store.snapshot(uncited.id).nodes.find(({ key }) => key === "survey")!;
      yield* finish(
        ThreadId.make(
          String(
            store.db
              .prepare("SELECT thread FROM research_sessions WHERE node=?")
              .get(uncitedSurvey.id)?.thread,
          ),
        ),
        survey,
      );
      expect(
        store.snapshot(uncited.id).nodes.find(({ id }) => id === uncitedSurvey.id)?.status,
      ).toBe("failed");
      const unsupported = yield* start("reproduce");
      yield* finish(unsupported.threadId!, {
        experiments: [plannerDraft("goal", { ...cpuSpec, resources: { gpus: 1, hours: 0.02 } })],
        informalTheorems: [],
      });
      expect(store.snapshot(unsupported.id).nodes.find(({ key }) => key === "plan")?.status).toBe(
        "failed",
      );
      expect(store.snapshot(unsupported.id).stageArtifacts).toEqual([]);
      expect(store.snapshot(unsupported.id).branches[0]?.status).toBe("pruned");
      const invalidPlan = yield* start("reproduce");
      const badRule = {
        experiments: [plannerDraft("goal", { ...cpuSpec, stopRule: "stop eventually" })],
        informalTheorems: [],
      };
      yield* finish(invalidPlan.threadId!, badRule);
      const badPlan = () => store.snapshot(invalidPlan.id).nodes.find((n) => n.key === "plan");
      expect(badPlan()).toMatchObject({
        status: "running",
        summary: expect.stringContaining("minGain"),
      });
      expect(store.snapshot(invalidPlan.id).stageArtifacts).toEqual([]);
      yield* finish(invalidPlan.threadId!, badRule, 2);
      expect(badPlan()?.status).toBe("failed");
      const rejected = yield* start("reproduce");
      rejectFollowup = true;
      yield* finish(rejected.threadId!, badRule);
      expect(store.snapshot(rejected.id).nodes.find((n) => n.key === "plan")).toMatchObject({
        status: "failed",
        summary: expect.stringContaining("shorten"),
      });
      const sentCount = followups.length;
      yield* flow.retryPending();
      expect(followups).toHaveLength(sentCount);
      rejectFollowup = false;
      const paperRequest = {
        goal: "Reproduce the main result",
        workflow: "reproduce",
        approvalMode: "autonomous",
        budget: project.budget,
      } as const;
      const beforeLookup = projectIndex;
      yield* flow.startProject({ ...paperRequest, arxivId: "1706.03762v9" }).pipe(Effect.flip);
      expect(projectIndex).toBe(beforeLookup);
      const noReproduction = yield* flow.startProject({ ...paperRequest, arxivId: "1706.03762v7" });
      expect(initialMessages.get(noReproduction.threadId!)).toContain(
        "https://arxiv.org/abs/1706.03762v7",
      );
      expect(store.snapshot(noReproduction.id).literature).toMatchObject([
        { id: "arxiv:1706.03762v7", title: "Attention Is All You Need" },
      ]);
      yield* finish(noReproduction.threadId!, badRule);
      yield* finish(
        noReproduction.threadId!,
        {
          experiments: [plannerDraft("goal", cpuSpec)],
          informalTheorems: [],
        },
        2,
      );
      const repro = store
        .snapshot(noReproduction.id)
        .sessions?.find(
          ({ nodeId }) =>
            nodeId ===
            store.snapshot(noReproduction.id).nodes.find(({ key }) => key === "repro")?.id,
        );
      const reproduction = store.snapshot(noReproduction.id).branches[0]!;
      expect(reproduction.spec?.priorWork).toMatchObject([{ paperId: "arxiv:1706.03762v7" }]);
      const forked = yield* flow.branch(reproduction.id, "fork");
      expect(store.snapshot(noReproduction.id).nodes).toContainEqual(
        expect.objectContaining({ branchId: forked.id, key: "repro", status: "running" }),
      );
      yield* flow.branch(forked.id, "prune");
      yield* finish(repro!.threadId);
      expect(store.snapshot(noReproduction.id).branches[0]?.status).toBe("pruned");
      expect(store.snapshot(noReproduction.id).nodes.find((n) => n.key === "repro")?.status).toBe(
        "pruned",
      );
      expect(store.ledger.decisionsJsonl(noReproduction.id)).toContain("No passing run for repro");
      const source =
        "name: first\nnodes:\n  search: {agent: scout}\n  future: {agent: surveyor, needs: [search]}\n";
      const custom = yield* flow.startProject({
        workflow: "custom",
        workflowSource: source,
        title: "custom search",
        goal: "🧪".repeat(65_000) + "!",
        approvalMode: "autonomous",
        budget: project.budget,
      });
      const bounded = initialMessages.get(custom.threadId!)!;
      expect(bounded.length).toBeLessThanOrEqual(100_000);
      expect(bounded).toContain("Research context truncated");
      expect(bounded.isWellFormed()).toBe(true);
      expect(custom.workflow).toBe("custom");
      expect(store.snapshot(custom.id)).toMatchObject({
        workflowYaml: source,
        nodes: [
          { key: "search", status: "running" },
          { key: "future", status: "pending" },
        ],
      });
      const rewired = source.replace("surveyor, needs: [search]", "scout");
      yield* flow
        .updateWorkflow(custom.id, source.replace("agent: scout", "agent: scout, mode: fanout"))
        .pipe(Effect.flip);
      yield* flow.updateWorkflow(custom.id, rewired);
      expect(store.snapshot(custom.id).nodes.find((n) => n.key === "future")).toMatchObject({
        agent: "scout",
        status: "running",
        parentIds: [],
      });
      yield* finish(custom.threadId!, { queries });
      const revised = rewired + "  next: {agent: scout, needs: [search]}\n";
      yield* flow.updateWorkflow(custom.id, revised);
      expect(store.snapshot(custom.id).nodes).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: "next", status: "running" })]),
      );
      const removed = rewired.replace("search:", "other:");
      expect(
        (yield* flow.updateWorkflow(custom.id, removed).pipe(Effect.flip)).operation,
      ).toContain("started node search");
      expect(
        (yield* flow
          .updateWorkflow(
            custom.id,
            source.replace("agent: scout", "agent: scout, needs: [search]"),
          )
          .pipe(Effect.flip)).operation,
      ).toContain("cycle");
      expect(store.snapshot(custom.id).workflowYaml).toBe(revised);
    }).pipe(Effect.scoped, Effect.provide(testConfig)),
);
