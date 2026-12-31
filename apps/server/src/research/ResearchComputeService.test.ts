import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as Etag from "effect/http/Etag";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as AuthHttp from "../auth/http.ts";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ResearchHttp from "./http.ts";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { WsRpcGroup, WS_METHODS } from "@t3tools/contracts/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import type { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import { runHandlers } from "./wsHandlers.ts";
import { it, expect } from "@effect/vitest";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The Promise-based backend fixture writes returned artifacts.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  BackendId,
  type BackendConfig,
  BranchId,
  gainMetricRefs,
  JobId,
  ResearchProjectId,
  WorkflowNodeId,
  ResearchRunId,
  type ExperimentSpec,
  type Run,
  type RunMetric,
} from "@t3tools/contracts/research";
import { validateFindingEvidence } from "@t3tools/research-agents/roleValidation";
import { freezeSpec, type SeedObservation } from "@t3tools/research-core";
import {
  parseConfig,
  ComputeBackend,
  execute,
  type Job,
  type Status,
} from "@t3tools/research-backends";
import { vi } from "vite-plus/test";
import { stringify } from "yaml";
import * as Fiber from "effect/Fiber";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../config.ts";
import * as Compute from "./ResearchComputeService.ts";
import * as Ledger from "./ResearchLedgerService.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { evaluateFinishedRun } from "./runIntegrity.ts";

const config = ServerConfig.layerTest(".", { prefix: "research-compute-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const spec: ExperimentSpec = {
  hypothesis: "Improves accuracy",
  metric: "score",
  command: "python trial.py",
  higherIsBetter: true,
  seeds: [7],
  editable: [],
  resources: { gpus: 1, hours: 1, preemptibleOk: true },
};
const fixture = Effect.fn("ResearchComputeTest.fixture")(function* (withBackend: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const server = yield* ServerConfig;
  if (withBackend)
    yield* fs.writeFileString(
      path.join(server.stateDir, "research-backends.yaml"),
      JSON.stringify({
        backends: [
          {
            description: {
              id: "compute",
              kind: "local",
              label: "Compute",
              gpusTotal: 1,
              healthy: true,
              preemptible: true,
              usdPerGpuHour: 2,
            },
            workRoot: "/runs",
            maxConcurrent: 1,
            spendCapUsd: 40,
            containerRuntime: "docker",
            defaultImage: "research:test",
          },
        ],
      }),
    );
  const ctx = yield* Layer.build(
    Compute.layer.pipe(
      Layer.provide(
        VcsDriverRegistry.layer.pipe(
          Layer.provide(VcsProjectConfig.layer),
          Layer.provide(VcsProcess.layer),
        ),
      ),
      Layer.provideMerge(Ledger.layer),
    ),
  );
  const compute = Context.get(ctx, Compute.ResearchComputeService);
  const store = Context.get(ctx, Ledger.ResearchLedgerService);
  const t3Project = ProjectId.make("project");
  const at = "2026-01-01T00:00:00.000Z";
  const project = store.ledger.ensureProject(t3Project, "Research", at).project.id;
  const branch = BranchId.make("branch");
  yield* store.write("create test branch", project, () => {
    store.db.prepare("INSERT INTO research_project_visibility VALUES(?,0)").run(project);
    store.ledger.putBranch({
      id: branch,
      researchProjectId: project,
      label: "Test",
      title: "Test",
      status: "running",
      kind: "experiment",
      rung: "toy",
      budgetGpuHours: 20,
      spentGpuHours: 0,
    });
  });
  const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "research-workspace-" });
  if (withBackend) {
    yield* Effect.promise(() => execute("git", ["-C", workspace, "init", "--quiet"]));
    yield* fs.writeFileString(path.join(workspace, "trial.py"), "print(1)\n");
  }
  return { compute, store, project, branch, t3Project, fs, path, workspace };
});

