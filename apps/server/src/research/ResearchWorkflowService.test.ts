import { ModelRouter } from "@t3tools/research-agents/modelRouter";
import { createLiteratureSearch } from "@t3tools/research-agents/literature";
import { ComputeBackend, parseConfig, execute } from "@t3tools/research-backends";
import { it, expect } from "@effect/vitest";
import {
  BranchId,
  EventId,
  GateId,
  JobId,
  MessageId,
  BackendId,
  ProjectId,
  ResearchRunId,
  RunId,
  ThreadId,
  WorkflowNodeId,
  ResearchOperationError,
  type ApplicationProjectEvent,
  type ExperimentSpec,
  type OrchestrationV2Run,
  type ResearchActivity,
} from "@t3tools/contracts";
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
import { HttpRouter, HttpServer } from "effect/http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerConfig } from "../config.ts";
import { emptyProjection } from "../orchestration-v2/ProjectionStore.ts";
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
import * as Http from "./http.ts";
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
  Layer.provideMerge(NodeServices.layer),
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

it.effect("backfills and follows T3 projects, then activates each draft once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-lifecycle-" });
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
              preemptible: false,
              gpusTotal: 0,
              usdPerGpuHour: 0,
            },
            workRoot: "/research-test/jobs",
            maxConcurrent: 1,
            spendCapUsd: 0,
          },
        ],
      }),
    );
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
      Layer.provideMerge(Compute.layer),
      Layer.provide(Layer.succeedContext(ledgerContext)),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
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
      operation: "parse research workflow",
    });
    expect(store.snapshot(draft.id).branches).toEqual([]);
    yield* fs.writeFileString(override, "name: research\nnodes:\n  plan: { agent: planner }\n");
    const [first, second] = yield* Effect.all(
      [flow.activateProject(draft.id, " Question "), flow.activateProject(draft.id, "Question")],
      { concurrency: "unbounded" },
    );
    expect(first.id).toBe(second.id);
    expect(first.goal).toBe("Question");
    expect(store.snapshot(draft.id).branches).toHaveLength(1);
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
    expect(store.snapshot(legacy.id).nodes.find((node) => node.key === "preflight")?.status).toBe(
      "pending",
    );
    const restarted = Context.get(yield* Layer.build(services), Workflow.ResearchWorkflowService);
    expect(store.snapshot(legacy.id).branches[0]?.paused).toBe(true);
    yield* restarted.retryPending();
    expect(launches).toHaveLength(launchCount);
    yield* restarted.setLoopPaused(loop.id, false);
    yield* restarted.setLoopPaused(loop.id, false);
    expect(launches).toHaveLength(launchCount + 1);
    const preflight = store.snapshot(legacy.id).nodes.find((node) => node.key === "preflight")!;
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
  "commits validated search, survey, shortlist and frozen plans on provider completion",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-stages-" });
      const projections = new Map<ThreadId, ReturnType<typeof emptyProjection>>();
      const schemas = new Map<ThreadId, Readonly<Record<string, Schema.Json>>>();
      const requests: string[] = [];
      const search = createLiteratureSearch({
        sources: ["semanticScholar"],
        intervalMs: 0,
        retries: 0,
        fetch: async (url) => {
          requests.push(String(url));
          if (new URL(String(url)).searchParams.get("query")?.startsWith("empty"))
            return Response.json({ total: 0, data: [] });
          return Response.json({
            total: 1,
            data: [
              {
                paperId: "paper",
                title: "Matched baselines",
                authors: [],
                externalIds: { DOI: "10.1000/example" },
              },
            ],
          });
        },
      });
      let projectIndex = 0;
      const services = Workflow.layer.pipe(
        Layer.provideMerge(Ledger.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ResearchLiteratureSearch, search),
            Layer.mock(Compute.ResearchComputeService)({
              canPlan: ({ gpus }) => gpus === 0,
              authorize: () => false,
              descriptions: () => [],
              resolveGate: () => {},
              cancelBranch: () => {},
            }),
            Layer.mock(ThreadManagementService)({
              getThreadRecords: (id) => Effect.succeed(projections.get(id)!),
              sendToThread: (input) =>
                Effect.sync(() => {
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
                }),
            }),
            Layer.mock(OrchestrationEventStore)({}),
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
                      worktreePath: root,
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
      const start = (workflow: "research" | "reproduce" = "research") =>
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
      ) {
        if (value !== undefined) {
          expect((yield* checkOutput(schemas.get(threadId)!, JSON.stringify(value)))._tag).toBe(
            "Success",
          );
        }
        const projection = projections.get(threadId)!;
        const run = providerRun(projection.thread, ordinal, value);
        projections.set(threadId, { ...projection, runs: [...projection.runs, run] });
        yield* flow.finishTurn(threadId, false, undefined, run.id);
      });
      const project = yield* start();
      const snapshot = () => store.snapshot(project.id);
      const node = (key: string) => snapshot().nodes.find((candidate) => candidate.key === key)!;
      const thread = (key: string) =>
        ThreadId.make(
          String(
            store.db.prepare("SELECT thread FROM research_sessions WHERE node=?").get(node(key).id)
              ?.thread,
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
                  { paperId: paper.id, overlap: 0.1, evidence: "Different split" },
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
      yield* flow.answer(gate.id, { optionIds: ["one", "two", "three"] });
      expect(snapshot().gates.find(({ id }) => id === gate.id)?.answer?.optionIds).toEqual([
        "one",
        "two",
        "three",
      ]);
      yield* finish(thread("plan"), {
        experiments: [
          plannerDraft("one", cpuSpec, 1),
          plannerDraft("two", { ...cpuSpec, resources: { gpus: 0, hours: 0.01 } }),
          plannerDraft("three", cpuSpec),
        ],
        informalTheorems: [],
      });
      expect(node("plan").status).toBe("done");
      const specs = readFrozenSpecs(snapshot(), node("plan").id);
      expect(specs.map(({ ideaId }) => ideaId)).toEqual(["two", "three", "one"]);
      expect(specs[0]?.spec).toMatchObject({
        specHash: expect.any(String),
        frozenAt: expect.any(String),
        stopRule: cpuSpec.stopRule,
        splitId: "holdout",
      });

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
    }).pipe(Effect.scoped, Effect.provide(testConfig)),
);

