import { it, expect } from "@effect/vitest";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The Promise-based backend fixture writes returned artifacts.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BranchId,
  JobId,
  ProjectId,
  ResearchProjectId,
  type ExperimentSpec,
} from "@t3tools/contracts";
import { ComputeBackend, execute, type Job, type Status } from "@t3tools/research-backends";
import { vi } from "vite-plus/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../config.ts";
import * as Compute from "./ResearchComputeService.ts";
import * as Ledger from "./ResearchLedgerService.ts";

const config = ServerConfig.layerTest(".", { prefix: "research-compute-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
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
  const ctx = yield* Layer.build(Compute.layer.pipe(Layer.provideMerge(Ledger.layer)));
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
  return { compute, store, project, branch, t3Project, fs, path };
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

it.effect(
  "cancels held jobs within their project and applies the configured Gate 2 threshold",
  () =>
    Effect.gen(function* () {
      const { compute, store, project, branch, t3Project } = yield* fixture(true);
      yield* compute.setSpendSettings(t3Project, { riskGpuHours: 0.5 });
      const id = yield* compute.submit(project, branch, ".", spec, 7, "test");
      expect(store.snapshot(project).gates).toHaveLength(1);
      expect(yield* compute.jobLogs(project, id)).toEqual({ text: "", truncated: false });
      const other = ResearchProjectId.make("other-project");
      yield* Effect.flip(compute.jobLogs(other, id));
      yield* Effect.flip(compute.cancelJob(other, id));
      expect(store.snapshot(project).runs[0]?.status).toBe("queued");
      yield* compute.cancelJob(project, id);
      expect(store.snapshot(project).runs[0]?.status).toBe("cancelled");
      expect(store.snapshot(project).gates[0]?.status).toBe("skipped");
    }).pipe(Effect.scoped, Effect.provide(config)),
);

it.live("rejects a working-tree evaluation file that differs from the pinned Git blob", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, fs, path } = yield* fixture(true);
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
    const error = yield* Effect.flip(
      compute.submit(
        project,
        branch,
        root,
        { ...spec, lockedEval: { path: "eval.py", commit } },
        7,
        "modified eval",
      ),
    );
    expect(error.message).toContain("locked evaluation file differs");
    expect(store.snapshot(project).runs).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(config)),
);

it.effect("collects the final attempt and accounts for retries, LLM usage and global stop", () =>
  Effect.gen(function* () {
    const { compute, store, project, branch, t3Project, path } = yield* fixture(true);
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
    const id = yield* compute.submit(project, branch, ".", spec, 7, "paid below threshold");
    expect(store.snapshot(project).gates).toHaveLength(0);
    const live = yield* compute.jobLogs(project, id);
    expect(live).toMatchObject({ truncated: true });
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
    expect(yield* compute.jobLogs(project, id)).toEqual(live);
    expect(
      (yield* Effect.flip(compute.submit(project, branch, ".", spec, 7, "over cap"))).message,
    ).toContain("weekly project LLM spend cap");
    yield* TestClock.adjust("8 days");
    const active = yield* compute.submit(project, branch, ".", spec, 7, "active");
    expect(yield* compute.setStopped(true)).toEqual({ stopped: true });
    expect(store.snapshot(project).runs.find((run) => run.id === active)?.status).toBe("cancelled");
    expect(
      (yield* Effect.flip(compute.submit(project, branch, ".", spec, 7, "stopped"))).message,
    ).toContain("global kill switch");
    expect(yield* compute.setStopped(false)).toEqual({ stopped: false });
  }).pipe(Effect.scoped, Effect.provide(config)),
);