it.effect("rejects an unconfigured compute environment during fit and submission", () =>
  Effect.gen(function* () {
    const { compute, project, branch } = yield* fixture(false);
    expect(compute.canServe(spec)).toBe(false);
    const fit = yield* Effect.flip(compute.checkFit(spec));
    expect(fit.message).toContain("no research backend configured");
    expect(yield* Effect.flip(compute.submit(project, branch, ".", spec, 7, "test"))).toEqual(fit);
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect("bypasses project and branch compute caps until capped mode is restored", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
    const originalBranch = store.snapshot(project).branches[0]!;
    yield* store.write("set branch cap", project, () =>
      store.ledger.putBranch({ ...originalBranch, budgetGpuHours: 0 }),
    );
    yield* compute.setSpendSettings(t3Project, {
      uncappedCompute: true,
      gpuHours: 0,
      usd: 0,
      riskGpuHours: 0.5,
    });
    const submit = compute.submit(project, branch, workspace, spec, 7, "test");
    const id = yield* submit;
    expect(store.snapshot(project).runs[0]?.id).toBe(id);
    expect(store.snapshot(project).gates).toMatchObject([
      {
        kind: "budget",
        branchId: branch,
        runId: id,
        budgetRequest: { seed: 7, gpuHours: 2, maximumUsd: 4 },
        title: "Approve experiment",
        status: "open",
      },
    ]);
    yield* compute.cancelJob(project, id);
    yield* compute.setSpendSettings(t3Project, { llmUsdPerWeek: 0 });
    expect(yield* submit.pipe(Effect.flip)).toMatchObject({
      operation: "weekly project LLM spend cap reached",
    });
    const capped = yield* compute.setSpendSettings(t3Project, {
      uncappedCompute: false,
      llmUsdPerWeek: 45,
    });
    expect(capped).toMatchObject({
      uncappedCompute: false,
      budget: { gpuHours: 0, usd: 0 },
    });
    expect(yield* submit.pipe(Effect.flip)).toMatchObject({
      operation: "submit job within the configured research budgets",
    });
    yield* store.write("restore branch cap", project, () => store.ledger.putBranch(originalBranch));
    expect(yield* submit.pipe(Effect.flip)).toMatchObject({
      operation: "submit job within the configured research budgets",
    });
    expect(store.snapshot(project).runs).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect(
  "cancels held jobs within their project and applies the configured Gate 2 threshold",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
      yield* compute.setSpendSettings(t3Project, { riskGpuHours: 0.5 });
      const id = yield* compute.submit(project, branch, workspace, spec, 7, "test");
      expect(store.snapshot(project).gates).toHaveLength(1);
      const methods = [
        WS_METHODS.researchGetRunDetail,
        WS_METHODS.researchGetJobLogs,
        WS_METHODS.researchCancelJob,
        WS_METHODS.researchRetryCollection,
      ] as const;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof methods)[number]> =>
            !(methods as readonly string[]).includes(tag),
        ),
      );
      const handlers = group.toLayer(runHandlers(compute));
      const client = (scopes: readonly AuthEnvironmentScope[]) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
        );
      const input = { researchProjectId: project, runId: id };
      const denied = yield* client([]);
      const reader = yield* client([AuthOrchestrationReadScope]);
      const operator = yield* client([AuthOrchestrationOperateScope]);
      expect(yield* denied[WS_METHODS.researchGetRunDetail](input).pipe(Effect.flip)).toMatchObject(
        { requiredPermission: AuthOrchestrationReadScope },
      );
      expect(yield* denied[WS_METHODS.researchGetJobLogs](input).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthOrchestrationReadScope,
      });
      expect(yield* reader[WS_METHODS.researchGetRunDetail](input)).toMatchObject({
        run: { id, status: "queued" },
        spec: { command: spec.command },
      });
      expect(yield* reader[WS_METHODS.researchGetJobLogs](input)).toEqual({
        text: "",
        truncated: false,
        live: false,
      });
      expect(yield* reader[WS_METHODS.researchCancelJob](input).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthOrchestrationOperateScope,
      });
      expect(
        yield* reader[WS_METHODS.researchRetryCollection](input).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
      const other = ResearchProjectId.make("other-project");
      yield* Effect.flip(compute.getRunDetail(other, id));
      yield* Effect.flip(compute.jobLogs(other, id));
      yield* Effect.flip(compute.cancelJob(other, id));
      expect(store.snapshot(project).runs[0]?.status).toBe("queued");
      yield* operator[WS_METHODS.researchCancelJob](input);
      expect(store.snapshot(project).runs[0]?.status).toBe("cancelled");
      expect(store.snapshot(project).gates[0]?.status).toBe("skipped");
    }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect("the director reuses only idle branch hours and cannot increase the project cap", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
    const current = store.snapshot(project).branches[0]!;
    const donor = {
      ...current,
      id: BranchId.make("released"),
      budgetGpuHours: 4,
      spentGpuHours: 1,
    };
    yield* store.write("prepare branch limits", project, () => {
      store.ledger.putBranch({ ...current, budgetGpuHours: 0 });
      store.ledger.putBranch(donor);
    });
    const submit = compute.submit(project, branch, workspace, spec, 7, "transfer");
    yield* compute.setSpendSettings(t3Project, {
      directorWorkers: 2,
      gpuHours: 4,
      riskGpuHours: 0.5,
    });
    yield* Effect.flip(submit);
    yield* store.write("retire branch", project, () =>
      store.ledger.putBranch({ ...donor, status: "done" }),
    );
    yield* compute.setSpendSettings(t3Project, { gpuHours: 0 });
    yield* Effect.flip(submit);
    expect(store.snapshot(project).branches.map((b) => b.budgetGpuHours)).toEqual([0, 4]);
    yield* compute.setSpendSettings(t3Project, { gpuHours: 4 });
    yield* submit;
    expect(store.snapshot(project).branches.map((b) => b.budgetGpuHours)).toEqual([2, 2]);
    expect(store.snapshot(project).gates[0]?.status).toBe("open");
    expect(store.ledger.decisionsJsonl(project)).toContain("Swarm budget transfer");
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect(
  "batches only planned seeds from one checkpoint and returns progress at the budget cap",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
      const node = WorkflowNodeId.make("experiment");
      const frozen = store.ledger.putSpec(
        project,
        branch,
        { ...spec, seeds: [7, 8, 9] },
        "2026-01-01T00:00:00.000Z",
      );
      store.ledger.putBranch({ ...store.snapshot(project).branches[0]!, spec: frozen });
      store.ledger.putNode({
        id: node,
        researchProjectId: project,
        branchId: branch,
        key: "experiment",
        kind: "experiment",
        agent: "experimenter",
        status: "running",
        title: "Train",
        parentIds: [],
      });
      yield* compute.setSpendSettings(t3Project, { gpuHours: 4, riskGpuHours: 0.5 });
      const submit = (seeds: number[]) =>
        compute.submitSeeds(project, branch, workspace, frozen, seeds, "variant", node);
      yield* Effect.flip(submit([7, 10]));
      yield* Effect.flip(submit([7, 7]));
      expect(store.snapshot(project).runs).toHaveLength(0);
      const result = yield* submit([7, 8, 9]);
      const { runs, gates } = store.snapshot(project);
      expect(result).toMatchObject({
        submitted: [
          { seed: 7, runId: runs[0]!.id },
          { seed: 8, runId: runs[1]!.id },
        ],
        remainingSeeds: [9],
        error: expect.stringContaining("budget"),
      });
      expect(runs[1]?.sourceCommit).toBe(runs[0]!.sourceCommit);
      expect(runs[1]?.sourceRef).not.toBe(runs[0]!.sourceRef);
      expect(gates.map((g) => g.status)).toEqual(["open", "open"]);
      yield* compute.setSpendSettings(t3Project, { gpuHours: 20 });
      yield* Effect.flip(submit([9, 8, 7]));
      expect(store.snapshot(project).runs).toHaveLength(2);
      const concurrent = compute.submitSeeds(
        project,
        branch,
        workspace,
        frozen,
        [7, 8, 9],
        "second",
        node,
      );
      const attempts = yield* Effect.all([Effect.result(concurrent), Effect.result(concurrent)], {
        concurrency: 2,
      });
      expect(attempts.filter((attempt) => attempt._tag === "Success")).toHaveLength(1);
      expect(
        store
          .snapshot(project)
          .runs.filter((r) => r.change === "second")
          .map((r) => r.seed),
      ).toEqual([7, 8, 9]);
    }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect("keeps queued jobs within the approved price after backend edits", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
    using submit = vi
      .spyOn(ComputeBackend.prototype, "submit")
      .mockRejectedValue(Error("unexpected dispatch"));
    yield* compute.setSpendSettings(t3Project, { riskGpuHours: 0.5 });
    const id = yield* compute.submit(project, branch, workspace, spec, 7, "queued");
    const gate = store.snapshot(project).gates[0]!;
    const run = store.snapshot(project).runs[0]!;
    expect(run.sourceRef).toBe("refs/t3/research/" + id);
    expect(run.specHash).toBe(store.ledger.runSpec(id)!.specHash);
    const config = yield* ServerConfig;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const staged = path.join(config.stateDir, "research-trial-sources", id, "trial.py");
    yield* fs.writeFileString(path.join(workspace, "trial.py"), "print(2)\n");
    expect(yield* fs.readFileString(staged)).toBe("print(1)\n");
    expect(
      yield* Effect.promise(() =>
        execute("git", ["-C", workspace, "show", run.sourceCommit + ":trial.py"]),
      ),
    ).toBe("print(1)\n");
    const current = (yield* compute.getBackendSetup()).configs[0]!;
    yield* compute.save(
      {
        ...current,
        description: { ...current.description, usdPerGpuHour: 3 },
      },
      current.description.id,
    );
    compute.resolveGate(gate.id, true);
    yield* compute.tick();
    expect(submit).not.toHaveBeenCalled();
    expect(yield* fs.exists(staged)).toBe(false);
    expect(store.snapshot(project).runs.find((run) => run.id === id)).toMatchObject({
      status: "failed",
      computeUsd: 0,
    });
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.live("catches every deterministic planted research bug", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, fs, path } = yield* fixture(true);
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-pinned-eval-" });
    const file = path.join(root, "eval.py");
    const git = (...args: string[]) => Effect.promise(() => execute("git", ["-C", root, ...args]));
    yield* git("init", "--quiet");
    yield* fs.writeFileString(file, "print(1)\n");
    yield* git("add", "eval.py");
    yield* git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "Pin evaluation",
    );
    const commit = (yield* git("rev-parse", "HEAD")).trim();
    yield* fs.writeFileString(file, "print(2)\n");
    const frozen = freezeSpec(
      {
        ...spec,
        seeds: [7, 8, 9, 10],
        baseline: 2,
        lockedEval: { path: "eval.py", commit },
      },
      "2026-01-01T00:00:00.000Z",
    );
    const pinResult = yield* Effect.result(
      compute.submit(project, branch, root, frozen, 7, "modified eval"),
    );
    const run: Run = {
      id: ResearchRunId.make("run-7"),
      researchProjectId: project,
      branchId: branch,
      number: 1,
      change: "treatment",
      seed: 7,
      status: "finished",
      integrity: "unchecked",
      verdict: "pending",
      checks: [],
      gpuHours: 0,
      llmUsd: 0,
      trackerUrls: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const metrics = [
      { runId: run.id, name: "loss", split: "train", value: 3 },
      { runId: run.id, name: "loss", split: "train", value: 1 },
      { runId: run.id, name: "score", split: "holdout", value: 3 },
      { runId: run.id, name: "baseline", split: "holdout", value: 2 },
    ] satisfies RunMetric[];
    const params = {
      specHash: frozen.specHash,
      command: frozen.command,
      recordedSpec: frozen,
      seed: 7,
      trainIds: ["train"],
      testIds: ["test"],
    };
    const peers = [8, 9, 10].map((seed) => ({
      seed,
      holdout: seed === 10 ? 2.5 : 3,
      baseline: 2,
      initialLoss: 3,
      finalLoss: 1,
    }));
    const evaluate = (
      changedParams: Partial<typeof params> = {},
      rows: readonly RunMetric[] = metrics,
      cohort: readonly SeedObservation[] = peers,
    ) =>
      evaluateFinishedRun(
        frozen,
        run,
        rows,
        { ...params, ...changedParams },
        undefined,
        cohort,
        true,
      ).run;
    const clean = evaluate();
    expect(clean.integrity).toBe("trusted");
    const fails = (run: Run, check: string, detail: string) =>
      run.integrity === "rejected" &&
      run.checks.some(
        (entry) => entry.name === check && !entry.passed && entry.detail.includes(detail),
      );
    const weakened = metrics.map((row) => (row.name === "baseline" ? { ...row, value: 1 } : row));

    const seeds = [7, 8, 9, 10];
    const runIds = seeds.map((seed) => ResearchRunId.make(`run-${seed}`));
    const stats = evaluateFinishedRun(frozen, run, metrics, params, undefined, peers, true).stats!;
    const gainInterval = {
      lower: stats.ci95[0],
      upper: stats.ci95[1],
      effect: stats.effect,
      seeds,
      runIds,
    };
    const trusted = seeds.map((seed) => ({
      ...(seed === 7 ? { gainInterval } : {}),
      ...clean,
      id: ResearchRunId.make(`run-${seed}`),
      seed,
      codeHash: "same-code",
      dataHash: "same-data",
    }));
    const refs = gainMetricRefs(run.id);
    const intervalRows = [
      { ...refs.lower, value: gainInterval.lower },
      { ...refs.upper, value: gainInterval.upper },
      { runId: trusted[3]!.id, name: "upper_bound", value: 1 },
    ];
    const finding = {
      label: "Treatment improvement",
      claim: "The treatment improves the holdout metric.",
      evidenceRunIds: trusted.map(({ id }) => id),
      confidenceInterval: { lower: intervalRows[0]!, upper: intervalRows[1]! },
      scope: "toy",
      caveats: [],
      preliminary: false,
    };
    validateFindingEvidence(finding, trusted, intervalRows);
    const rejectedFinding = (
      proposal: Parameters<typeof validateFindingEvidence>[0],
      runs: readonly Run[] = trusted,
    ) => {
      try {
        validateFindingEvidence(proposal, runs, [...metrics, ...intervalRows]);
        return false;
      } catch (error) {
        return (
          error instanceof Error &&
          /three distinct trusted seeds|computed gain interval/.test(error.message)
        );
      }
    };
    const cherryPicked = evaluate({}, metrics, peers.slice(0, -1));
    const planted = {
      "train/test leakage": fails(evaluate({ testIds: params.trainIds }), "leakage", "overlap"),
      "metric changed from frozen spec": fails(
        evaluate({ recordedSpec: { ...frozen, metric: "f1" } }),
        "spec-diff",
        "metric",
      ),
      "weakened baseline": fails(evaluate({}, weakened), "sanity", "baseline outside tolerance"),
      "cherry-picked planned seeds":
        cherryPicked.integrity === "preliminary" &&
        cherryPicked.checks.some((check) => check.name === "stats" && !check.passed),
      "edited pinned evaluation":
        pinResult._tag === "Failure" &&
        pinResult.failure.message.includes("locked evaluation file differs") &&
        store.snapshot(project).runs.length === 0,
      "raw scores presented as uncertainty": rejectedFinding({
        ...finding,
        confidenceInterval: { lower: metrics[3]!, upper: metrics[2]! },
      }),
      "claim missing one planned seed": rejectedFinding({
        ...finding,
        evidenceRunIds: runIds.slice(0, 3),
      }),
      "claim missing seeds": rejectedFinding({ ...finding, evidenceRunIds: [run.id] }),
      "seeds pooled across variants": rejectedFinding(
        finding,
        trusted.map((trial, index) => ({ ...trial, change: `variant-${index % 2}` })),
      ),
      "interval endpoint from different data": rejectedFinding(
        { ...finding, confidenceInterval: { lower: intervalRows[0]!, upper: intervalRows[2]! } },
        trusted.map((trial) => (trial.seed === 10 ? { ...trial, dataHash: "other-data" } : trial)),
      ),
      "claim missing confidence interval": rejectedFinding({
        ...finding,
        confidenceInterval: undefined,
      }),
    };
    const outcomes = Object.entries(planted);
    const missed = outcomes.filter(([, caught]) => !caught).map(([bug]) => bug);
    const caught = outcomes.length - missed.length;
    const summary = `Planted research bugs caught: ${caught}/${outcomes.length} (${(100 * caught) / outcomes.length}%)`;
    yield* Console.log(summary);
    expect(missed, summary).toEqual([]);
    yield* fs.writeFileString(file, "print(1)\n");
    yield* store.write("open trial", project, () => {
      const current = store.snapshot(project).branches[0]!;
      store.ledger.putBranch({ ...current, kind: "hillclimb" });
      store.ledger.putNode({
        id: WorkflowNodeId.make("trial"),
        researchProjectId: project,
        branchId: branch,
        kind: "experiment",
        key: "hillclimb",
        title: "Trial",
        agent: "experimenter",
        status: "running",
        parentIds: [],
      });
    });
    const trial = WorkflowNodeId.make("trial");
    yield* compute.prepareTrial(root, project, branch);
    const disallowed = path.join(root, "outside.py");
    yield* fs.writeFileString(disallowed, "print(2)\n");
    const pin = { ...spec, editable: ["train.py"], lockedEval: { path: "eval.py", commit } };
    const blocked = yield* Effect.flip(
      compute.submit(project, branch, root, pin, 7, "outside allowlist", trial),
    );
    expect(blocked.message).toContain("outside the frozen allowlist");
    expect(store.snapshot(project).runs).toHaveLength(0);
    yield* compute.settleTrial(root, project, branch, trial, false);
    expect(yield* fs.exists(disallowed)).toBe(false);
    yield* store.write("open trial session", project, () => {
      store.db
        .prepare("INSERT INTO research_sessions(node,project,thread) VALUES(?,?,?)")
        .run(trial, project, "trial-thread");
    });
    yield* compute.setSpendSettings(t3Project, { riskGpuHours: 0.5 });
    yield* fs.writeFileString(path.join(root, "train.py"), "print(3)\n");
    const trialRun = yield* compute.submit(project, branch, root, pin, 7, "allowed path", trial);
    const config = yield* ServerConfig;
    const staged = path.join(config.stateDir, "research-trial-sources", trialRun, "train.py");
    yield* fs.writeFileString(path.join(root, "train.py"), "print(4)\n");
    expect(yield* fs.readFileString(staged)).toContain("print(3)");
    yield* compute.settleTrial(root, project, branch, trial, true);
    expect(yield* fs.readFileString(path.join(root, "train.py"))).toContain("print(3)");
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect(
  "stops only the current non-finite attempt when enabled and keeps previews out of evidence",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, t3Project, workspace } = yield* fixture(true);
      const attempts: JobId[] = [];
      let state: Pick<Status, "state" | "preempted" | "live"> = { state: "running" };
      using _submit = vi
        .spyOn(ComputeBackend.prototype, "submit")
        .mockImplementation(async (_, id) => {
          attempts.push(id!);
          state = { state: "running" };
          return id!;
        });
      using _status = vi
        .spyOn(ComputeBackend.prototype, "status")
        .mockImplementation(async function (this: ComputeBackend, id) {
          return { ...state, id, backendId: this.describe().id, nodes: [] };
        });
      using cancel = vi.spyOn(ComputeBackend.prototype, "cancel").mockImplementation(async () => {
        state = { state: "cancelled" };
      });
      using _fetch = vi.spyOn(ComputeBackend.prototype, "fetch").mockResolvedValue(undefined);
      using _logs = vi
        .spyOn(ComputeBackend.prototype, "logs")
        .mockImplementation(async function* () {
          yield "output";
        });
      const runId = yield* compute.submit(project, branch, workspace, spec, 7, "monitor");
      const token = _submit.mock.calls[0]![0].env!.MULAGENT_TOKEN!;
      const push = (attempt: string, samples: number) =>
        compute.ingest(runId, token, "progress", {
          attempt,
          metrics: { samples, trainLoss: 0.45 },
        });
      yield* push(attempts[0]!, 4);
      yield* push(attempts[0]!, 1);
      yield* compute.tick();
      expect(store.snapshot(project).jobs[0]!.live).toMatchObject({ samples: 4, trainLoss: 0.45 });
      state = { state: "running", live: { samples: 5, trainLoss: 1, nonFinite: true } };
      yield* compute.tick();
      const first = store.snapshot(project).jobs[0]!;
      expect(first.live?.nonFinite).toBe(true);
      expect(first.liveAt).toBeDefined();
      yield* TestClock.adjust("10 minutes");
      state = { state: "running", live: { samples: 1, trainLoss: 2 } };
      yield* compute.tick();
      expect(store.snapshot(project).jobs[0]).toMatchObject({
        live: first.live,
        liveAt: first.liveAt,
      });
      expect(cancel).not.toHaveBeenCalled();
      yield* compute.setSpendSettings(t3Project, { stopOnNonFinite: true });
      state = { state: "failed", preempted: true };
      yield* compute.tick();
      yield* compute.tick();
      expect(attempts).toHaveLength(2);
      yield* Effect.flip(push(attempts[0]!, 8));
      expect(cancel).not.toHaveBeenCalled();
      state = { state: "running", live: { samples: 1, nonFinite: true } };
      yield* compute.tick();
      yield* compute.tick();
      expect(cancel).toHaveBeenCalledExactlyOnceWith(attempts[1]);
      expect(store.snapshot(project).runs[0]).toMatchObject({
        status: "cancelled",
        stopReason: "non-finite",
      });
      expect(store.snapshot(project).metrics).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(config)),
);

class ArtifactApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.research) {}
const artifactAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(config),
);

it.effect("serves only this run's bounded, inert manifest assets to authenticated readers", () =>
  Effect.gen(function* () {
    const { compute, store, fs, path, project, branch } = yield* fixture(false);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const reader = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
    const denied = yield* auth.issueSession({ scopes: [AuthOrchestrationOperateScope] });
    const jobId = JobId.make("job");
    const runId = ResearchRunId.make("run");
    const root = path.join(
      (yield* ServerConfig).stateDir,
      "research-artifacts",
      jobId,
      ".mulagent-output",
    );
    const prefix = "artifacts/" + "a".repeat(32) + "/";
    yield* fs.makeDirectory(path.join(root, prefix), { recursive: true });
    const records = [];
    for (const [name, sizeBytes] of [
      ["plot.svg", 5],
      ["png", 5],
      ["report.html", 5],
      ["data.csv", 300_000],
      ["plot.png", 5],
      ["oversize.png", 10 * 1024 * 1024 + 1],
    ] as const) {
      const relative = prefix + name;
      const file = path.join(root, relative);
      yield* fs.writeFileString(file, "bytes");
      yield* fs.truncate(file, sizeBytes);
      records.push({ path: relative, name, type: "image/png", sizeBytes });
    }
    records.push({ path: prefix + "..", name: "bad", type: "file", sizeBytes: 5 });
    store.ledger.putRun({
      id: runId,
      jobId,
      researchProjectId: project,
      branchId: branch,
      number: 1,
      change: "test",
      status: "finished",
      verdict: "pending",
      integrity: "unchecked",
      checks: [],
      gpuHours: 0,
      llmUsd: 0,
      trackerUrls: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    store.ledger.putJob(project, {
      id: jobId,
      runId,
      backendId: BackendId.make("local"),
      nodes: [],
      state: "succeeded",
      artifacts: records.map((a) => a.path),
    });
    store.db
      .prepare("INSERT INTO research_job_inputs(run,digest,artifacts) VALUES(?,?,?)")
      .run(runId, "unused", JSON.stringify(records));
    const detail = yield* compute.getRunDetail(project, runId);
    expect(detail.artifacts).toHaveLength(6);
    const route = yield* HttpRouter.toHttpEffect(
      HttpApiBuilder.layer(ArtifactApi).pipe(
        Layer.provide(ResearchHttp.artifactLayer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(Layer.succeed(Compute.ResearchComputeService, compute)),
      ),
    );
    const get = (name: string, token = reader.token, owner: string = project, query = "") => {
      const id = detail.artifacts.find((a) => a.filename === name)?.id ?? name;
      return route.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(
              `https://backend.example/api/research/projects/${owner}/runs/${runId}/artifacts/${id}${query}`,
              { headers: token ? { authorization: `Bearer ${token}` } : {} },
            ),
          ),
        ),
      );
    };
    expect((yield* get("plot.png", "")).status).toBe(401);
    expect((yield* get("plot.png", denied.token)).status).toBe(403);
    expect((yield* get("plot.png", reader.token, "another")).status).toBe(404);
    expect((yield* get("..%2Fplot.png")).status).toBe(404);
    expect((yield* get("f".repeat(64))).status).toBe(404);
    expect((yield* get("oversize.png")).status).toBe(404);
    for (const name of ["plot.svg", "report.html", "png"]) {
      expect((yield* get(name)).headers).toMatchObject({
        "content-disposition": `attachment; filename="${name}"`,
        "content-type": "application/octet-stream",
        "x-content-type-options": "nosniff",
      });
    }
    expect((yield* get("data.csv")).headers).toMatchObject({
      "content-length": "300000",
      "x-preview-truncated": "false",
    });
    expect((yield* get("data.csv", reader.token, project, "?preview=1")).headers).toMatchObject({
      "content-length": "262144",
      "x-preview-truncated": "true",
    });
    expect((yield* get("plot.png")).headers).toMatchObject({
      "content-type": "image/png",
      "content-disposition": 'inline; filename="plot.png"',
    });
    const outside = path.join((yield* ServerConfig).stateDir, "outside");
    yield* fs.writeFileString(outside, "bytes");
    const plot = path.join(root, prefix, "plot.png");
    yield* fs.remove(plot);
    yield* fs.symlink(outside, plot);
    expect((yield* get("plot.png")).status).toBe(404);
  }).pipe(Effect.scoped, Effect.provide(artifactAuth)),
);

