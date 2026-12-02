import { it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BackendId, type BackendConfig } from "@t3tools/contracts";
import { parseConfig } from "@t3tools/research-backends";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { stringify } from "yaml";
import { ServerConfig } from "../config.ts";
import * as Compute from "./ResearchComputeService.ts";
import * as Ledger from "./ResearchLedgerService.ts";

const dependencies = Ledger.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(".", { prefix: "research-compute-" })),
  Layer.provideMerge(NodeServices.layer),
);
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { settingsPath } = yield* ServerConfig;
  const file = path.join(path.dirname(settingsPath), "research-backends.yaml");
  const loadCompute = Layer.build(Compute.layer).pipe(
    Effect.map((ctx) => Context.get(ctx, Compute.ResearchComputeService)),
  );
  return { fs, file, loadCompute };
});
const config: BackendConfig = {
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
  maxConcurrent: 1,
  spendCapUsd: 0,
};

it.effect(
  "starts with invalid YAML and keeps the last good backends on subsequent load errors",
  () =>
    Effect.gen(function* () {
      const { fs, file, loadCompute } = yield* fixture;
      const invalid = "backends: [private-config-value\n";
      yield* fs.writeFileString(file, invalid);
      const compute = yield* loadCompute;
      expect(yield* compute.getBackendSetup()).toEqual({
        configs: [],
        configError: expect.stringContaining("Invalid YAML"),
      });

      yield* fs.writeFileString(file, stringify({ backends: [config] }));
      expect(yield* compute.reload()).toEqual({ configs: [config] });
      expect(yield* compute.sample()).toEqual([
        expect.objectContaining({ id: config.description.id, healthy: true, gpusFree: 0 }),
      ]);

      for (const source of [invalid, stringify({ backends: [{ ...config, maxConcurrent: 0 }] })]) {
        yield* fs.writeFileString(file, source);
        const setup = yield* compute.reload();
        expect(setup.configs).toEqual([config]);
        expect(setup.configError).toBeDefined();
        expect(setup.configError).not.toContain("private-config-value");
        expect(compute.descriptions()).toEqual([
          expect.objectContaining({ id: config.description.id, gpusFree: 0 }),
        ]);
      }
    }).pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async () => "test-host"),
      Effect.provide(dependencies),
    ),
);

it.effect("saves YAML and rejects duplicate IDs before changing the file", () =>
  Effect.gen(function* () {
    const { fs, file, loadCompute } = yield* fixture;
    const compute = yield* loadCompute;
    expect(yield* compute.save(config)).toEqual({ configs: [config] });
    const source = yield* fs.readFileString(file);
    expect(parseConfig(source)).toEqual([config]);
    const duplicate = yield* compute.save({ ...config, maxConcurrent: 2 }).pipe(Effect.flip);
    expect(duplicate.operation).toBe("duplicate backend id");
    expect(yield* fs.readFileString(file)).toBe(source);
    expect(yield* compute.remove(config.description.id)).toEqual({ configs: [] });
    expect(parseConfig(yield* fs.readFileString(file))).toEqual([]);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("blocks removal and renames of assigned backends while allowing same-ID edits", () =>
  Effect.gen(function* () {
    const { fs, file, loadCompute } = yield* fixture;
    const { db } = yield* Ledger.ResearchLedgerService;
    const compute = yield* loadCompute;
    const id = config.description.id;
    yield* compute.save(config);
    db.prepare(
      "INSERT INTO backend_queue(id,job,priority,retries,phase,backend) VALUES('ticket','{}',0,1,'waiting',?)",
    ).run(id);
    const edited = { ...config, workRoot: "/var/tmp/other-jobs" };
    expect(yield* compute.save(edited, id)).toEqual({ configs: [edited] });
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
    const { fs, file, loadCompute } = yield* fixture;
    const commands: string[] = [];
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async (program) => {
        commands.push(program);
        throw Error("Connection refused\nTOKEN=private");
      }),
    );
    expect(yield* compute.test(config)).toEqual({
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
    const { loadCompute } = yield* fixture;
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
    const probe = yield* compute.test(config).pipe(Effect.forkChild({ startImmediately: true }));
    const signal = yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust("15 seconds");
    const result = yield* Fiber.join(probe);
    expect(result.checks[1]).toEqual({ name: "connection", ok: false, detail: "Check timed out" });
    expect(signal?.aborted).toBe(true);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("reports sampled capacity without changing the saved backend", () =>
  Effect.gen(function* () {
    const { loadCompute } = yield* fixture;
    const compute = yield* loadCompute.pipe(
      Effect.provideService(Compute.ResearchBackendExecute, async () => "test-host"),
    );
    yield* compute.save(config);
    const result = yield* compute.test(config);
    expect(result.healthy).toBe(true);
    expect(result.description).toEqual({ ...config.description, queueDepth: 0, gpusFree: 0 });
    expect(compute.descriptions()).toEqual([config.description]);
  }).pipe(Effect.provide(dependencies)),
);