it.live(
  "records both SDK hillclimb jobs, checks their evidence, and renders their linked results",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-e2e-" });
      const workspace = path.join(root, "workspace");
      yield* fs.makeDirectory(workspace);
      const sdk = path.fromFileUrl(
        new URL("../../../../python/mulagent/src/mulagent", import.meta.url),
      );
      yield* fs.copy(yield* sdk, path.join(workspace, "mulagent"));
      yield* fs.writeFileString(
        path.join(workspace, "trial.py"),
        `import os
import mulagent
import urllib.error
import urllib.request
url = os.environ["MULAGENT_LEDGER_URL"] + "/api/research/runs/" + os.environ["MULAGENT_RUN_ID"] + "/metrics"
try:
    urllib.request.urlopen(urllib.request.Request(url, data=b'{}', headers={"Authorization":"Bearer invalid"}))
except urllib.error.HTTPError as error:
    assert error.code == 401
else:
    raise RuntimeError("Unexpected SDK authentication success")
seed = int(os.environ["MULAGENT_SEED"])
with mulagent.init(sinks=[]) as run:
    run.log_params({"trainIds":["train-1"], "testIds":["test-1"]})
    run.log_metric("baseline", 1, split="holdout")
    run.log_metric("loss", 3, step=0, split="train")
    run.log_metric("loss", 2, step=1, split="train")
    run.log_metric("score", seed + 10, split="holdout")
`,
      );
      const git = (...args: string[]) =>
        Effect.promise(() => execute("git", ["-C", workspace, ...args]));
      yield* git("init", "--quiet");
      yield* git("add", "trial.py");
      yield* git(
        "-c",
        "user.name=Research",
        "-c",
        "user.email=research@localhost",
        "commit",
        "--no-gpg-sign",
        "-qm",
        "Pin evaluation",
      );
      const revision = (yield* git("rev-parse", "HEAD")).trim();
      const net = yield* Layer.build(NodeHttpServer.layerTest);
      const server = Context.get(net, HttpServer.HttpServer);
      if (server.address._tag === "UnixPathAddress") throw Error("Expected TCP listener");
      const config = yield* ServerConfig;
      yield* fs.writeFileString(
        path.join(config.stateDir, "research-backends.yaml"),
        JSON.stringify({
          backends: [
            {
              description: {
                id: "local",
                label: "CPU",
                kind: "local",
                gpusTotal: 0,
                healthy: true,
                preemptible: false,
                usdPerGpuHour: 0,
              },
              workRoot: path.join(root, "jobs"),
              maxConcurrent: 2,
              spendCapUsd: 0,
            },
          ],
        }),
      );
      const backend = new ComputeBackend(
        parseConfig(
          yield* fs.readFileString(path.join(config.stateDir, "research-backends.yaml")),
        )[0]!,
      );
      const projections = new Map<ThreadId, ReturnType<typeof emptyProjection>>();
      const services = Layer.mergeAll(Agent.layer, Workflow.layer, Report.layer).pipe(
        Layer.provideMerge(Compute.layer),
        Layer.provideMerge(Ledger.layer),
        Layer.provide(Layer.succeed(ServerConfig, { ...config, port: server.address.port })),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagementService)({
              getThreadRecords: (id) => Effect.succeed(projections.get(id)!),
            }),
            Layer.mock(OrchestrationEventStore)({}),
            Layer.mock(ProjectStoreV2)({
              get: () =>
                Effect.succeedSome(projectRow("t3-project", workspace, "Test local hillclimb")),
            }),
            Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: root,
              createNamedProject: () =>
                Effect.succeed({
                  projectId: ProjectId.make("t3-project"),
                  workspaceRoot: workspace,
                }),
            }),
            Layer.mock(ThreadLaunchService)({
              launch: (i) =>
                Effect.gen(function* () {
                  const t = i.threadId!,
                    at = yield* DateTime.now;
                  const projection = emptyProjection({
                    id: EventId.make(t),
                    threadId: t,
                    type: "thread.created",
                    occurredAt: at,
                    payload: {
                      id: t,
                      createdBy: i.createdBy,
                      creationSource: i.creationSource,
                      projectId: i.projectId,
                      title: i.title,
                      providerInstanceId: i.modelSelection.instanceId,
                      modelSelection: i.modelSelection,
                      runtimeMode: i.runtimeMode,
                      interactionMode: i.interactionMode,
                      branch: "trial",
                      worktreePath: workspace,
                      activeProviderThreadId: null,
                      lineage: {
                        parentThreadId: null,
                        relationshipToParent: null,
                        rootThreadId: t,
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
                  projections.set(t, projection);
                  return {
                    threadId: t,
                    projection: {
                      ...projection,
                      thread: { ...projection.thread, branch: null, worktreePath: null },
                    },
                    resumed: false,
                  };
                }),
            }),
          ),
        ),
      );
      const ctx = yield* Layer.build(services);
      yield* Layer.build(
        HttpRouter.serve(Http.layer, { disableListenLog: true }).pipe(
          Layer.provide(Layer.succeedContext(Context.merge(net, ctx))),
        ),
      );
      const flow = Context.get(ctx, Workflow.ResearchWorkflowService),
        store = Context.get(ctx, Ledger.ResearchLedgerService),
        agent = Context.get(ctx, Agent.ResearchAgentService);
      const p = yield* flow.startProject({
        goal: "Test local hillclimb",
        workflow: "hillclimb",
        approvalMode: "autonomous",
        budget: { usd: 0, gpuHours: 0, llmUsdPerWeek: 0 },
      });
      expect(projections.get(p.threadId!)?.thread).toMatchObject({
        providerInstanceId: "codex",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-6.2-astra",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
        runtimeMode: "full-access",
      });
      const projection = projections.get(p.threadId!)!;
      const plan = providerRun(projection.thread, 1, {
        experiments: [
          plannerDraft("goal", {
            ...cpuSpec,
            baseline: 1,
            seeds: [1, 2],
            lockedEval: { path: "trial.py", commit: revision },
          }),
        ],
        informalTheorems: [],
      });
      projections.set(p.threadId!, { ...projection, runs: [plan] });
      yield* flow.finishTurn(p.threadId!, false, undefined, plan.id);
      const preflight = store.db
        .prepare("SELECT thread FROM research_sessions WHERE project=? ORDER BY rowid DESC LIMIT 1")
        .get(p.id)!;
      yield* flow.finishTurn(ThreadId.make(String(preflight.thread)), false);
      const branch = store.snapshot(p.id).branches[0]!;
      expect(projections.get(branch.threadId!)?.thread).toMatchObject({
        providerInstanceId: "antigravity",
        modelSelection: {
          instanceId: "antigravity",
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        },
        runtimeMode: "full-access",
      });
      const spec = branch.spec!;
      const ids: ResearchRunId[] = [];
      for (const seed of spec.seeds) {
        const id = yield* agent.submit(branch.threadId!, { spec, seed, change: "seed " + seed });
        ids.push(id);
        const job = store.snapshot(p.id).runs.find((r) => r.id === id)!.jobId!;
        yield* Stream.fromAsyncIterable(
          backend.logs(job, { follow: true }),
          () => new ResearchOperationError({ operation: "read test job output" }),
        ).pipe(Stream.runDrain);
        yield* Context.get(ctx, Compute.ResearchComputeService).tick();
      }
      yield* flow.finishTurn(branch.threadId!, false);
      const snapshot = store.snapshot(p.id);
      expect(snapshot.nodes.find((n) => n.key === "review")?.status).toBe("running");
      expect(snapshot.jobs.map((j) => j.runId)).toEqual(ids);
      expect(snapshot.runs.map((r) => [r.id, r.verdict, r.integrity])).toEqual(
        ids.map((id) => [id, "keep", "preliminary"]),
      );
      expect(
        snapshot.metrics.filter((m) => m.name === "score").map((m) => [m.runId, m.value]),
      ).toEqual([
        [ids[0], 11],
        [ids[1], 12],
      ]);
      expect(store.ledger.bestMetric(p.id, branch.id, "score", "holdout", true)).toMatchObject({
        runId: ids[1],
        value: 12,
      });
      const html = yield* Context.get(ctx, Report.ResearchReportService).html(p.id);
      for (const [i, id] of ids.entries()) {
        expect(html).toContain(`data-run-id="${id}" data-metric-name="score">${11 + i}</a>`);
      }
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(".", { prefix: "research-state-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
      Effect.scoped,
    ),
);