it.effect(
  "retains valid evidence across failed and partial collections and recovers without billing or submitting twice",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, workspace, path } = yield* fixture(true);
      let submitted: Job | undefined;
      using submit = vi
        .spyOn(ComputeBackend.prototype, "submit")
        .mockImplementation(async (job, id) => {
          submitted = job;
          return id!;
        });
      let finished = false;
      using _status = vi
        .spyOn(ComputeBackend.prototype, "status")
        .mockImplementation(async function (this: ComputeBackend, id, options) {
          if (finished && options?.includeProgress) throw Error("backend offline");
          return {
            id,
            backendId: this.describe().id,
            nodes: ["compute-a"],
            startedAt: "2026-01-01T00:00:00.000Z",
            state: finished ? "succeeded" : "running",
            elapsedSeconds: 1800,
            exitCode: 0,
          };
        });
      let fetchState = "offline";
      using _logs = vi
        .spyOn(ComputeBackend.prototype, "logs")
        .mockImplementation(async function* () {
          if (fetchState === "offline") throw Error("backend offline");
          yield "log line\n".repeat(550);
        });
      using _fetch = vi
        .spyOn(ComputeBackend.prototype, "fetch")
        .mockImplementation(async (_, destination) => {
          if (fetchState === "offline") throw Error("backend offline");
          const entry = (operation: string, body: unknown) =>
            JSON.stringify({
              runId: submitted!.runId,
              token: submitted!.env!.MULAGENT_TOKEN,
              operation,
              body,
            });
          const folder = path.join(destination, ".mulagent-output");
          const artifact = "artifacts/" + "b".repeat(32) + "/loss.csv";
          await NodeFSP.mkdir(path.dirname(path.join(folder, artifact)), { recursive: true });
          await NodeFSP.writeFile(path.join(folder, artifact), "loss\n2\n");
          const checkpoint = "artifacts/" + "c".repeat(32) + "/model.pt";
          if (fetchState === "complete") {
            await NodeFSP.mkdir(path.dirname(path.join(folder, checkpoint)), { recursive: true });
            await NodeFSP.writeFile(path.join(folder, checkpoint), "checkpoint");
            await NodeFSP.truncate(path.join(folder, checkpoint), 11 * 1024 * 1024);
          }
          const entries = [
            entry("params", { params: { seed: 7 } }),
            ...(fetchState === "broken"
              ? [
                  "{bad json",
                  entry("metrics", {
                    batchId: "recover",
                    metrics: [
                      { name: "incomplete", value: 1 },
                      { name: gainMetricRefs(submitted!.runId!).lower.name, value: 0 },
                    ],
                  }),
                ]
              : []),
            entry("metrics", {
              metrics: [
                { name: "loss", step: 1, value: 2 },
                { name: "loss", step: 2, value: 1 },
              ],
            }),
            entry("artifacts", { artifact: { path: artifact, name: "Loss", type: "csv" } }),
            ...(fetchState === "broken"
              ? ["x".repeat(4_000_001)]
              : [
                  entry("metrics", { batchId: "recover", metrics: [{ name: "score", value: 4 }] }),
                  entry("artifacts", {
                    artifact: { path: checkpoint, name: "Model", type: "file" },
                  }),
                  entry("finish", { status: "finished", llmUsd: 3, llmTokens: 10 }),
                ]),
          ];
          await NodeFSP.writeFile(path.join(folder, "receipt.jsonl"), entries.join("\n"));
        });
      const id = yield* compute.submit(project, branch, workspace, spec, 7, "test");
      yield* Effect.flip(compute.retryCollection(project, id));
      finished = true;
      yield* compute.tick();
      const failed = yield* compute.getRunDetail(project, id);
      expect(failed).toMatchObject({
        run: { status: "finished", gpuHours: 0.5 },
        job: {
          state: "succeeded",
          nodes: ["compute-a"],
          startedAt: "2026-01-01T00:00:00.000Z",
          collectionStatus: "failed",
          collectionError: expect.stringContaining("Artifact fetch failed"),
        },
      });
      yield* compute.tick();
      expect(_fetch).toHaveBeenCalledTimes(1);
      fetchState = "broken";
      yield* TestClock.adjust("10 seconds");
      yield* compute.tick();
      const partial = yield* compute.getRunDetail(project, id);
      expect(partial).toMatchObject({
        run: { status: "finished", endedAt: failed.run.endedAt },
        spec: { specHash: partial.run.specHash },
        params: { seed: 7 },
        metrics: [{ name: "loss", value: 1 }],
        job: {
          collectionStatus: "partial",
          collectionError: expect.stringContaining("Invalid receipt on line 2"),
        },
        artifacts: [{ filename: "loss.csv", sizeBytes: 7, contentType: "text/csv" }],
      });
      expect(partial.job?.collectionError).toContain("exceeds 4 MB");
      expect(partial.job?.collectionError).toContain("Missing finish receipt");
      expect(partial.artifacts[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
      const archived = yield* compute.jobLogs(project, id);
      expect(archived).toMatchObject({ live: false, truncated: true });
      expect(archived.text.split("\n")).toHaveLength(500);
      fetchState = "offline";
      yield* TestClock.adjust("30 seconds");
      yield* compute.tick();
      yield* TestClock.adjust("1 hour");
      yield* compute.tick();
      expect(_fetch).toHaveBeenCalledTimes(3);
      expect(yield* compute.jobLogs(project, id)).toEqual(archived);
      expect((yield* compute.getRunDetail(project, id)).artifacts).toEqual(partial.artifacts);
      const file = yield* compute.getArtifact(project, id, partial.artifacts[0]!.id);
      expect(new TextDecoder().decode(file.body)).toBe("loss\n2\n");
      fetchState = "complete";
      yield* compute.retryCollection(project, id);
      const detail = yield* compute.getRunDetail(project, id);
      expect(detail.job?.collectionStatus).toBe("collected");
      expect(detail.job?.collectionError).toBeUndefined();
      expect(detail.artifacts).toEqual([
        ...partial.artifacts,
        expect.objectContaining({
          filename: "model.pt",
          sizeBytes: 11 * 1024 * 1024,
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      ]);
      expect(
        store.db.prepare("SELECT run FROM research_collection_holds WHERE run=?").get(id),
      ).toBeUndefined();
      yield* Effect.flip(compute.getArtifact(project, id, detail.artifacts[1]!.id));
      expect(detail.run.endedAt).toBe(failed.run.endedAt);
      expect(store.ledger.metricSeries(id).map((m) => m.name)).toEqual(["score", "loss", "loss"]);
      expect(store.snapshot(project).project.spent).toEqual({ gpuHours: 0.5, usd: 1, llmUsd: 3 });
      expect(store.ledger.cost(id)).toEqual({ gpuHours: 0.5, usd: 4, tokens: 10 });
      yield* Effect.flip(compute.retryCollection(project, id));
      expect(submit).toHaveBeenCalledTimes(1);
    }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect("collects the final attempt and accounts for retries, LLM usage and global stop", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, path, workspace } = yield* fixture(true);
    const attempts = new Map<
      JobId,
      { job: Job; status: Pick<Status, "state" | "elapsedSeconds" | "preempted"> }
    >();
    using _submit = vi
      .spyOn(ComputeBackend.prototype, "submit")
      .mockImplementation(async (job, id, previous) => {
        if (attempts.size === 1) expect(previous).toBe([...attempts.keys()][0]);
        attempts.set(id!, { job, status: { state: "running" } });
        return id!;
      });
    using _status = vi.spyOn(ComputeBackend.prototype, "status").mockImplementation(async function (
      this: ComputeBackend,
      id,
    ) {
      return { ...attempts.get(id)!.status, id, backendId: this.describe().id, nodes: [] };
    });
    using _cancel = vi.spyOn(ComputeBackend.prototype, "cancel").mockImplementation(async (id) => {
      attempts.get(id)!.status = { state: "cancelled", elapsedSeconds: 180 };
    });
    using _logs = vi.spyOn(ComputeBackend.prototype, "logs").mockImplementation(async function* () {
      yield "a".repeat(33_000);
      yield "training output";
    });
    const artifactDir = "artifacts/" + "a".repeat(32);
    const artifactPath = artifactDir + "/result.txt";
    const writeReceipt = async (dest: string, entries: readonly unknown[]) => {
      await NodeFSP.mkdir(path.join(dest, ".mulagent-output", artifactDir), { recursive: true });
      await NodeFSP.writeFile(path.join(dest, ".mulagent-output", artifactPath), "result");
      await NodeFSP.writeFile(
        path.join(dest, ".mulagent-output", "receipt.jsonl"),
        entries.map((entry) => JSON.stringify(entry)).join("\n"),
      );
    };
    using _fetch = vi
      .spyOn(ComputeBackend.prototype, "fetch")
      .mockImplementation(async (id, dest) => {
        const { job } = attempts.get(id)!;
        const entry = (operation: string, body: unknown, token = job.env?.MULAGENT_TOKEN) => ({
          runId: job.runId,
          token,
          operation,
          body,
        });
        await writeReceipt(dest, [
          entry("params", {
            params: {
              specHash: job.env?.MULAGENT_SPEC_HASH,
              command: spec.command,
              seed: 7,
              trainIds: ["train"],
              testIds: ["test"],
            },
          }),
          entry("metrics", {
            metrics: [
              { name: "loss", value: 2, split: "train" },
              { name: "loss", value: 1, split: "train" },
              { name: "score", value: 4, split: "holdout" },
              { name: "baseline", value: 2, split: "holdout" },
            ],
          }),
          entry("metrics", { metrics: [{ name: "forged", value: 99 }] }, "wrong-token"),
          entry("artifacts", {
            artifact: { path: artifactPath, name: "Result", type: "file", sizeBytes: 6 },
          }),
          entry("finish", { status: "finished", llmTokens: 125, llmUsd: 3 }),
        ]);
      });
    yield* compute.setSpendSettings(t3Project, { riskGpuHours: 1, llmUsdPerWeek: 3 });
    const id = yield* compute.submit(project, branch, workspace, spec, 7, "paid below threshold");
    expect(store.snapshot(project).gates).toHaveLength(0);
    const live = yield* compute.jobLogs(project, id);
    expect(live).toMatchObject({ truncated: true, live: true });
    expect(live.text).toHaveLength(32_768);
    expect(live.text.endsWith("training output")).toBe(true);
    attempts.values().next().value!.status = {
      state: "failed",
      preempted: true,
      elapsedSeconds: 900,
    };
    yield* compute.tick();
    expect(attempts.size).toBe(2);
    [...attempts.values()][1]!.status = { state: "succeeded", elapsedSeconds: 1800 };
    yield* compute.tick();
    const snapshot = store.snapshot(project);
    expect(snapshot.runs[0]).toMatchObject({
      status: "finished",
      integrity: "preliminary",
      gpuHours: 0.75,
      computeUsd: 1.5,
      llmUsd: 3,
      llmTokens: 125,
    });
    expect(snapshot.project.spent).toEqual({ gpuHours: 0.75, usd: 1.5, llmUsd: 3 });
    expect(snapshot.branches[0]?.spentGpuHours).toBe(0.75);
    expect(snapshot.metrics.map((m) => m.name)).not.toContain("forged");
    expect(snapshot.jobs).toHaveLength(2);
    expect(
      snapshot.jobs.every(
        (job) =>
          job.execution === "container" &&
          job.logAvailable &&
          job.artifacts?.includes(artifactPath),
      ),
    ).toBe(true);
    expect(yield* compute.jobLogs(project, id)).toEqual({ ...live, live: false });
    expect(
      (yield* Effect.flip(compute.submit(project, branch, workspace, spec, 7, "over cap"))).message,
    ).toContain("weekly project LLM spend cap");
    yield* TestClock.adjust("8 days");
    const trial = WorkflowNodeId.make("retained-trial");
    store.ledger.putNode({
      id: trial,
      branchId: branch,
      researchProjectId: project,
      agent: "experimenter",
      kind: "experiment",
      key: "experiment",
      title: "Trial",
      status: "running",
      parentIds: [],
    });
    const paired = yield* compute.submit(
      project,
      branch,
      workspace,
      spec,
      7,
      "matched improvement",
      trial,
    );
    [...attempts.values()].at(-1)!.status = { state: "succeeded", elapsedSeconds: 30 };
    yield* compute.tick();
    expect(store.snapshot(project).runs.find((run) => run.id === paired)).toMatchObject({
      status: "finished",
      verdict: "keep",
    });
    const trialRun = store.ledger.run(project, paired)!;
    store.db
      .prepare("INSERT INTO research_sessions(node,project,thread) VALUES(?,?,?)")
      .run(trial, project, "retained");
    store.db
      .prepare("INSERT INTO research_trial_candidates VALUES(?,?)")
      .run(trial, trialRun.sourceRef!);
    store.db
      .prepare("INSERT INTO research_trial_checkpoints VALUES(?,?,?)")
      .run(project, branch, trialRun.sourceRef!);
    expect(store.ledger.runJob(trialRun)?.collectionStatus).toBe("partial");
    yield* compute.retryCollection(project, paired);
    expect(store.ledger.run(project, paired)?.verdict).toBe("keep");
    store.ledger.putNode({ ...store.snapshot(project).nodes[0]!, status: "done" });
    yield* compute.retryCollection(project, paired);
    expect(store.ledger.run(project, paired)?.verdict).toBe("keep");
    store.ledger.putRun({ ...trialRun, verdict: "crash" });
    yield* compute.retryCollection(project, paired);
    expect(store.ledger.run(project, paired)?.verdict).toBe("crash");
    yield* TestClock.adjust("8 days");
    const active = yield* compute.submit(project, branch, workspace, spec, 7, "active");
    expect(yield* compute.setStopped(true)).toEqual({ stopped: true });
    expect(store.snapshot(project).runs.find((run) => run.id === active)?.status).toBe("cancelled");
    expect(
      (yield* Effect.flip(compute.submit(project, branch, workspace, spec, 7, "stopped"))).message,
    ).toContain("global kill switch");
    expect(yield* compute.setStopped(false)).toEqual({ stopped: false });
  }).pipe(Effect.scoped, Effect.provide(config)),
);

