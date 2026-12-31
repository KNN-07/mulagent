import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BackendId,
  BranchId,
  FindingId,
  JobId,
  ResearchRunId,
  WorkflowNodeId,
} from "@t3tools/contracts/research";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import * as Ledger from "./ResearchLedgerService.ts";
import { makeActivityQuery } from "./activity.ts";

const layer = Ledger.layer.pipe(
  Layer.provide(ServerConfig.layerTest(".", { prefix: "research-activity-" })),
  Layer.provide(NodeServices.layer),
);

it.effect("preserves terminal branch and workflow outcomes on threads without sessions", () =>
  Effect.gen(function* () {
    const { ledger, db } = yield* Ledger.ResearchLedgerService;
    const project = ledger.ensureProject(
      ProjectId.make("experiment"),
      "Experiment",
      "2026-01-01T00:00:00.000Z",
    ).project;
    const root = ThreadId.make("root");
    const thread = ThreadId.make("branch");
    ledger.putProject({ ...project, threadId: root });
    db.prepare("INSERT INTO research_project_visibility VALUES(?,0)").run(project.id);
    const query = makeActivityQuery(db);
    const statuses = () => query({ threadIds: [root, thread] }, 0).threads.map((row) => row.status);
    const branch = {
      id: BranchId.make("branch"),
      researchProjectId: project.id,
      threadId: thread,
      label: "A",
      title: "Experiment",
      kind: "experiment",
      rung: "toy",
      budgetGpuHours: 1,
      spentGpuHours: 0,
    } as const;
    for (const status of ["failed", "pruned", "skipped"] as const) {
      ledger.putBranch({ ...branch, status });
      expect(statuses()).toEqual([status, status]);
    }
    const node = {
      id: WorkflowNodeId.make("search"),
      researchProjectId: project.id,
      key: "search",
      kind: "search",
      title: "Search",
      parentIds: [],
    } as const;
    for (const status of ["pruned", "skipped"] as const) {
      ledger.putBranch({ ...branch, status });
      ledger.putNode({ ...node, status });
      expect(statuses()).toEqual([status, status]);
    }
    ledger.putBranch({ ...branch, status: "promoted" });
    ledger.putNode({ ...node, status: "failed" });
    expect(statuses()).toEqual(["done", "failed"]);
    ledger.putNode({ ...node, id: WorkflowNodeId.make("retry"), status: "done" });
    expect(statuses()).toEqual(["done", "done"]);

    ledger.putBranch({ ...branch, status: "failed" });
    expect(statuses()).toEqual(["failed", "failed"]);
    ledger.putNode({ ...node, id: WorkflowNodeId.make("retry"), status: "running" });
    expect(statuses()).toEqual(["failed", "running"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a winning project done when another branch was pruned and formalize skipped", () =>
  Effect.gen(function* () {
    const { ledger, db } = yield* Ledger.ResearchLedgerService;
    const project = ledger.ensureProject(
      ProjectId.make("mixed"),
      "Mixed",
      "2026-01-01T00:00:00.000Z",
    ).project;
    const root = ThreadId.make("root");
    ledger.putProject({ ...project, threadId: root });
    db.prepare("INSERT INTO research_project_visibility VALUES(?,0)").run(project.id);
    const query = makeActivityQuery(db);
    const status = () => query({ threadIds: [root] }, 0).threads[0]?.status;
    const winner = {
      id: BranchId.make("winner"),
      researchProjectId: project.id,
      label: "A",
      title: "Experiment",
      kind: "experiment",
      rung: "toy",
      budgetGpuHours: 1,
      spentGpuHours: 0,
      status: "promoted",
    } as const;
    const loser = { ...winner, id: BranchId.make("loser"), status: "pruned" } as const;
    ledger.putBranch(winner);
    ledger.putBranch(loser);
    const node = {
      id: WorkflowNodeId.make("formalize"),
      researchProjectId: project.id,
      key: "formalize",
      kind: "custom",
      title: "Formalize",
      parentIds: [],
      status: "skipped",
    } as const;
    ledger.putNode(node);
    expect(status()).toBe("done");
    const first = {
      ...node,
      id: WorkflowNodeId.make("first"),
      key: "trial",
      branchId: loser.id,
      status: "failed",
    } as const;
    ledger.putNode(first);
    ledger.putNode({
      ...first,
      id: WorkflowNodeId.make("second"),
      branchId: winner.id,
      status: "done",
    });
    expect(status()).toBe("failed");
    ledger.putNode({ ...first, id: WorkflowNodeId.make("replacement"), status: "done" });
    expect(status()).toBe("done");
  }).pipe(Effect.provide(layer)),
);

it.effect("projects session time and fleet spend and persists review choices", () =>
  Effect.gen(function* () {
    const store = yield* Ledger.ResearchLedgerService;
    const at = "2026-01-01T10:00:00.000Z";
    const projectId = ProjectId.make("project");
    const project = store.ledger.ensureProject(projectId, "Project", at).project;
    const branchId = BranchId.make("branch");
    const nodeId = WorkflowNodeId.make("node");
    const threadId = ThreadId.make("thread");
    const backendId = BackendId.make("gpu");
    const runId = ResearchRunId.make("run");
    yield* store.write("seed activity", project.id, () => {
      store.db.prepare("INSERT INTO research_project_visibility VALUES(?,0)").run(project.id);
      const branch = {
        researchProjectId: project.id,
        id: branchId,
        label: "A",
        title: "Experiment",
        kind: "experiment",
        status: "running",
        rung: "toy",
        budgetGpuHours: 6,
        spentGpuHours: 2,
      } as const;
      store.ledger.putBranch(branch);
      const spec = store.ledger.putSpec(
        project.id,
        branchId,
        {
          hypothesis: "Test the effect",
          metric: "score",
          higherIsBetter: true,
          seeds: [1],
          editable: [],
          command: "test",
          resources: { gpus: 1, hours: 2 },
          stopRule: "Original stop condition",
        },
        at,
      );
      store.ledger.putBranch({ ...branch, spec });
      store.ledger.putNode({
        researchProjectId: project.id,
        id: nodeId,
        branchId,
        key: "experiment",
        kind: "experiment",
        parentIds: [],
        status: "running",
        title: "Experiment",
        startedAt: at,
      });
      store.db
        .prepare(
          "INSERT INTO research_sessions(node,project,thread,workspace,launched,started_at) VALUES(?,?,?,?,1,?)",
        )
        .run(nodeId, project.id, threadId, "/branch", at);
      store.ledger.putRun(
        {
          id: runId,
          researchProjectId: project.id,
          branchId,
          nodeId,
          backendId,
          number: 1,
          change: "Run",
          status: "finished",
          verdict: "keep",
          integrity: "trusted",
          checks: [],
          trackerUrls: [],
          createdAt: at,
          gpuHours: 2,
          llmUsd: 3,
          computeUsd: 4,
        },
        spec.specHash,
      );
      store.ledger.recordCompletedRunSpend(store.ledger.snapshot(project.id).runs[0]!);
      store.ledger.putJob(project.id, {
        id: JobId.make("job"),
        runId,
        backendId,
        state: "running",
        nodes: [],
      });
      store.ledger.putFinding({
        id: FindingId.make("broken"),
        researchProjectId: project.id,
        label: "Claim for review",
        claim: "The effect holds",
        scope: "toy",
        status: "critic-broken",
        evidenceRunIds: [runId],
        critic: [],
        caveats: [],
      });
    });

    const activity = makeActivityQuery(store.db);
    const now = Date.parse(at) + 3_600_000;
    expect(activity({ threadIds: [], view: "fleet" }, now).fleet).toEqual({
      sessions: [
        {
          id: "finding:broken",
          projectId,
          title: "Claim for review",
          group: "ready-review",
          findingId: "broken",
        },
        { id: "node:node", projectId, title: "Experiment", group: "running", branchId },
      ],
      runs: 1,
      gpusInUse: 1,
      firstRunAt: at,
      llmUsd: 3,
      computeUsd: 4,
      unpricedGpuHours: [],
    });
    expect(activity({ threadIds: [], view: "log" }, now).recentRuns?.[0]?.status).toBe("finished");
    expect(activity({ threadIds: [threadId] }, now).threads[0]?.workStartedAt).toBeUndefined();
    expect(
      activity({ threadIds: [threadId], includeWorked: true }, now).threads[0]?.workStartedAt,
    ).toBe(at);
    expect(store.snapshot(project.id).sessions).toEqual([
      { nodeId, threadId, startedAt: at, workspace: "/branch" },
    ]);

    yield* store.write("score the first run and add an unscored one", project.id, () => {
      const run = store.ledger.snapshot(project.id).runs[0]!;
      store.ledger.addMetric({ runId, name: "score", value: 0.7, step: 1, split: "holdout" });
      store.ledger.putRun({ ...run, id: ResearchRunId.make("eval"), number: 2 });
    });
    expect(activity({ threadIds: [threadId] }, now).threads[0]).toMatchObject({
      runNumber: 1,
      metric: { runId, value: 0.7 },
    });

    yield* store.setKillRule(project.id, branchId, "minGain=0.5");
    yield* store.setCodeRelease(project.id, "withhold");
    expect(store.snapshot(project.id).branches[0]?.killRule).toBe("minGain=0.5");
    expect(store.ledger.runSpec(runId)?.stopRule).toBe("Original stop condition");
    yield* store.setKillRule(project.id, branchId, null);
    expect(store.snapshot(project.id).branches[0]?.killRule).toBeUndefined();
    expect(store.snapshot(project.id).project.codeRelease).toBe("withhold");
    yield* store.setCodeRelease(project.id, null);
    expect(store.snapshot(project.id).project.codeRelease).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);