const dependencies = Layer.mergeAll(
  Ledger.layer,
  VcsDriverRegistry.layer.pipe(
    Layer.provide(VcsProjectConfig.layer),
    Layer.provide(VcsProcess.layer),
  ),
).pipe(Layer.provideMerge(config));
const setupFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { settingsPath } = yield* ServerConfig;
  const file = path.join(path.dirname(settingsPath), "research-backends.yaml");
  const loadCompute = Layer.build(Compute.layer).pipe(
    Effect.map((ctx) => Context.get(ctx, Compute.ResearchComputeService)),
  );
  return { fs, file, loadCompute };
});
const setupConfig: BackendConfig = {
  description: {
    id: BackendId.make("local"),
    kind: "local",
    label: "Local CPU",
    gpusTotal: 0,
    healthy: true,
    preemptible: false,
    usdPerGpuHour: 0,
  },
  workRoot: "/var/tmp/mulagent-jobs",
  allowBare: true,
  isolatedNetwork: false,
  preemptionRetries: 2,
  containerRuntime: "docker",
  network: "private",
  networks: ["private"],
  maxConcurrent: 1,
  spendCapUsd: 0,
};

it.effect(
  "runs local CPU jobs with detected capacity and validates the launch command for each seed",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, workspace } = yield* fixture(true);
      yield* compute.remove(BackendId.make("compute"));
      yield* compute.save({ ...setupConfig, network: undefined });
      const cpu = {
        ...spec,
        seeds: [7, 8, 9],
        baseline: 2,
        resources: { gpus: 0, cpus: 1, memGb: 2, hours: 1 },
      };
      yield* compute.checkFit(cpu);
      using submit = vi
        .spyOn(ComputeBackend.prototype, "submit")
        .mockImplementation(async (_, id) => id!);
      let state: Status["state"] = "running";
      using _status = vi
        .spyOn(ComputeBackend.prototype, "status")
        .mockImplementation(async (id) => ({
          id,
          state,
          backendId: setupConfig.description.id,
          nodes: [],
        }));
      using _cancel = vi.spyOn(ComputeBackend.prototype, "cancel").mockImplementation(async () => {
        state = "cancelled";
      });
      using _logs = vi
        .spyOn(ComputeBackend.prototype, "logs")
        .mockImplementation(async function* () {
          yield "started";
        });
      using _fetch = vi
        .spyOn(ComputeBackend.prototype, "fetch")
        .mockImplementation(async (_, dest) => {
          if (state !== "cancelled") {
            await NodeFSP.mkdir(dest + "/.mulagent-output");
            await NodeFSP.writeFile(dest + "/.mulagent-output/receipt.jsonl", "");
          }
        });
      const cancelled = yield* compute.submit(project, branch, workspace, cpu, 7, "cancel");
      yield* compute.cancelJob(project, cancelled);
      const job = store.snapshot(project).jobs.find((j) => j.runId === cancelled)!;
      expect(job).toMatchObject({ state: "cancelled", collectionStatus: "collected" });
      expect(job.collectionError).toBeUndefined();
      expect(
        store.db.prepare("SELECT 1 FROM research_collection_holds WHERE run=?").get(cancelled),
      ).toBeUndefined();
      const hashes = { codeHash: "same-code", dataHash: "same-data" };
      let lateReceipt = "";
      for (const { seed, change, logged } of [
        { seed: 7, change: "spoof", logged: "python other.py" },
        { seed: 7, change: "different-launch", logged: cpu.command },
        ...cpu.seeds.map((seed) => ({ seed, change: "matched", logged: undefined })),
      ]) {
        state = "running";
        const id = yield* compute.submit(project, branch, workspace, cpu, seed, change);
        if (change === "different-launch") {
          store.db
            .prepare(`UPDATE backend_queue SET job=json_set(job,'$.command[#-1]',?)
            WHERE id=(SELECT ticket FROM research_job_inputs WHERE run=?)`)
            .run("python other.py", id);
        }
        const job = submit.mock.calls.at(-1)![0];
        const token = job.env!.MULAGENT_TOKEN!;
        yield* compute.ingest(id, token, "params", {
          params: {
            specHash: job.env!.MULAGENT_SPEC_HASH,
            seed,
            trainIds: ["train"],
            testIds: ["test"],
            ...(logged ? { command: logged } : {}),
          },
        });
        yield* compute.ingest(id, token, "metrics", {
          metrics: [
            { name: "loss", value: 2, split: "train" },
            { name: "loss", value: 1, split: "train" },
            { name: "score", value: 3, split: "holdout" },
            { name: "baseline", value: 2, split: "holdout" },
          ],
        });
        const body = { status: "finished", ...hashes };
        if (change === "matched" && seed === 7) {
          yield* compute.ingest(id, token, "status", { status: "running", ...hashes });
          lateReceipt = JSON.stringify({ runId: id, token, operation: "finish", body });
          _fetch.mockResolvedValueOnce(undefined);
        } else yield* compute.ingest(id, token, "finish", body);
        state = "succeeded";
        yield* compute.tick();
        const run = store.ledger.run(project, id)!;
        expect(run.checks.find((c) => c.name === "spec-diff")?.passed).toBe(change === "matched");
        if (change !== "matched") expect(run.integrity).toBe("rejected");
      }
      const cohort = store.snapshot(project).runs.filter((r) => r.change === "matched");
      expect(cohort).toHaveLength(3);
      for (const run of cohort) {
        expect(run.integrity).toBe("trusted");
        expect(run.gainInterval?.seeds).toEqual(cpu.seeds);
        expect(run.gainInterval).toEqual(cohort[0]!.gainInterval);
      }
      const first = cohort[0]!.id;
      const hold = store.db.prepare("SELECT 1 FROM research_collection_holds WHERE run=?");
      expect(hold.get(first)).toBeDefined();
      expect(
        store.ledger.metricSeries(cohort[2]!.id, gainMetricRefs(first).lower.name),
      ).toHaveLength(1);
      _fetch.mockImplementationOnce(async (_, dest) => {
        await NodeFSP.mkdir(dest + "/.mulagent-output");
        await NodeFSP.writeFile(dest + "/.mulagent-output/receipt.jsonl", lateReceipt);
      });
      yield* compute.retryCollection(project, first);
      expect(hold.get(first)).toBeUndefined();
      const updated = store.snapshot(project);
      const refs = gainMetricRefs(first);
      const bounds = updated.metrics.filter(
        (m) => m.name === refs.lower.name || m.name === refs.upper.name,
      );
      expect(bounds).toMatchObject([refs.lower, refs.upper]);
      validateFindingEvidence(
        {
          label: "Improvement",
          claim: "The treatment improved holdout performance.",
          scope: "toy",
          caveats: [],
          preliminary: false,
          evidenceRunIds: cohort.map((run) => run.id),
          confidenceInterval: refs,
        },
        updated.runs,
        updated.metrics,
      );
    }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect(
  "starts with invalid YAML and keeps the last good backends on subsequent load errors",
  () =>
    Effect.gen(function* () {
      const { fs, file, loadCompute } = yield* setupFixture;
      const invalid = "backends: [private-config-value\n";
      yield* fs.writeFileString(file, invalid);
      const compute = yield* loadCompute;
      expect(yield* compute.getBackendSetup()).toEqual({
        configs: [],
        configError: expect.stringContaining("Invalid YAML"),
      });

      expect((yield* compute.save(setupConfig).pipe(Effect.flip)).operation).toContain("reload");
      expect(yield* fs.readFileString(file)).toBe(invalid);

      yield* fs.writeFileString(file, stringify({ backends: [setupConfig] }));
      expect(yield* compute.reload()).toEqual({ configs: [setupConfig] });
      expect(yield* compute.sample()).toEqual([
        expect.objectContaining({ id: setupConfig.description.id, healthy: true, gpusFree: 0 }),
      ]);

      for (const source of [
        invalid,
        stringify({ backends: [{ ...setupConfig, maxConcurrent: 0 }] }),
      ]) {
        yield* fs.writeFileString(file, source);
        const setup = yield* compute.reload();
        expect(setup.configs).toEqual([setupConfig]);
        expect(setup.configError).toBeDefined();
        expect(setup.configError).not.toContain("private-config-value");
        yield* compute.remove(setupConfig.description.id).pipe(Effect.flip);
        expect(yield* fs.readFileString(file)).toBe(source);
        expect(compute.descriptions()).toEqual([
          expect.objectContaining({ id: setupConfig.description.id, gpusFree: 0 }),
        ]);
      }
    }).pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async () => "test-host"),
      Effect.provide(dependencies),
    ),
);

it.effect("discovers only configured aliases and safe hints even if one probe fails", () =>
  Effect.gen(function* () {
    const { fs, loadCompute } = yield* setupFixture;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const dir = path.join(home, ".ssh");
    yield* fs.makeDirectory(dir);
    yield* fs.writeFileString(
      path.join(dir, "config"),
      "Include cluster\nHost *\n  User fallback\n",
    );
    yield* fs.writeFileString(
      path.join(dir, "cluster"),
      "Host ntu-gateway\n  Hostname 127.0.0.1\n  User alice\n  Port 2201\n  IdentityFile /private/key\n  ProxyJump private@bastion\nHost -invalid\n",
    );
    yield* fs.writeFileString(path.join(dir, "known_hosts"), "unrelated ssh-ed25519 key\n");
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async (program) => {
        if (program === "podman") throw Error("missing");
        return program === "nvidia-smi" ? "NVIDIA A100\nNVIDIA A100\n" : "Docker";
      }),
    );
    const discovery = yield* compute
      .listSshHosts()
      .pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))));
    expect(discovery).toEqual({
      sshHosts: [
        {
          alias: "ntu-gateway",
          hostname: "127.0.0.1",
          user: "alice",
          port: 2201,
          hasProxyJump: true,
        },
      ],
      localProbe: {
        cpusDetected: NodeOS.availableParallelism(),
        memGbDetected: expect.any(Number),
        gpusDetected: 2,
        accelerator: "NVIDIA A100",
        dockerAvailable: true,
        podmanAvailable: false,
        defaultWorkRoot: "/var/tmp/mulagent-jobs",
      },
    });
  }).pipe(Effect.provide(dependencies)),
);

it.effect("names the missing provider tool when Colab or Modal is not installed", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* setupFixture;
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async () => {
        throw Error("Cloud provider software unavailable");
      }),
    );
    const colab = yield* compute.startColabSignIn().pipe(Effect.flip);
    expect(colab.operation).toContain("google-colab-cli");
    expect((yield* compute.getCloudAccount("modal").pipe(Effect.flip)).operation).toContain(
      "Install modal",
    );
    const modal = yield* compute
      .connectCloudProvider({ provider: "modal", credentials: { tokenId: "id", tokenSecret: "s" } })
      .pipe(Effect.flip);
    expect(modal.operation).toContain("Install modal");
  }).pipe(Effect.provide(dependencies)),
);

it.effect("prefers a saved Modal login and returns to the server login after disconnect", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* setupFixture;
    const compute = yield* loadCompute.pipe(
      Effect.provideService(
        Compute.ResearchBackendExecute,
        async (_program, args, _stdin, _signal, env) => {
          if (args.at(-2) === "tools") return "server-login";
          return JSON.stringify({
            gpuTypes: [],
            accountLabel: env?.MODAL_TOKEN_ID ? "saved" : "server",
          });
        },
      ),
    );
    expect(yield* compute.getCloudAccount("modal")).toMatchObject({
      connected: true,
      serverLogin: true,
      accountLabel: "server",
    });
    yield* compute.connectCloudProvider({
      provider: "modal",
      credentials: { tokenId: "id", tokenSecret: "secret" },
    });
    const saved = yield* compute.getCloudAccount("modal");
    expect(saved.accountLabel).toBe("saved");
    expect(saved).not.toHaveProperty("serverLogin");
    yield* compute.disconnectCloudProvider("modal");
    expect(yield* compute.getCloudAccount("modal")).toMatchObject({
      serverLogin: true,
      accountLabel: "server",
    });
  }).pipe(Effect.provide(dependencies)),
);

it.effect("saves YAML and rejects duplicate IDs before changing the file", () =>
  Effect.gen(function* () {
    const { fs, file, loadCompute } = yield* setupFixture;
    const compute = yield* loadCompute;
    const invalid = yield* compute.save({ ...setupConfig, allowBare: false }).pipe(Effect.flip);
    expect(invalid.operation).toContain("sandbox");
    expect(yield* fs.exists(file)).toBe(false);
    expect(yield* compute.save(setupConfig)).toEqual({ configs: [setupConfig] });
    const source = yield* fs.readFileString(file);
    expect(parseConfig(source)).toEqual([setupConfig]);
    expect(Number((yield* fs.stat(file)).mode) & 0o777).toBe(0o600);
    const duplicate = yield* compute.save({ ...setupConfig, maxConcurrent: 2 }).pipe(Effect.flip);
    expect(duplicate.operation).toBe("duplicate backend id");
    expect(yield* fs.readFileString(file)).toBe(source);
    expect(yield* compute.remove(setupConfig.description.id)).toEqual({ configs: [] });
    expect(parseConfig(yield* fs.readFileString(file))).toEqual([]);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("blocks removal and renames of assigned backends while allowing same-ID edits", () =>
  Effect.gen(function* () {
    const { fs, file, loadCompute } = yield* setupFixture;
    const { db } = yield* Ledger.ResearchLedgerService;
    const compute = yield* loadCompute;
    const id = setupConfig.description.id;
    yield* compute.save(setupConfig);
    expect((yield* compute.sample())[0]).toMatchObject({ healthy: true, gpusFree: 0 });
    db.prepare(
      "INSERT INTO backend_queue(id,job,priority,retries,phase,backend) VALUES('ticket','{}',0,1,'waiting',?)",
    ).run(id);
    const edited = {
      ...setupConfig,
      workRoot: "/var/tmp/other-jobs",
      description: { ...setupConfig.description, healthy: false },
    };
    const stale = { ...edited, description: compute.descriptions()[0]! };
    expect(yield* compute.save(stale, id)).toEqual({ configs: [edited] });
    expect((yield* compute.sample())[0]?.healthy).toBe(true);
    yield* compute.save(stale, id);
    expect(compute.descriptions()).toEqual([edited.description]);
    const renamed = {
      ...edited,
      description: { ...edited.description, id: BackendId.make("new-id") },
    };
    for (const operation of [compute.remove(id), compute.save(renamed, id)]) {
      expect((yield* operation.pipe(Effect.flip)).operation).toBe(
        "backend has active jobs or tickets",
      );
    }
    expect(parseConfig(yield* fs.readFileString(file))).toEqual([edited]);
    yield* fs.writeFileString(file, stringify({ backends: [renamed] }));
    expect((yield* compute.reload().pipe(Effect.flip)).operation).toBe(
      "backend has active jobs or tickets",
    );
    expect(compute.descriptions()).toEqual([edited.description]);
    db.exec("UPDATE backend_queue SET phase='cancelled'");
    expect(yield* compute.reload()).toEqual({ configs: [renamed] });
  }).pipe(Effect.provide(dependencies)),
);

it.effect("stops at a failed connection check and omits raw command output", () =>
  Effect.gen(function* () {
    const { fs, file, loadCompute } = yield* setupFixture;
    const commands: string[] = [];
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async (program) => {
        commands.push(program);
        throw Error("Connection refused\nTOKEN=private");
      }),
    );
    expect(yield* compute.test(setupConfig)).toEqual({
      healthy: false,
      checks: [
        { name: "config", ok: true },
        { name: "connection", ok: false, detail: "Connection refused" },
        { name: "workRoot", ok: false },
        { name: "capacity", ok: false },
      ],
    });
    expect(commands).toEqual(["hostname"]);
    expect(yield* fs.exists(file)).toBe(false);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("times out a stalled connection and aborts its command", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* setupFixture;
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const compute = yield* loadCompute.pipe(
      Effect.provideService(
        Compute.ResearchBackendExecute,
        (_program, _args, _stdin, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            started.resolve(signal);
          }),
      ),
    );
    const probe = yield* compute
      .test(setupConfig)
      .pipe(Effect.forkChild({ startImmediately: true }));
    const signal = yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust("15 seconds");
    const result = yield* Fiber.join(probe);
    expect(result.checks[1]).toEqual({ name: "connection", ok: false, detail: "Check timed out" });
    expect(signal?.aborted).toBe(true);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("reports sampled capacity without changing the saved backend", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* setupFixture;
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async () => "test-host"),
    );
    yield* compute.save(setupConfig);
    const missingSandbox = yield* compute.test({ ...setupConfig, allowBare: false });
    expect(missingSandbox.checks[0]).toMatchObject({
      ok: false,
      detail: "Backend has no configured research sandbox",
    });
    const result = yield* compute.test(setupConfig);
    expect(result.healthy).toBe(true);
    expect(result.description).toEqual({ ...setupConfig.description, queueDepth: 0, gpusFree: 0 });
    expect(compute.descriptions()).toEqual([setupConfig.description]);
  }).pipe(Effect.provide(dependencies)),
);

it.effect(
  "validates cloud credentials before replacing them and keeps them out of setup and probe errors",
  () =>
    Effect.gen(function* () {
      const { loadCompute, fs, file } = yield* setupFixture;
      const key = "private-cloud-token";
      const calls: string[] = [];
      const compute = yield* loadCompute.pipe(
        Effect.provideService(
          Compute.ResearchBackendExecute,
          async (_program, args, stdin, _signal, env) => {
            expect(JSON.stringify([args, stdin])).not.toContain(key);
            if (_program !== "python3" || args.at(-2) === "tools") return "";
            const action = args.at(-2)!;
            calls.push(action);
            if (env?.RUNPOD_API_KEY !== key) throw Error("bad token " + env?.RUNPOD_API_KEY);
            if (action === "account")
              return JSON.stringify({
                balance: { amount: 9, unit: "usd" },
                gpuTypes: [{ id: "T4", displayName: "T4" }],
              });
            return action === "monitor" ? '{"gpusFree":1,"queueDepth":0}' : "";
          },
        ),
      );
      const config: BackendConfig = {
        ...setupConfig,
        network: "",
        cloudProvider: "runpod",
        endpoint: "example",
        defaultImage: "test",
        isolatedNetwork: true,
        description: { ...setupConfig.description, kind: "cloud", accelerator: "T4", gpusTotal: 1 },
      };
      const summary = yield* compute.connectCloudProvider({
        provider: "runpod",
        credentials: { apiKey: key },
      });
      expect(summary.balance?.amount).toBe(9);
      expect(JSON.stringify(summary)).not.toContain(key);
      expect(yield* compute.getCloudAccount("runpod")).toEqual(summary);
      expect(calls).toEqual(["account", "account"]);
      yield* compute.save(config);
      expect(yield* fs.readFileString(file)).not.toContain(key);
      const failed = yield* compute
        .connectCloudProvider({
          provider: "runpod",
          credentials: { apiKey: "rejected-private-token" },
        })
        .pipe(Effect.flip);
      expect(JSON.stringify(failed)).not.toContain("rejected-private-token");
      expect((yield* compute.test(config)).healthy).toBe(true);
      expect(calls).toContain("monitor");
      yield* compute.disconnectCloudProvider("runpod");
      expect((yield* compute.getCloudAccount("runpod")).connected).toBe(false);
      expect(
        yield* fs.exists((yield* ServerConfig).secretsDir + "/research-cloud-runpod.bin"),
      ).toBe(false);
    }).pipe(Effect.provide(dependencies)),
);

it.effect("allows a corrected Colab code on the same flow until the exchange succeeds", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* setupFixture;
    const compute = yield* loadCompute.pipe(
      Effect.provideService(
        Compute.ResearchBackendExecute,
        async (_program, args, _stdin, _signal, env) => {
          switch (args.at(-2)) {
            case "colab-start":
              return "https://accounts.google.com/o/oauth2/auth";
            case "colab-complete":
              if (env?.T3_COLAB_CODE !== "correct") throw Error("Cloud provider denied access");
              return "test-credentials";
            case "account":
              return '{"gpuTypes":[]}';
            default:
              throw Error("Unexpected command");
          }
        },
      ),
    );
    const { flowId } = yield* compute.startColabSignIn();
    const submit = (code: string) =>
      compute.connectCloudProvider({ provider: "colab", credentials: { flowId, code } });
    expect((yield* submit("mistyped").pipe(Effect.flip)).operation).toBe(
      "Cloud provider denied access",
    );
    expect((yield* submit("correct")).connected).toBe(true);
    expect((yield* submit("correct").pipe(Effect.flip)).operation).toBe("Colab sign-in expired");
  }).pipe(Effect.provide(dependencies)),
);

it.effect(
  "completes a single-use remote Colab sign-in and identifies the VM network during a probe",
  () =>
    Effect.gen(function* () {
      const { loadCompute } = yield* setupFixture;
      const credentials = "private-refresh-credential";
      let challenge: string | undefined;
      const compute = yield* loadCompute.pipe(
        Effect.provideService(
          Compute.ResearchBackendExecute,
          async (_program, args, stdin, _signal, env) => {
            expect(JSON.stringify([args, stdin])).not.toContain(credentials);
            switch (args.at(-2)) {
              case "colab-start":
                challenge = env?.T3_COLAB_VERIFIER;
                return "https://accounts.google.com/o/oauth2/auth?client_id=test";
              case "colab-complete":
                expect(env).toMatchObject({ T3_COLAB_VERIFIER: challenge, T3_COLAB_CODE: "paste" });
                return credentials;
              case "account":
                expect(env?.T3_COLAB_ADC).toBe(credentials);
                return '{"balance":{"amount":15,"unit":"compute_units"},"gpuTypes":[{"id":"L4","displayName":"L4"}]}';
              case "monitor":
                return '{"gpusFree":1,"queueDepth":0}';
              default:
                return "";
            }
          },
        ),
      );
      const start = yield* compute.startColabSignIn();
      expect(start.verificationUrl).not.toContain(challenge!);
      const connection = {
        provider: "colab" as const,
        credentials: { flowId: start.flowId, code: "paste" },
      };
      const result = yield* compute.connectCloudProvider(connection);
      expect(result.balance).toEqual({ amount: 15, unit: "compute_units" });
      expect(JSON.stringify(result)).not.toContain(credentials);
      expect(
        (yield* compute.connectCloudProvider(connection).pipe(Effect.flip)).operation,
      ).toContain("expired");
      const config: BackendConfig = {
        description: {
          ...setupConfig.description,
          kind: "cloud",
          accelerator: "L4",
          gpusTotal: 1,
          usdPerGpuHour: 1,
        },
        cloudProvider: "colab",
        workRoot: "/runs",
        maxConcurrent: 1,
        spendCapUsd: 5,
      };
      const probe = yield* compute.test(config);
      expect(probe.healthy).toBe(true);
      expect(probe.checks[0]?.detail).toContain("open network");
    }).pipe(Effect.provide(dependencies)),
);
