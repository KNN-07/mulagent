import * as Config from "effect/Config";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The scheduler stores a digest for authenticating the SDK callback.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import { stringify, YAMLParseError } from "yaml";
import { CheckpointRef, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  GateId,
  gainMetricRefs,
  JobId,
  JobStatus,
  LiveRunMetrics,
  Run as RunSchema,
  ResearchRunId,
  ResearchProjectId,
  ResearchMetricsBody,
  ResearchParamsBody,
  ResearchArtifactsBody,
  type ResearchRunDetail,
  ResearchFinishBody,
  ResearchStatusBody,
  ResearchSpendSettings,
  type BackendCheckName,
  type BackendConfig,
  type CloudProvider,
  type CloudConnection,
  type BackendId,
  type BackendSetup,
  type BackendTestResult,
  type WorkflowNodeId,
  type BranchId,
  type Run,
  type ExperimentSpec,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { discoverConfiguredSshHosts } from "@t3tools/ssh/config";
import { canonicalJson, exceedsGpuBudget, releasedBranchHours } from "@t3tools/research-core";
import { verifyLeanTerm } from "@t3tools/research-agents/lean";
import {
  BackendConfigError,
  ClusterMonitor,
  localCapacity,
  ComputeBackend,
  Scheduler,
  parseConfig,
  validateConfig,
  canServe,
  researchExecution,
  maximumCost,
  preemptionLimit,
  execute,
  type Backend,
  type Job,
} from "@t3tools/research-backends";
import * as CloudAccounts from "./CloudAccountService.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";
import { evaluateFinishedRun, seedObservation, validEvaluationPin } from "./runIntegrity.ts";
import { makeRunFiles, manifestEntry, outputDir } from "./runFiles.ts";
import { VcsDriverRegistry } from "../vcs/VcsDriverRegistry.ts";

const decodeInputs = Schema.decodeUnknownSync(
  Schema.Struct({
    params: Schema.fromJsonString(ResearchParamsBody.fields.params),
    artifacts: Schema.fromJsonString(Schema.Array(ResearchArtifactsBody.fields.artifact)),
  }),
);
const decodeRun = Schema.decodeUnknownSync(RunSchema);
const decodeMetricsBody = Schema.decodeUnknownSync(ResearchMetricsBody);
const decodeParamsBody = Schema.decodeUnknownSync(ResearchParamsBody);
const decodeArtifactsBody = Schema.decodeUnknownSync(ResearchArtifactsBody);
const decodeArtifact = Schema.decodeUnknownOption(ResearchArtifactsBody);
const decodeSpendSettings = Schema.decodeSync(ResearchSpendSettings);
const readProgress = Schema.decodeUnknownEffect(Schema.fromJsonString(ResearchStatusBody));
const decodeLiveUpdate = Schema.decodeUnknownSync(
  Schema.Struct({ attempt: JobId, metrics: LiveRunMetrics }),
);
const readPreviousJob = Schema.decodeUnknownOption(Schema.fromJsonString(JobStatus));
const decodeStatusBody = Schema.decodeUnknownSync(ResearchStatusBody);
const decodeFinishBody = Schema.decodeUnknownSync(ResearchFinishBody);
const Receipt = Schema.Struct({
  runId: ResearchRunId,
  token: Schema.String,
  operation: Schema.String,
  body: Schema.Unknown,
});
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));

const predictionValues = Schema.Array(Schema.Union([Schema.Finite, Schema.String, Schema.Boolean]));
export const PredictionRows = Schema.Struct({
  truth: predictionValues,
  predictions: predictionValues,
  baseline: Schema.optional(predictionValues),
});
const decodePredictionRows = Schema.decodeUnknownOption(Schema.fromJsonString(PredictionRows));
const checkPinnedFile = `import hashlib, pathlib, subprocess, sys
path, oid, command = sys.argv[1:]
def verify():
    file = pathlib.Path(path)
    digest = hashlib.new("sha1" if len(oid) == 40 else "sha256")
    digest.update(("blob " + str(file.stat().st_size)).encode() + bytes(1))
    with file.open("rb") as source:
        for chunk in iter(lambda: source.read(1048576), b""):
            digest.update(chunk)
    if digest.hexdigest() != oid:
        sys.exit("Locked evaluation differs from the pinned Git blob")
verify()
status = subprocess.run(["sh", "-c", command]).returncode
verify()
sys.exit(status)
`;
const jobCommand = Effect.fn("ResearchComputeService.jobCommand")(function* (
  cwd: string,
  spec: ExperimentSpec,
) {
  const pin = spec.lockedEval;
  if (!pin) return ["sh", "-c", spec.command] satisfies Job["command"];
  if (!validEvaluationPin(pin))
    return yield* new ResearchOperationError({ operation: "invalid locked evaluation" });
  const blob = (yield* Effect.tryPromise({
    try: () =>
      execute("git", [
        "-C",
        cwd,
        "rev-parse",
        "--verify",
        "--end-of-options",
        pin.commit + ":" + pin.path,
      ]),
    catch: () => new ResearchOperationError({ operation: "resolve locked evaluation" }),
  })).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob))
    return yield* new ResearchOperationError({ operation: "resolve evaluation blob" });
  const actual = yield* Effect.tryPromise({
    try: () => execute("git", ["-C", cwd, "hash-object", "--no-filters", "--", pin.path]),
    catch: () => new ResearchOperationError({ operation: "read locked evaluation file" }),
  });
  if (actual.trim() !== blob)
    return yield* new ResearchOperationError({
      operation: "locked evaluation file differs from its Git pin",
    });
  return ["python3", "-c", checkPinnedFile, pin.path, blob, spec.command] satisfies Job["command"];
});
const digest = (token: string) => NodeCrypto.createHash("sha256").update(token).digest("hex");

export const ResearchBackendExecute = CloudAccounts.ResearchBackendExecute;

const isBackendConfigError = Schema.is(BackendConfigError);
const configDetail = (error: unknown) => {
  if (isBackendConfigError(error)) return error.message;
  if (error instanceof YAMLParseError)
    return `Invalid YAML${error.linePos ? ` on line ${error.linePos[0].line}` : ""}`;
  return "Expected a backends list with valid backend settings";
};

function validateSetup(config: BackendConfig) {
  validateConfig(config);
  if (!researchExecution(config, { gpus: 0, hours: 1 }))
    throw new BackendConfigError({ message: "Backend has no configured research sandbox" });
}

const probeFailure = (error: unknown) => {
  // Command output can contain credentials, paths, and environment values.
  const line =
    (error instanceof Error ? error.message : String(error)).slice(0, 256).split(/\r?\n/)[0] ?? "";
  if (/permission denied|forbidden|unauthorized|authentication failed/i.test(line))
    return "Permission denied";
  if (/could not resolve|name or service not known/i.test(line)) return "Host lookup failed";
  if (/connection refused/i.test(line)) return "Connection refused";
  if (/enoent|command not found|is not recognized/i.test(line)) return "Required command not found";
  return "Backend command failed";
};

const make = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const timestamp = () => DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()));
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* ResearchLedgerService.ResearchLedgerService;
  const runBackendCommand = yield* ResearchBackendExecute;
  const accounts = yield* CloudAccounts.CloudAccountService;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const directory = path.dirname(config.settingsPath);
  const file = path.join(directory, "research-backends.yaml");
  const backends: ComputeBackend[] = [];
  let setup: BackendSetup = { configs: [] };
  const createBackend = (config: BackendConfig, run = runBackendCommand) => {
    const provider = config.cloudProvider;
    return new ComputeBackend(
      config,
      run,
      provider ? async () => (await runPromise(accounts.read(provider))) ?? {} : undefined,
    );
  };
  const verifyLean = Effect.fn("ResearchComputeService.verifyLean")(function* (
    statement: string,
    term: string,
    counterexample: boolean,
  ) {
    const local = setup.configs.find(
      (config) =>
        config.description.kind === "local" &&
        !config.host &&
        config.containerRuntime &&
        config.defaultImage,
    );
    if (!local?.containerRuntime || !local.defaultImage) return;
    return yield* Effect.tryPromise({
      try: (signal) =>
        verifyLeanTerm(
          { runtime: local.containerRuntime!, image: local.defaultImage! },
          statement,
          term,
          counterexample,
          { signal },
        ),
      catch: () => new ResearchOperationError({ operation: "Verify approved Lean statement" }),
    }).pipe(Effect.orElseSucceed(() => undefined));
  });
  const monitor = new ClusterMonitor(backends);
  const scheduler = new Scheduler(backends, store.db, createBackend);
  const tickLock = yield* Semaphore.make(1);
  const callback = yield* Config.String("MULAGENT_PROGRESS_ORIGIN").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const progressOrigin = Option.getOrUndefined(
    Option.filter(
      callback,
      (value) =>
        URL.canParse(value) && value.startsWith("https://") && new URL(value).origin === value,
    ),
  );
  const updates = new Map<ResearchRunId, ReturnType<typeof decodeLiveUpdate>>();
  store.db.exec(
    `CREATE TABLE IF NOT EXISTS research_compute_stop(id INTEGER PRIMARY KEY CHECK(id=1));
     CREATE TABLE IF NOT EXISTS research_job_logs(
       job TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id), text TEXT NOT NULL, truncated INTEGER NOT NULL
     );`,
  );
  const stopped = () => !!store.db.prepare("SELECT 1 FROM research_compute_stop").get();
  const fitBackends = (spec: ExperimentSpec) =>
    backends.filter(
      (b) =>
        canServe(b.config, spec.resources) &&
        researchExecution(b.config, spec.resources) &&
        maximumCost(b.config, spec.resources) <= b.config.spendCapUsd,
    );
  const reservationFor = (spec: ExperimentSpec) => {
    const eligible = fitBackends(spec);
    const retries = (backend: ComputeBackend) => preemptionLimit(backend.config, spec.resources);
    const retryCount = Math.max(...eligible.map(retries));
    const usd = Math.max(
        ...eligible.map((b) => maximumCost(b.config, spec.resources) * (1 + retries(b))),
      ),
      jobHours = spec.resources.gpus * spec.resources.hours,
      hours = jobHours * (1 + retryCount);
    return { retryCount, usd, jobHours, hours };
  };
  const fitFailure = (spec: ExperimentSpec) => {
    if (!backends.length)
      return new ResearchOperationError({
        operation: "no research backend configured (research-backends.yaml)",
      });
    if (!fitBackends(spec).length)
      return new ResearchOperationError({
        operation: "no configured research backend fits this spec and sandbox requirements",
      });
  };
  const checkFit = Effect.fn("ResearchComputeService.checkFit")(function* (spec: ExperimentSpec) {
    const error = fitFailure(spec);
    if (error) return yield* error;
  });
  const weeklyLlmUsd = (project: ResearchProjectId) =>
    Number(
      store.db
        .prepare(`SELECT coalesce(sum(json_extract(payload,'$.llmUsd')),0) value
      FROM runs WHERE project=? AND julianday(json_extract(payload,'$.endedAt')) > julianday(?) - 7`)
        .get(project, timestamp())?.value,
    );
  const descriptions = () => backends.map((b) => b.describe());
  const probe = Effect.fn("ResearchComputeService.probe")(function* (
    program: string,
    args: readonly string[],
  ) {
    return yield* Effect.tryPromise({
      try: (signal) => runBackendCommand(program, args, undefined, signal),
      catch: (cause) =>
        new ResearchOperationError({ operation: "probe local compute capabilities", cause }),
    }).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => undefined),
    );
  });
  const listSshHosts = Effect.fn("ResearchComputeService.listSshHosts")(function* () {
    const [sshHosts, gpuNames, docker, podman] = yield* Effect.all(
      [
        discoverConfiguredSshHosts({}).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.timeout("2 seconds"),
          Effect.orElseSucceed(() => []),
        ),
        probe("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]),
        probe("docker", ["--version"]),
        probe("podman", ["--version"]),
      ],
      { concurrency: "unbounded" },
    );
    const gpus =
      gpuNames
        ?.split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean) ?? [];
    return {
      sshHosts,
      localProbe: {
        ...localCapacity,
        gpusDetected: gpus.length,
        ...(gpus[0] ? { accelerator: gpus[0].slice(0, 128) } : {}),
        dockerAvailable: docker !== undefined,
        podmanAvailable: podman !== undefined,
        defaultWorkRoot: "/var/tmp/mulagent-jobs",
      },
    };
  });
  const getBackendSetup = Effect.fn("ResearchComputeService.getBackendSetup")(function* () {
    return yield* Effect.sync(() => setup);
  });
  const listBackendHealth = Effect.fn("ResearchComputeService.listBackendHealth")(function* () {
    return yield* Effect.sync(() => ({ backends: descriptions(), configError: setup.configError }));
  });
  const prepareBackends = Effect.fn("ResearchComputeService.prepareBackends")(function* (
    configs: readonly BackendConfig[],
    refreshId?: BackendId,
  ) {
    const current = new Map(backends.map((backend) => [backend.config.description.id, backend]));
    const next = new Map(configs.map((config) => [config.description.id, config]));
    for (const [id, backend] of current) {
      const config = next.get(id);
      if (!config) {
        const activeJob = store.db
          .prepare(`SELECT 1 FROM jobs
          WHERE json_extract(payload,'$.backendId')=?
            AND json_extract(payload,'$.state') NOT IN ('succeeded','failed','cancelled') LIMIT 1`)
          .get(id);
        if (scheduler.hasOutstandingWork(id) || activeJob)
          return yield* new ResearchOperationError({
            operation: "backend has active jobs or tickets",
          });
      }
      if (!config || canonicalJson(config) !== canonicalJson(backend.config)) {
        // Tickets assigned before the config column existed still need their original adapter.
        scheduler.pinBackend(backend);
      }
    }
    return configs.map((config) => {
      const backend = current.get(config.description.id);
      return backend &&
        config.description.id !== refreshId &&
        canonicalJson(backend.config) === canonicalJson(config)
        ? backend
        : createBackend(config);
    });
  });
  const installBackends = (configs: readonly BackendConfig[], next: readonly ComputeBackend[]) => {
    backends.splice(0, backends.length, ...next);
    setup = { configs };
    return setup;
  };
  const reload = Effect.fn("ResearchComputeService.reload")(function* () {
    const read = yield* fs.exists(file).pipe(
      Effect.flatMap((exists) => (exists ? fs.readFileString(file) : Effect.undefined)),
      Effect.result,
    );
    if (read._tag === "Failure") {
      setup = { ...setup, configError: "Could not read research-backends.yaml" };
      return setup;
    }
    const parsed = yield* Effect.try({
      try: () => (read.success === undefined ? [] : parseConfig(read.success)),
      catch: configDetail,
    }).pipe(Effect.result);
    if (parsed._tag === "Failure") {
      setup = { ...setup, configError: parsed.failure };
      return setup;
    }
    const next = yield* prepareBackends(parsed.success).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          setup = { ...setup, configError: error.operation };
        }),
      ),
    );
    return installBackends(parsed.success, next);
  }, tickLock.withPermits(1));
  yield* reload().pipe(Effect.ignore);

  const persistBackends = Effect.fn("ResearchComputeService.persistBackends")(function* (
    configs: readonly BackendConfig[],
    refreshId?: BackendId,
  ) {
    if (setup.configError)
      return yield* new ResearchOperationError({
        operation: "Fix and reload research-backends.yaml before changing backends",
      });
    const next = yield* prepareBackends(configs, refreshId);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const temp = yield* fs.makeTempFileScoped({ directory, prefix: ".research-backends-" });
        // `mode` only applies on create, and makeTempFileScoped already created the file.
        yield* fs.chmod(temp, 0o600);
        yield* fs.writeFileString(temp, stringify({ backends: configs }));
        yield* fs.rename(temp, file);
      }),
    ).pipe(
      Effect.mapError(
        (cause) => new ResearchOperationError({ operation: "write backend config", cause }),
      ),
    );
    return installBackends(configs, next);
  }, Effect.uninterruptible);

  const save = Effect.fn("ResearchComputeService.save")(function* (
    config: BackendConfig,
    replaceId?: BackendId,
  ) {
    yield* Effect.try({
      try: () => (replaceId === undefined ? validateSetup(config) : validateConfig(config)),
      catch: (error) => new ResearchOperationError({ operation: configDetail(error) }),
    });
    const { configs } = setup;
    if (replaceId !== undefined && !configs.some((c) => c.description.id === replaceId))
      return yield* new ResearchOperationError({ operation: "backend not found" });
    if (
      configs.some(
        (c) => c.description.id !== replaceId && c.description.id === config.description.id,
      )
    )
      return yield* new ResearchOperationError({ operation: "duplicate backend id" });
    if (replaceId === undefined) return yield* persistBackends([...configs, config]);
    const { gpusFree: _free, queueDepth: _queue, ...description } = config.description;
    const edited = { ...config, description: { ...description, healthy: false } };
    return yield* persistBackends(
      configs.map((c) => (c.description.id === replaceId ? edited : c)),
      edited.description.id,
    );
  }, tickLock.withPermits(1));

  const remove = Effect.fn("ResearchComputeService.remove")(function* (id: BackendId) {
    const configs = setup.configs.filter((c) => c.description.id !== id);
    if (configs.length === setup.configs.length)
      return yield* new ResearchOperationError({ operation: "backend not found" });
    return yield* persistBackends(configs);
  }, tickLock.withPermits(1));

  const test = Effect.fn("ResearchComputeService.test")(function* (config: BackendConfig) {
    const checks: Array<BackendTestResult["checks"][number]> = [];
    const runCheck = <A>(check: (backend: ComputeBackend) => Promise<A>) =>
      Effect.tryPromise({
        try: (signal) =>
          check(
            createBackend(config, (program, args, stdin, _signal, env) =>
              runBackendCommand(program, args, stdin, signal, env),
            ),
          ),
        catch: probeFailure,
      }).pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () => Effect.fail("Check timed out"),
        }),
      );
    let description: BackendTestResult["description"];
    const probes: ReadonlyArray<readonly [BackendCheckName, Effect.Effect<string | void, string>]> =
      [
        [
          "config",
          Effect.try({
            try: () => {
              validateSetup(config);
              if (config.cloudProvider === "colab")
                return "Dedicated disposable VM with open network access";
            },
            catch: configDetail,
          }),
        ],
        [
          "connection",
          Effect.gen(function* () {
            if (config.description.kind === "cloud" && config.cloudProvider) {
              const account = yield* accounts
                .checkAccount(config.cloudProvider)
                .pipe(Effect.mapError((e) => e.operation));
              if (account.balance && account.balance.amount <= 0)
                return yield* Effect.fail("Cloud account balance exhausted");
              const gpu = config.description.accelerator;
              if (gpu && !account.gpuTypes.some((type) => type.id === gpu))
                return yield* Effect.fail("Unknown provider GPU type");
            }
            yield* runCheck((backend) => backend.checkConnection());
          }),
        ],
        ["workRoot", runCheck((backend) => backend.checkWorkRoot())],
        [
          "capacity",
          runCheck((backend) => new ClusterMonitor([backend]).sample()).pipe(
            Effect.flatMap(([sample]) => {
              if (!sample) return Effect.fail("No capacity sample returned");
              description = sample.description;
              return sample.error === undefined
                ? Effect.void
                : Effect.fail(probeFailure(sample.error));
            }),
          ),
        ],
      ];
    let healthy = true;
    for (const [name, check] of probes) {
      if (!healthy) {
        checks.push({ name, ok: false });
        continue;
      }
      const result = yield* check.pipe(Effect.result);
      healthy = result._tag === "Success";
      const detail = result._tag === "Success" ? result.success : result.failure;
      checks.push({ name, ok: healthy, ...(detail === undefined ? {} : { detail }) });
    }
    return {
      healthy,
      checks,
      ...(description === undefined ? {} : { description }),
    } satisfies BackendTestResult;
  });
  const lookup = (id: ResearchRunId) => {
    const row = store.db.prepare("SELECT payload FROM runs WHERE id=?").get(id);
    if (!row) throw Error("Unknown run");
    return decodeRun(JSON.parse(String(row.payload)));
  };
  const clearGainMetrics = (id: ResearchRunId) => {
    const refs = gainMetricRefs(id);
    store.db
      .prepare("DELETE FROM run_metrics WHERE run=? AND name IN (?,?)")
      .run(id, refs.lower.name, refs.upper.name);
    store.db.prepare("DELETE FROM research_rungs WHERE run=? AND applied=0").run(id);
  };
  const finish = (
    run: Run,
    body: typeof ResearchFinishBody.Type,
    params: Record<string, unknown>,
    usage: { gpuHours: number; usd: number } = { gpuHours: 0, usd: 0 },
    verifiedLockedEval = false,
  ) => {
    updates.delete(run.id);
    const spec = store.ledger.runSpec(run.id);
    if (!spec) throw Error("Missing frozen spec");
    const node =
      run.nodeId &&
      store.db
        .prepare(`SELECT json_extract(n.payload, '$.key') AS step, json_extract(n.payload, '$.status') AS status, c.node AS trial
        FROM workflow_nodes n LEFT JOIN research_trial_candidates c ON c.node=n.id
        WHERE n.project=? AND n.id=?`)
        .get(run.researchProjectId, run.nodeId);
    const settled =
      run.endedAt && node && ["done", "failed", "pruned", "skipped"].includes(String(node.status));
    const checkpoint =
      node?.trial && !settled
        ? store.db
            .prepare(`SELECT r.id FROM research_trial_checkpoints b
              JOIN research_trial_candidates c ON c.checkpoint=b.best
              JOIN runs r ON r.node=c.node
              WHERE b.project=? AND b.branch=? AND r.id<>?`)
            .get(run.researchProjectId, run.branchId, run.id)
        : undefined;
    const retainedScore =
      checkpoint &&
      store.ledger
        .metricSeries(ResearchRunId.make(String(checkpoint.id)), spec.metric)
        .findLast((metric) => metric.split === "holdout")?.value;
    const codeHash = body.codeHash ?? run.codeHash,
      dataHash = body.dataHash ?? run.dataHash;
    const cohort =
      codeHash && dataHash
        ? store.ledger
            .snapshot(run.researchProjectId)
            .runs.filter(
              (peer) =>
                peer.id !== run.id &&
                peer.status === "finished" &&
                (peer.integrity === "preliminary" || peer.integrity === "trusted") &&
                peer.branchId === run.branchId &&
                peer.nodeId === run.nodeId &&
                peer.change === run.change &&
                peer.scope === run.scope &&
                peer.codeHash === codeHash &&
                peer.dataHash === dataHash &&
                store.ledger.runSpec(peer.id)?.specHash === spec.specHash,
            )
        : [];
    const peers = cohort.flatMap(
      (peer) => seedObservation(peer, spec, store.ledger.metricSeries(peer.id)) ?? [],
    );
    const checked = evaluateFinishedRun(
      spec,
      {
        ...run,
        gainInterval: undefined,
        status: body.exitCode && body.status === "finished" ? "failed" : body.status,
        codeHash: body.codeHash ?? run.codeHash,
        dataHash: body.dataHash ?? run.dataHash,
        trackerUrls: body.trackerUrls ?? run.trackerUrls,
        endedAt: run.endedAt ?? timestamp(),
        gpuHours: usage.gpuHours,
        computeUsd: usage.usd,
        llmTokens: body.llmTokens,
        llmUsd: body.llmUsd ?? 0,
      },
      store.ledger.metricSeries(run.id),
      params,
      retainedScore,
      peers,
      verifiedLockedEval,
      typeof node?.step === "string" ? node.step : undefined,
    );
    // Checkpoint promotion and rollback already committed the workflow's verdict.
    const completed = settled ? { ...checked.run, verdict: run.verdict } : checked.run;
    if (run.endedAt && run.gainInterval) clearGainMetrics(run.id);
    if (completed.status === "finished" && completed.integrity === "trusted" && checked.stats) {
      const refs = gainMetricRefs(run.id);
      const [lower, upper] = checked.stats.ci95;
      const gainInterval = {
        lower,
        upper,
        effect: checked.stats.effect,
        seeds: [...peers.map((peer) => peer.seed), run.seed!],
        runIds: [...cohort.map((peer) => peer.id), run.id],
      };
      store.ledger.putRun({ ...completed, gainInterval });
      for (const peer of cohort) {
        clearGainMetrics(peer.id);
        store.ledger.putRun({
          ...peer,
          integrity: "trusted",
          gainInterval,
          checks: peer.checks.map((c) =>
            c.name === "stats" ? completed.checks.find((x) => x.name === "stats")! : c,
          ),
        });
      }
      store.ledger.addMetric({ ...refs.lower, value: lower });
      store.ledger.addMetric({ ...refs.upper, value: upper });
    } else store.ledger.putRun(completed);
    store.ledger.recordCompletedRunSpend(completed, run.endedAt ? run : undefined);
    store.db
      .prepare("UPDATE research_reservations SET hours=?,usd=? WHERE run=?")
      .run(usage.gpuHours, usage.usd, run.id);
    if (completed.status === "cancelled") {
      const gate = store.db
        .prepare(`SELECT g.id FROM research_reservations r
        JOIN gates g ON g.id=r.gate AND g.project=? WHERE r.run=? AND json_extract(g.payload,'$.status')='open'`)
        .get(run.researchProjectId, run.id);
      if (gate)
        store.ledger.answerGate(
          run.researchProjectId,
          GateId.make(String(gate.id)),
          "skip",
          timestamp(),
        );
    }
    if (completed.status === "finished" && completed.integrity === "trusted" && checked.stats) {
      if (!settled)
        store.db
          .prepare("INSERT OR IGNORE INTO research_rungs VALUES(?,?,?,?,?,0)")
          .run(
            run.id,
            run.researchProjectId,
            run.branchId,
            run.scope ?? "toy",
            checked.stats.ci95[0],
          );
    }
    return completed;
  };
  const authorize = (runId: string, token: string) =>
    token.length > 0 &&
    !!store.db
      .prepare("SELECT 1 FROM research_job_inputs WHERE run=? AND digest=?")
      .get(runId, digest(token));
  const applyReceipt = (
    id: ResearchRunId,
    token: string,
    operation: string,
    body: unknown,
    returned?: Map<string, number>,
  ) => {
    if (!authorize(id, token)) throw Error("Unauthorized");
    const row = store.db
      .prepare("SELECT params,finish FROM research_job_inputs WHERE run=?")
      .get(id)!;
    const run = lookup(id);
    if ((run.endedAt || row.finish) && !returned) {
      if (operation === "finish" && row.finish === canonicalJson(body)) return;
      throw Error("Run closed");
    }
    switch (operation) {
      case "metrics": {
        const batch = decodeMetricsBody(body);
        let batchId = batch.batchId;
        // Older SDKs omitted batchId. Identical batches can legitimately occur more than once.
        if (returned && !batchId) {
          const hash = digest(canonicalJson(batch));
          const n = returned.get(hash) ?? 0;
          returned.set(hash, n + 1);
          batchId = `receipt-${hash}-${n}`;
        }
        if (
          batchId &&
          !store.db.prepare("INSERT OR IGNORE INTO research_batches VALUES(?,?)").run(id, batchId)
            .changes
        )
          return;
        const reserved = gainMetricRefs(id);
        for (const m of batch.metrics) {
          if (m.name === reserved.lower.name || m.name === reserved.upper.name)
            throw Error("Reserved server metric");
          store.ledger.addMetric({ ...m, runId: id });
        }
        break;
      }
      case "params": {
        const { params } = decodeParamsBody(body);
        store.db
          .prepare("UPDATE research_job_inputs SET params=? WHERE run=?")
          .run(JSON.stringify({ ...JSON.parse(String(row.params)), ...params }), id);
        break;
      }
      case "artifacts": {
        const { artifact } = decodeArtifactsBody(body);
        store.db
          .prepare(
            "UPDATE research_job_inputs SET artifacts=json_insert(artifacts,'$[#]',json(?)) WHERE run=? AND NOT EXISTS (SELECT 1 FROM json_each(artifacts) WHERE value=?)",
          )
          .run(canonicalJson(artifact), id, canonicalJson(artifact));
        break;
      }
      case "status": {
        const { status, codeHash, dataHash, ...telemetry } = decodeStatusBody(body);
        store.db
          .prepare(
            `INSERT INTO research_telemetry VALUES(?,?) ON CONFLICT(run) DO UPDATE SET payload=json_patch(research_telemetry.payload,excluded.payload)`,
          )
          .run(id, canonicalJson({ status, ...telemetry }));
        const job = store.ledger.snapshot(run.researchProjectId).jobs.find((j) => j.runId === id);
        if (job) store.ledger.putJob(run.researchProjectId, { ...job, ...telemetry });
        store.ledger.putRun({
          ...run,
          status: run.endedAt ? run.status : status,
          codeHash: codeHash ?? run.codeHash,
          dataHash: dataHash ?? run.dataHash,
        });
        break;
      }
      case "finish": {
        const receipt = decodeFinishBody(body);
        store.db
          .prepare("UPDATE research_job_inputs SET finish=? WHERE run=?")
          .run(
            canonicalJson(
              returned && row.finish
                ? { ...decodeFinishBody(JSON.parse(String(row.finish))), ...receipt }
                : body,
            ),
            id,
          );
        break;
      }
      default:
        throw Error("Unknown SDK operation");
    }
  };
  const ingest = Effect.fn("ResearchComputeService.ingest")(function* (
    id: ResearchRunId,
    token: string,
    operation: string,
    body: unknown,
  ) {
    if (operation === "progress") {
      return yield* Effect.try({
        try: () => {
          if (!authorize(id, token)) throw Error("Unauthorized");
          const update = decodeLiveUpdate(body);
          const current = store.db
            .prepare(`SELECT q.native FROM research_job_inputs i
            JOIN backend_queue q ON q.id=i.ticket WHERE i.run=? AND q.phase IN ('submitting','active')`)
            .get(id);
          if (current?.native !== update.attempt) throw Error("Inactive attempt");
          const last = updates.get(id);
          if (last?.attempt !== update.attempt || last.metrics.samples < update.metrics.samples)
            updates.set(id, update);
        },
        catch: (cause) => new ResearchOperationError({ operation: "Record live progress", cause }),
      });
    }
    yield* store.write(
      "job " + operation,
      () => lookup(id).researchProjectId,
      () => applyReceipt(id, token, operation, body),
      { activity: operation === "status" },
    );
  });
  const readLog = (backend: Backend, id: JobId) =>
    Effect.tryPromise({
      try: async () => {
        let text = "",
          truncated = false;
        for await (const chunk of backend.logs(id, { follow: false, tailBytes: 131_073 })) {
          text += chunk;
          truncated ||= text.length > 32_768;
          text = text.slice(-32_768);
        }
        const lines = text.split("\n");
        return { text: lines.slice(-500).join("\n"), truncated: truncated || lines.length > 500 };
      },
      catch: () => new ResearchOperationError({ operation: "read research job log" }),
    });
  const files = yield* makeRunFiles;
  const collectReceipts = Effect.fn("ResearchComputeService.collectReceipts")(function* (
    backend: Backend,
    id: JobId,
    runId: ResearchRunId,
    cancelled: boolean,
  ) {
    const receipts: Array<{ line: number; entry: typeof Receipt.Type }> = [];
    const errors: string[] = [];
    // Stage each fetch separately so a retry cannot erase good files or replay a stale receipt.
    const directory = yield* fs.makeTempDirectoryScoped({
      directory: config.stateDir,
      prefix: "research-fetch-",
    });
    const root = yield* fs.realPath(directory);
    const fetched = yield* Effect.tryPromise({
      try: () => backend.fetch(id, root),
      catch: () => new ResearchOperationError({ operation: "collect research job artifacts" }),
    }).pipe(Effect.result);
    if (fetched._tag === "Failure") errors.push("Artifact fetch failed");
    const result = yield* files.readReceipts(root).pipe(Effect.result);
    if (result._tag === "Failure") {
      const missing =
        fetched._tag === "Success" &&
        result.failure._tag === "PlatformError" &&
        result.failure.reason._tag === "NotFound";
      if (missing && cancelled) return { receipts, errors, fetchIncomplete: false };
      if (fetched._tag === "Success") errors.push("Missing or unreadable receipt.jsonl");
      const missingAfterRetries =
        missing &&
        !!store.db
          .prepare("SELECT 1 FROM research_collection_holds WHERE run=? AND next_retry IS NULL")
          .get(runId);
      return { receipts, errors, fetchIncomplete: !missingAfterRetries };
    }
    if (result.success.truncated) errors.push("Receipt exceeds 4 MB");
    const lines = result.success.source.split("\n", 32_769);
    const tooManyLines = lines.length > 32_768;
    if (tooManyLines) {
      lines.pop();
      errors.push("Receipt exceeds 32768 lines");
    }
    for (const [index, source] of lines.entries()) {
      if (!source.trim()) continue;
      const line = index + 1;
      const receipt = decodeReceipt(source);
      if (receipt._tag === "None") {
        errors.push(`Invalid receipt on line ${line}`);
        continue;
      }
      let entry = receipt.value;
      if (entry.runId !== runId || !authorize(runId, entry.token)) {
        errors.push(`Unauthenticated receipt on line ${line}`);
        continue;
      }
      if (entry.operation === "artifacts") {
        const decoded = decodeArtifact(entry.body);
        if (decoded._tag === "None") {
          errors.push(`Invalid artifact on line ${line}`);
          continue;
        }
        const stored = yield* files
          .storeArtifact(root, id, decoded.value.artifact)
          .pipe(Effect.result);
        if (stored._tag === "Failure") {
          const reason =
            stored.failure._tag === "ResearchOperationError"
              ? stored.failure.operation
              : "missing artifact";
          errors.push(`${reason} on line ${line}`);
          continue;
        }
        entry = { ...entry, body: { artifact: stored.success } };
      }
      receipts.push({ line, entry });
    }
    return {
      receipts,
      errors,
      fetchIncomplete: fetched._tag === "Failure" || result.success.truncated || tooManyLines,
    };
  }, Effect.scoped);
  const collectAttempt = Effect.fn("ResearchComputeService.collectAttempt")(function* (
    backend: Backend,
    native: JobId,
    runId: ResearchRunId,
    cancelled: boolean,
  ) {
    const log = yield* readLog(backend, native).pipe(Effect.result);
    const result = yield* collectReceipts(backend, native, runId, cancelled).pipe(Effect.result);
    const { receipts, errors, fetchIncomplete } =
      result._tag === "Success"
        ? result.success
        : { receipts: [], errors: ["Could not stage research receipts"], fetchIncomplete: true };
    if (log._tag === "Failure") errors.push("Log fetch failed");
    return {
      native,
      log,
      receipts,
      errors,
      fetchIncomplete: fetchIncomplete || log._tag === "Failure",
    };
  });
  const saveAttempt = (
    run: Run,
    collection: Effect.Success<ReturnType<typeof collectAttempt>>,
    isFinal: boolean,
    succeeded: boolean,
    previous?: JobStatus,
  ) => {
    const { native, log, receipts, errors } = collection;
    const artifacts = new Set(previous?.artifacts);
    let valid = false;
    const occurrences = new Map<string, number>();
    for (const { line, entry } of receipts) {
      try {
        if (isFinal)
          store.ledger.transaction(() =>
            applyReceipt(run.id, entry.token, entry.operation, entry.body, occurrences),
          );
        if (entry.operation === "artifacts")
          artifacts.add(decodeArtifactsBody(entry.body).artifact.path);
        valid = true;
      } catch {
        errors.push(`Invalid receipt body on line ${line}`);
      }
    }
    const inputs = store.db
      .prepare("SELECT finish,params FROM research_job_inputs WHERE run=?")
      .get(run.id)!;
    if (isFinal && succeeded && !inputs.finish) errors.push("Missing finish receipt");
    const logAvailable =
      (log._tag === "Success" && log.success.text.length > 0) || !!previous?.logAvailable;
    if (log._tag === "Success" && (log.success.text || !previous?.logAvailable))
      store.db
        .prepare("INSERT OR REPLACE INTO research_job_logs VALUES(?,?,?,?)")
        .run(native, run.id, log.success.text, Number(log.success.truncated));
    const hasEvidence =
      valid ||
      logAvailable ||
      artifacts.size ||
      (isFinal &&
        (inputs.finish ||
          inputs.params !== "{}" ||
          store.db.prepare("SELECT 1 FROM run_metrics WHERE run=? LIMIT 1").get(run.id)));
    const collectionStatus: JobStatus["collectionStatus"] = !errors.length
      ? "collected"
      : hasEvidence
        ? "partial"
        : "failed";
    const collectionError = errors.length
      ? errors.slice(0, 5).join("; ") + (errors.length > 5 ? ` (+${errors.length - 5} more)` : "")
      : undefined;
    return { artifacts: [...artifacts], logAvailable, collectionStatus, collectionError };
  };
  const completeRun = (
    run: Run,
    phase: string,
    fetchIncomplete: boolean,
    usage: { gpuHours: number; usd: number },
  ) => {
    const inputs = store.db
      // Both the bare shell and pinned-evaluation wrapper take the executed command last.
      .prepare(`SELECT finish,params,json_extract(q.job,'$.command[#-1]') AS command
        FROM research_job_inputs i JOIN backend_queue q ON q.id=i.ticket WHERE i.run=?`)
      .get(run.id)!;
    const receipt = inputs.finish ? decodeFinishBody(JSON.parse(String(inputs.finish))) : undefined;
    const status =
      phase === "succeeded"
        ? (receipt?.status ?? (fetchIncomplete ? "finished" : "failed"))
        : phase === "cancelled"
          ? "cancelled"
          : "failed";
    const params: Record<string, unknown> = JSON.parse(String(inputs.params));
    const command =
      "command" in params && params.command !== inputs.command ? undefined : inputs.command;
    const completed = finish(
      run,
      { ...receipt, status },
      { ...params, command },
      usage,
      phase === "succeeded" && store.ledger.runSpec(run.id)?.lockedEval !== undefined,
    );
    const needsEvidence =
      phase === "succeeded" &&
      completed.status === "finished" &&
      fetchIncomplete &&
      (!receipt || completed.integrity === "rejected");
    if (needsEvidence && !run.endedAt) {
      store.db
        .prepare(
          "INSERT OR IGNORE INTO research_collection_holds(run,retries,next_retry) VALUES(?,0,?)",
        )
        .run(run.id, clock.currentTimeMillisUnsafe() + 10_000);
    } else if (!needsEvidence) {
      store.db.prepare("DELETE FROM research_collection_holds WHERE run=?").run(run.id);
    }
  };
  const tick = Effect.fn("ResearchComputeService.tick")(function* () {
    const dispatchable = store.db.prepare(`
      SELECT r.project, res.usd, json_extract(p.payload,'$.budget.llmUsdPerWeek') llmCap
      FROM research_job_inputs i JOIN runs r ON r.id=i.run JOIN projects p ON p.id=r.project
      JOIN research_reservations res ON res.run=r.id
      JOIN branches b ON b.project=r.project AND b.id=r.branch
      JOIN research_project_visibility v ON v.project=r.project
      WHERE i.ticket=? AND v.archived=0 AND coalesce(json_extract(b.payload,'$.paused'),0)=0
        AND json_extract(b.payload,'$.status') IN ('running','promoted')`);
    yield* Effect.tryPromise({
      try: () =>
        scheduler.tick(
          (ticket) => {
            if (stopped()) return false;
            const row = dispatchable.get(ticket);
            return row &&
              weeklyLlmUsd(ResearchProjectId.make(String(row.project))) < Number(row.llmCap)
              ? { maximumUsd: Number(row.usd) }
              : false;
          },
          () => clock.currentTimeMillisUnsafe(),
        ),
      catch: () => new ResearchOperationError({ operation: "schedule jobs" }),
    }).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    for (const row of store.db
      .prepare(
        `SELECT i.run,i.ticket,
          (SELECT j.payload FROM jobs j WHERE j.id=json_extract(r.payload,'$.jobId') AND j.project=r.project) previous
          FROM research_job_inputs i JOIN runs r ON i.run=r.id WHERE json_extract(r.payload,'$.endedAt') IS NULL`,
      )
      .all()) {
      const ticket = scheduler.status(String(row.ticket));
      if (!ticket) continue;
      const run = lookup(ResearchRunId.make(String(row.run)));
      const spec = store.ledger.runSpec(run.id);
      if (!spec) continue;
      const attempts = scheduler.attempts(String(row.ticket));
      const backend = scheduler.backendForTicket(String(row.ticket));
      if (!backend || !ticket.native) {
        if (
          ["failed", "budget-exhausted", "cancelled"].includes(String(ticket.phase)) &&
          !run.endedAt
        )
          yield* store.write("fail run", run.researchProjectId, () =>
            finish(run, { status: ticket.phase === "cancelled" ? "cancelled" : "failed" }, {}),
          );
        continue;
      }
      const nativeId = JobId.make(String(ticket.native));
      const terminal = ["failed", "cancelled", "succeeded", "budget-exhausted"].includes(
        String(ticket.phase),
      );
      const status = yield* Effect.tryPromise({
        try: () => backend.status(nativeId, { includeProgress: true }),
        catch: () => new ResearchOperationError({ operation: "job status" }),
      }).pipe(Effect.tapError(Effect.logWarning), Effect.option);
      if (status._tag === "None" && !terminal) continue;
      const previous =
        run.jobId === nativeId ? Option.getOrUndefined(readPreviousJob(row.previous)) : undefined;
      // The scheduler already recorded a terminal outcome, even if the backend just went offline.
      const remote: JobStatus =
        status._tag === "Some"
          ? status.value
          : {
              id: nativeId,
              backendId: backend.describe().id,
              nodes: [],
              ...previous,
              state:
                ticket.phase === "succeeded" || ticket.phase === "cancelled"
                  ? ticket.phase
                  : "failed",
              preempted: attempts.at(-1)?.outcome === "preempted",
            };
      // A busy log may have scrolled the last sample out of the bounded tail.
      // Keep the host's original observation time until this attempt reports again.
      const pushed = updates.get(run.id);
      const latest =
        pushed?.attempt === remote.id && pushed.metrics.samples > (remote.live?.samples ?? 0)
          ? pushed.metrics
          : remote.live;
      const fresh = latest && latest.samples > (previous?.live?.samples ?? 0);
      const observed = remote.state === "running" ? (fresh ? latest : previous?.live) : undefined;
      const telemetry = store.db
        .prepare("SELECT payload FROM research_telemetry WHERE run=?")
        .get(run.id);
      const progress = telemetry ? yield* readProgress(String(telemetry.payload)) : undefined;
      const { status: _sdkStatus, codeHash: _code, dataHash: _data, ...live } = progress ?? {};
      const execution = researchExecution(backend.config, spec.resources);
      const job: JobStatus = {
        ...remote,
        ...(previous?.preempted && remote.preempted ? previous : { collectionStatus: "pending" }),
        ...live,
        live: observed,
        liveAt: observed ? (fresh ? timestamp() : previous?.liveAt) : undefined,
        gpus: spec.resources.gpus,
        runId: run.id,
        execution: remote.execution ?? execution?.execution,
        network: remote.execution ? remote.network : execution?.network,
      };
      const collected: Array<{
        attempt: (typeof attempts)[number];
        collection: Effect.Success<ReturnType<typeof collectAttempt>>;
      }> = [];
      for (const attempt of attempts) {
        if (!attempt.native || !attempt.outcome) continue;
        const native = JobId.make(String(attempt.native));
        const existing = store.db
          .prepare(
            "SELECT 1 FROM jobs WHERE project=? AND id=? AND run=? AND json_extract(payload,'$.collectionStatus') IN ('collected','partial','failed')",
          )
          .get(run.researchProjectId, native, run.id);
        if (existing) continue;
        collected.push({
          attempt,
          collection: yield* collectAttempt(
            backend,
            native,
            run.id,
            ticket.phase === "cancelled" && native === nativeId,
          ),
        });
      }
      if (
        canonicalJson(job) === row.previous &&
        run.jobId === remote.id &&
        !(
          observed?.nonFinite &&
          !run.stopReason &&
          store.ledger.project(run.researchProjectId)?.stopOnNonFinite
        ) &&
        !terminal &&
        !collected.length
      )
        continue;
      yield* store.write("sync job", run.researchProjectId, () => {
        const current = lookup(run.id);
        if (current.endedAt) return;
        let finalJob = job;
        let fetchIncomplete = false;
        for (const { attempt, collection } of collected) {
          const { native } = collection;
          const isFinal = terminal && native === remote.id && attempt.outcome !== "preempted";
          const details = {
            ...saveAttempt(run, collection, isFinal, ticket.phase === "succeeded"),
            gpuHours: Number(attempt.gpuHours ?? 0),
            usd: Number(attempt.usd ?? 0),
          };
          if (native === remote.id) {
            finalJob = { ...job, ...details };
            fetchIncomplete = collection.fetchIncomplete;
          } else
            store.ledger.putJob(run.researchProjectId, {
              ...details,
              id: native,
              backendId: remote.backendId,
              runId: run.id,
              execution: execution?.execution,
              network: execution?.network,
              state: "failed",
              preempted: true,
              nodes: [],
            });
        }
        store.ledger.putJob(run.researchProjectId, finalJob);
        const updated = { ...lookup(run.id), backendId: remote.backendId, jobId: remote.id };
        if (terminal) {
          const usage = attempts.reduce<{ gpuHours: number; usd: number }>(
            (total, attempt) => ({
              gpuHours: total.gpuHours + Number(attempt.gpuHours ?? 0),
              usd: total.usd + Number(attempt.usd ?? 0),
            }),
            { gpuHours: 0, usd: 0 },
          );
          completeRun(updated, String(ticket.phase), fetchIncomplete, usage);
        } else {
          const active =
            observed?.nonFinite && store.ledger.project(run.researchProjectId)?.stopOnNonFinite
              ? scheduler.status(String(row.ticket))
              : undefined;
          const stop = active?.phase === "active" && active.native === remote.id;
          if (stop) scheduler.cancel(String(row.ticket));
          store.ledger.putRun({
            ...updated,
            ...(stop ? { stopReason: "non-finite" as const } : {}),
            status: remote.state === "running" ? "running" : current.status,
          });
        }
      });
    }
    // Claim before I/O so even a missing backend or restart consumes a bounded retry.
    const now = clock.currentTimeMillisUnsafe();
    for (const held of store.db
      .prepare(`SELECT h.run,r.project FROM research_collection_holds h
      JOIN runs r ON r.id=h.run WHERE h.next_retry<=? ORDER BY h.next_retry LIMIT 8`)
      .all(now)) {
      store.db
        .prepare(`UPDATE research_collection_holds SET retries=retries+1,
        next_retry=CASE WHEN retries=0 THEN ? ELSE NULL END WHERE run=?`)
        .run(now + 30_000, String(held.run));
      yield* retryHeldCollection(
        ResearchProjectId.make(String(held.project)),
        ResearchRunId.make(String(held.run)),
      ).pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    }
    const finishedSources = store.db
      .prepare(`SELECT s.run FROM research_trial_sources s
      JOIN runs r ON r.id=s.run WHERE json_extract(r.payload,'$.endedAt') IS NOT NULL`)
      .all();
    for (const row of finishedSources) {
      const id = String(row.run);
      const removed = yield* removeRunSource(id).pipe(Effect.result);
      if (removed._tag === "Success")
        store.db.prepare("DELETE FROM research_trial_sources WHERE run=?").run(id);
    }
  }, tickLock.withPermits(1));
  const registry = yield* Effect.serviceOption(VcsDriverRegistry);
  const git =
    registry._tag === "Some" ? yield* registry.value.get("git").pipe(Effect.option) : Option.none();
  const sourceRoot = path.resolve(config.stateDir, "research-trial-sources");
  const runSource = (id: string) => path.join(sourceRoot, id);
  const removeRunSource = (id: string) =>
    /^[a-f0-9-]{36}$/.test(id)
      ? fs.remove(runSource(id), { recursive: true, force: true })
      : Effect.void;
  const stageRunSource = Effect.fn("ResearchComputeService.stageRunSource")(
    function* (cwd: string, id: ResearchRunId, commit: string) {
      const source = runSource(id);
      const archive = path.join(sourceRoot, id + ".tar");
      yield* fs.makeDirectory(source, { recursive: true });
      yield* Effect.tryPromise({
        try: async () => {
          await execute("git", [
            "-C",
            cwd,
            "archive",
            "--format=tar",
            "--output=" + archive,
            commit,
          ]);
          await execute("tar", ["-xf", archive, "-C", source]);
        },
        catch: () => new ResearchOperationError({ operation: "Stage frozen experiment files" }),
      }).pipe(Effect.ensuring(fs.remove(archive, { force: true }).pipe(Effect.ignore)));
      return source;
    },
    Effect.mapError((cause) =>
      cause._tag === "ResearchOperationError"
        ? cause
        : new ResearchOperationError({ operation: "Stage frozen experiment files" }),
    ),
  );
  const trialCheckpoint = (id: string) => CheckpointRef.make("refs/t3/research/" + id);
  const prepareTrial = Effect.fn("ResearchComputeService.prepareTrial")(function* (
    cwd: string,
    project: ResearchProjectId,
    branch: BranchId,
  ) {
    if (
      store.db
        .prepare("SELECT 1 FROM research_trial_checkpoints WHERE project=? AND branch=?")
        .get(project, branch)
    )
      return;
    if (git._tag === "None")
      return yield* new ResearchOperationError({ operation: "Capture trial checkpoint" });
    const checkpointRef = trialCheckpoint(project + "/" + branch);
    yield* git.value.checkpoints
      .captureCheckpoint({ cwd, checkpointRef })
      .pipe(
        Effect.mapError(
          (cause) => new ResearchOperationError({ operation: "Capture trial checkpoint", cause }),
        ),
      );
    store.db
      .prepare("INSERT OR IGNORE INTO research_trial_checkpoints VALUES(?,?,?)")
      .run(project, branch, checkpointRef);
  });
  const settleTrial = Effect.fn("ResearchComputeService.settleTrial")(function* (
    cwd: string,
    project: ResearchProjectId,
    branch: BranchId,
    node: WorkflowNodeId,
    keep: boolean,
  ) {
    const row = store.db
      .prepare("SELECT best FROM research_trial_checkpoints WHERE project=? AND branch=?")
      .get(project, branch);
    const candidate = store.db
      .prepare("SELECT checkpoint FROM research_trial_candidates WHERE node=?")
      .get(node);
    const target = keep ? candidate?.checkpoint : row?.best;
    const failure = new ResearchOperationError({ operation: "Restore trial checkpoint" });
    if (git._tag === "None" || typeof target !== "string") return yield* failure;
    const restored = yield* git.value.checkpoints
      .restoreCheckpoint({
        cwd,
        checkpointRef: CheckpointRef.make(target),
      })
      .pipe(Effect.mapError(() => failure));
    if (!restored) return yield* failure;
    return target;
  });
  const submitLock = yield* Semaphore.make(1);
  const submit = Effect.fn("ResearchComputeService.submit")(
    function* (
      project: ResearchProjectId,
      branchId: BranchId,
      cwd: string,
      spec: ExperimentSpec,
      seed: number,
      change: string,
      nodeId?: WorkflowNodeId,
      batch?: { firstRunId?: ResearchRunId; seeds?: readonly number[] },
    ) {
      const backendError = fitFailure(spec);
      const command = backendError ? undefined : yield* jobCommand(cwd, spec);
      const id = ResearchRunId.make(NodeCrypto.randomUUID());
      const state = store.ledger.snapshot(project);
      const owner = state.branches.find((branch) => branch.id === branchId);
      const node = state.nodes.find((node) => node.id === nodeId);
      if (
        node?.key === "experiment" &&
        owner?.kind === "experiment" &&
        state.runs.some(
          (run) =>
            run.nodeId === nodeId &&
            run.change === change &&
            run.seed !== undefined &&
            (batch?.seeds ? batch.seeds.includes(run.seed) : run.seed === seed) &&
            !["failed", "cancelled"].includes(run.status) &&
            run.integrity !== "rejected",
        )
      )
        return yield* new ResearchOperationError({
          operation:
            "Seed already submitted for this variant. Check research_snapshot before retrying",
        });
      if (owner?.kind === "hillclimb" && !owner.paused && !spec.lockedEval)
        return yield* new ResearchOperationError({
          operation: "A hillclimb run requires a pinned evaluation",
        });
      const trial =
        owner?.kind === "hillclimb" && node && !["repro", "preflight"].includes(node.key);
      const checkpointRef = trialCheckpoint(id);
      let sourceCommit: string | undefined;
      if (owner && !owner.paused && !backendError) {
        if (git._tag === "None")
          return yield* new ResearchOperationError({ operation: "Capture experiment source" });
        const { checkpoints } = git.value;
        yield* Effect.addFinalizer(() => {
          if (store.db.prepare("SELECT 1 FROM runs WHERE id=?").get(id)) return Effect.void;
          return Effect.all(
            [
              removeRunSource(id).pipe(Effect.ignore),
              checkpoints
                .deleteCheckpointRefs({ cwd, checkpointRefs: [checkpointRef] })
                .pipe(Effect.ignore),
            ],
            { discard: true },
          );
        });
        const first = batch?.firstRunId;
        const capture = first
          ? checkpoints.copyCheckpointRef({
              cwd,
              fromCheckpointRef: trialCheckpoint(first),
              toCheckpointRef: checkpointRef,
            })
          : checkpoints.captureCheckpoint({ cwd, checkpointRef }).pipe(Effect.as(true));
        const captured = yield* capture.pipe(
          Effect.mapError(
            (cause) =>
              new ResearchOperationError({ operation: "Capture experiment source", cause }),
          ),
        );
        if (!captured)
          return yield* new ResearchOperationError({
            operation: "Copy experiment batch checkpoint",
          });
        sourceCommit = (yield* Effect.tryPromise({
          try: () =>
            execute("git", ["-C", cwd, "rev-parse", "--verify", checkpointRef + "^{commit}"]),
          catch: (cause) =>
            new ResearchOperationError({ operation: "Resolve experiment source", cause }),
        })).trim();
        if (first && state.runs.find((r) => r.id === first)?.sourceCommit !== sourceCommit)
          return yield* new ResearchOperationError({ operation: "Batch checkpoint changed" });
      }
      if (trial && sourceCommit) {
        if (!spec.lockedEval || !nodeId)
          return yield* new ResearchOperationError({
            operation: "A hillclimb trial requires a pinned evaluation and checkpoint",
          });
        if (state.runs.some((run) => run.nodeId === nodeId))
          return yield* new ResearchOperationError({
            operation: "A hillclimb node accepts one trial",
          });
        const base = store.db
          .prepare("SELECT best FROM research_trial_checkpoints WHERE project=? AND branch=?")
          .get(project, branchId);
        if (typeof base?.best !== "string")
          return yield* new ResearchOperationError({ operation: "Missing baseline checkpoint" });
        const changedPaths = (yield* Effect.tryPromise({
          try: () =>
            execute("git", [
              "-C",
              cwd,
              "diff",
              "--no-renames",
              "--name-only",
              "-z",
              String(base.best),
              sourceCommit,
              "--",
            ]),
          catch: () => new ResearchOperationError({ operation: "Check hillclimb edit paths" }),
        }))
          .split("\0")
          .filter(Boolean);
        if (
          changedPaths.some(
            (file) => !spec.editable.includes(file) || file === spec.lockedEval?.path,
          )
        )
          return yield* new ResearchOperationError({
            operation: "Hillclimb edits touched paths outside the frozen allowlist",
          });
      }
      const source = sourceCommit ? yield* stageRunSource(cwd, id, sourceCommit) : undefined;
      const admitted = yield* store.write(
        "submit job within the configured research budgets",
        project,
        () => {
          if (stopped()) return "stopped";
          const snapshot = store.snapshot(project);
          if (weeklyLlmUsd(project) >= snapshot.project.budget.llmUsdPerWeek) return "llm-cap";
          const branch = snapshot.branches.find((b) => b.id === branchId);
          if (
            !branch ||
            !["running", "promoted"].includes(branch.status) ||
            !spec.seeds.includes(seed)
          )
            throw Error("Branch or seed unavailable");
          if (
            nodeId &&
            !snapshot.nodes.some(
              (node) =>
                node.id === nodeId &&
                node.status === "running" &&
                (!node.branchId || node.branchId === branchId),
            )
          )
            throw Error("Experiment node is no longer active");
          if (
            !store.db
              .prepare("SELECT 1 FROM research_project_visibility WHERE project=? AND archived=0")
              .get(project)
          )
            throw Error("Project unavailable");
          if (branch.paused) {
            if (nodeId)
              store.db
                .prepare("INSERT OR IGNORE INTO research_blocked_turns VALUES(?)")
                .run(nodeId);
            return "paused";
          }
          if (!command) return "backend";
          if (!source || !sourceCommit) throw Error("Missing experiment source");
          const now = timestamp();
          const frozen = branch.spec ?? store.ledger.putSpec(project, branchId, spec, now);
          if (
            branch.spec &&
            canonicalJson({ ...spec, specHash: undefined, frozenAt: undefined }) !==
              canonicalJson({ ...frozen, specHash: undefined, frozenAt: undefined })
          )
            throw Error("Frozen protocol changed");
          store.ledger.putBranch({ ...branch, spec: frozen });
          const token = NodeCrypto.randomBytes(32).toString("hex");
          const { retryCount, usd, jobHours, hours } = reservationFor(frozen);
          if (!snapshot.project.uncappedCompute) {
            const branchReserved = store.db
              .prepare(
                "SELECT coalesce(sum(hours),0) hours FROM research_reservations JOIN runs ON run=runs.id WHERE runs.project=? AND runs.branch=?",
              )
              .get(project, branchId)!;
            const required = hours + Number(branchReserved.hours);
            if (required > branch.budgetGpuHours) {
              let missing = required - branch.budgetGpuHours;
              for (const donor of releasedBranchHours(snapshot)) {
                const moved = Math.min(donor.hours, missing);
                store.ledger.putBranch({
                  ...donor.branch,
                  budgetGpuHours: donor.branch.budgetGpuHours - moved,
                });
                store.ledger.recordCorrection(
                  project,
                  "Swarm budget transfer",
                  canonicalJson({
                    from: donor.branch.id,
                    to: branchId,
                    gpuHours: moved,
                    runId: id,
                  }),
                  now,
                );
                missing -= moved;
                if (missing <= 0) break;
              }
              if (missing > 0) throw Error("Branch budget exhausted");
              store.ledger.putBranch({ ...branch, spec: frozen, budgetGpuHours: required });
            }
            const reserved = store.db
              .prepare(
                "SELECT COALESCE(sum(hours),0) hours,COALESCE(sum(usd),0) usd FROM research_reservations JOIN runs ON run=runs.id WHERE runs.project=?",
              )
              .get(project)!;
            if (
              usd + Number(reserved.usd) > snapshot.project.budget.usd ||
              hours + Number(reserved.hours) > snapshot.project.budget.gpuHours
            )
              throw Error("Project budget exhausted");
          }
          const gate =
            snapshot.project.approvalMode === "ask-always" ||
            (snapshot.project.approvalMode === "ask-risky" &&
              exceedsGpuBudget(jobHours, snapshot.project.riskGpuHours))
              ? GateId.make(NodeCrypto.randomUUID())
              : undefined;
          const ticket = scheduler.enqueue(
            {
              command,
              cwd: source,
              resources: frozen.resources,
              runId: id,
              artifacts: [outputDir],
              env: {
                MULAGENT_RUN_ID: id,
                MULAGENT_TOKEN: token,
                MULAGENT_RECEIPT_DIR: outputDir,
                MULAGENT_SEED: String(seed),
                MULAGENT_SPEC_HASH: frozen.specHash!,
                MULAGENT_PRIMARY_METRIC: frozen.metric,
                ...(progressOrigin ? { MULAGENT_PROGRESS_ORIGIN: progressOrigin } : {}),
                MULAGENT_RUNG: branch.rung,
                ...(node ? { MULAGENT_WORKFLOW_STEP: node.key } : {}),
              },
            },
            0,
            retryCount,
            !!gate,
          );
          store.ledger.putRun(
            {
              id,
              researchProjectId: project,
              branchId,
              nodeId,
              number: snapshot.runs.filter((r) => r.branchId === branchId).length + 1,
              seed,
              change,
              sourceRef: checkpointRef,
              sourceCommit,
              specHash: frozen.specHash,
              scope: branch.rung,
              status: "queued",
              verdict: "pending",
              integrity: "unchecked",
              checks: [],
              trackerUrls: [],
              createdAt: now,
              gpuHours: 0,
              llmUsd: 0,
            },
            frozen.specHash,
          );
          if (gate)
            store.ledger.openGate({
              id: gate,
              researchProjectId: project,
              branchId,
              runId: id,
              budgetRequest: { seed, maximumUsd: usd, gpuHours: hours },
              kind: "budget",
              title: "Approve experiment",
              body: JSON.stringify(
                { seed, change, sourceCommit, spec: frozen, maximumUsd: usd, gpuHours: hours },
                null,
                2,
              ),
              multiSelect: false,
              options: [
                { id: "proceed", label: "Run", recommended: true },
                { id: "stop", label: "Cancel", recommended: false },
              ],
              createdAt: now,
            });
          store.db
            .prepare("INSERT INTO research_reservations VALUES(?,?,?,?)")
            .run(id, hours, usd, gate ?? null);
          store.db
            .prepare("INSERT INTO research_job_inputs(run,digest,ticket) VALUES(?,?,?)")
            .run(id, digest(token), ticket);
          if (nodeId)
            store.db.prepare("DELETE FROM research_blocked_turns WHERE node=?").run(nodeId);
          if (nodeId && trial)
            store.db
              .prepare("INSERT INTO research_trial_candidates VALUES(?,?)")
              .run(nodeId, checkpointRef);
          store.db.prepare("INSERT INTO research_trial_sources VALUES(?)").run(id);
          return "admitted";
        },
      );
      if (admitted === "backend") return yield* backendError!;
      if (admitted !== "admitted")
        return yield* new ResearchOperationError({
          operation: {
            paused: "research loop is paused",
            stopped: "research compute is stopped by the global kill switch",
            "llm-cap": "weekly project LLM spend cap reached",
          }[admitted],
        });
      yield* tick().pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
      return id;
    },
    Effect.scoped,
    submitLock.withPermits(1),
  );
  const submitSeeds = Effect.fn("ResearchComputeService.submitSeeds")(function* (
    project: ResearchProjectId,
    branchId: BranchId,
    cwd: string,
    spec: ExperimentSpec,
    seeds: readonly number[],
    change: string,
    nodeId: WorkflowNodeId,
  ) {
    const state = store.ledger.snapshot(project);
    const branch = state.branches.find((b) => b.id === branchId);
    const node = state.nodes.find((n) => n.id === nodeId);
    if (
      branch?.kind !== "experiment" ||
      !branch.spec?.frozenAt ||
      node?.key !== "experiment" ||
      node.agent !== "experimenter" ||
      seeds.length < 2 ||
      seeds.length > 32 ||
      new Set(seeds).size !== seeds.length ||
      seeds.some((seed) => !branch.spec!.seeds.includes(seed))
    )
      return yield* new ResearchOperationError({
        operation: "Batch submission requires distinct planned seeds for a frozen experiment step",
      });
    const submitted: { seed: number; runId: ResearchRunId }[] = [];
    for (const seed of seeds) {
      const result = yield* submit(
        project,
        branchId,
        cwd,
        spec,
        seed,
        change,
        nodeId,
        submitted[0] ? { firstRunId: submitted[0].runId } : { seeds },
      ).pipe(Effect.result);
      if (result._tag === "Failure") {
        if (!submitted.length) return yield* result.failure;
        return {
          submitted,
          remainingSeeds: seeds.slice(submitted.length),
          error: result.failure.message,
        };
      }
      submitted.push({ seed, runId: result.success });
    }
    return { submitted, remainingSeeds: [] };
  });
  const sample = Effect.fn("ResearchComputeService.sample")(function* () {
    yield* Effect.tryPromise({
      try: () => monitor.sample(),
      catch: () => new ResearchOperationError({ operation: "sample backends" }),
    });
    return descriptions();
  });
  const resolveGate = (gateId: GateId, proceed: boolean) => {
    const r = store.db
      .prepare(
        "SELECT ticket,run FROM research_job_inputs JOIN research_reservations USING(run) WHERE gate=?",
      )
      .get(gateId);
    if (!r) return;
    if (proceed) scheduler.release(String(r.ticket));
    else {
      scheduler.cancel(String(r.ticket));
      store.db.prepare("DELETE FROM research_reservations WHERE run=?").run(r.run!);
    }
  };
  const cancelBranch = (project: ResearchProjectId, id: BranchId) => {
    for (const row of store.db
      .prepare(
        "SELECT ticket FROM research_job_inputs JOIN runs ON run=runs.id WHERE project=? AND branch=? AND json_extract(runs.payload,'$.endedAt') IS NULL",
      )
      .all(project, id))
      scheduler.cancel(String(row.ticket));
  };
  const setSpendSettings = Effect.fn("ResearchComputeService.setSpendSettings")(function* (
    t3Project: ProjectId,
    settings: typeof ResearchSpendSettings.Type,
  ) {
    const project = store.ledger.projectByT3Id(t3Project);
    if (!project)
      return yield* new ResearchOperationError({ operation: "research project unavailable" });
    return yield* store.write(
      "update research spend settings",
      project.id,
      () => {
        const valid = decodeSpendSettings(settings);
        const current = store.ledger.project(project.id);
        if (
          !current ||
          !store.db
            .prepare("SELECT 1 FROM research_project_visibility WHERE project=? AND archived=0")
            .get(project.id)
        )
          throw Error("Research project unavailable");
        const updated = {
          ...current,
          uncappedCompute: valid.uncappedCompute ?? current.uncappedCompute,
          stopOnNonFinite: valid.stopOnNonFinite ?? current.stopOnNonFinite,
          directorWorkers: valid.directorWorkers ?? current.directorWorkers,
          riskGpuHours: valid.riskGpuHours ?? current.riskGpuHours,
          budget: {
            gpuHours: valid.gpuHours ?? current.budget.gpuHours,
            usd: valid.usd ?? current.budget.usd,
            llmUsdPerWeek: valid.llmUsdPerWeek ?? current.budget.llmUsdPerWeek,
          },
          updatedAt: timestamp(),
        };
        store.ledger.putProject(updated);
        return updated;
      },
      { projectChanged: () => true },
    );
  });
  const setStopped = Effect.fn("ResearchComputeService.setStopped")(function* (stop: boolean) {
    yield* store.write(
      "change global research compute switch",
      () => [],
      () => {
        if (!stop) {
          store.db.prepare("DELETE FROM research_compute_stop").run();
          return;
        }
        store.db.prepare("INSERT OR IGNORE INTO research_compute_stop VALUES(1)").run();
        for (const row of store.db
          .prepare(`SELECT i.ticket FROM research_job_inputs i JOIN runs r ON r.id=i.run
        WHERE i.ticket IS NOT NULL AND json_extract(r.payload, '$.endedAt') IS NULL`)
          .all())
          scheduler.cancel(String(row.ticket));
      },
    );
    if (stop) yield* tick();
    return { stopped: stopped() };
  });
  const runTicket = (project: ResearchProjectId, runId: ResearchRunId) =>
    store.db
      .prepare(`SELECT i.ticket FROM runs r LEFT JOIN research_job_inputs i ON i.run=r.id
      WHERE r.id=? AND r.project=?`)
      .get(runId, project);
  const predictionRows = Effect.fn("ResearchComputeService.predictionRows")(
    function* (
      jobId: JobId,
      artifacts: readonly (typeof ResearchArtifactsBody.Type)["artifact"][],
    ) {
      const artifact = artifacts.findLast((a) =>
        /^artifacts\/[a-f0-9]{32}\/predictions\.json$/.test(a.path),
      );
      if (!artifact?.sha256 || !artifact.sizeBytes || artifact.sizeBytes > 8192) return;
      const entry = manifestEntry(artifact);
      if (!entry) return;
      const { body } = yield* files.readArtifact(jobId, entry);
      return Option.getOrUndefined(decodePredictionRows(new TextDecoder().decode(body)));
    },
    Effect.orElseSucceed(() => undefined),
  );
  const runEvidence = (project: ResearchProjectId, runId: ResearchRunId) => {
    const run = store.ledger.run(project, runId);
    if (!run) throw Error("Unknown run");
    const job = store.ledger.runJob(run);
    const row = store.db
      .prepare("SELECT params,artifacts FROM research_job_inputs WHERE run=?")
      .get(runId);
    const inputs = row ? decodeInputs(row) : { params: {}, artifacts: [] };
    const recorded = new Map(inputs.artifacts.map((artifact) => [artifact.path, artifact]));
    const artifacts = (job?.artifacts ?? []).flatMap((path) => {
      const record = recorded.get(path);
      const entry = record && manifestEntry(record);
      return entry ? [entry] : [];
    });
    return { run, job, params: inputs.params, artifacts };
  };
  const getRunDetail = Effect.fn("ResearchComputeService.getRunDetail")(function* (
    project: ResearchProjectId,
    runId: ResearchRunId,
  ) {
    return yield* Effect.try({
      try: (): ResearchRunDetail => {
        const evidence = runEvidence(project, runId);
        return {
          ...evidence,
          spec: store.ledger.runSpec(runId),
          metrics: store.ledger.latestMetrics(runId),
          logAvailable: evidence.job?.logAvailable ?? evidence.job?.state === "running",
        };
      },
      catch: () =>
        new ResearchOperationError({ operation: "read research run detail in this project" }),
    });
  });
  const getArtifact = Effect.fn("ResearchComputeService.getArtifact")(function* (
    project: ResearchProjectId,
    runId: ResearchRunId,
    id: string,
    preview = false,
  ) {
    const { job, artifacts } = yield* Effect.try({
      try: () => runEvidence(project, runId),
      catch: () => new ResearchOperationError({ operation: "read research run manifest" }),
    });
    const artifact = artifacts.find((entry) => entry.id === id);
    if (!job || !artifact)
      return yield* new ResearchOperationError({ operation: "unknown research artifact" });
    return yield* files.readArtifact(job.id, artifact, preview);
  });
  const retryHeldCollection = Effect.fn("ResearchComputeService.retryHeldCollection")(function* (
    project: ResearchProjectId,
    runId: ResearchRunId,
  ) {
    const row = runTicket(project, runId);
    const run = store.ledger.run(project, runId);
    const job = run && store.ledger.runJob(run);
    const ticket = row?.ticket ? scheduler.status(String(row.ticket)) : undefined;
    if (
      !run?.endedAt ||
      !job ||
      !ticket ||
      ticket.native !== job.id ||
      (job.collectionStatus !== "failed" &&
        job.collectionStatus !== "partial" &&
        job.collectionStatus !== "pending")
    )
      return yield* new ResearchOperationError({
        operation: "no incomplete collection for this run",
      });
    const backend = scheduler.backendForTicket(String(row?.ticket));
    if (!backend)
      return yield* new ResearchOperationError({ operation: "research job backend unavailable" });
    const collection = yield* collectAttempt(backend, job.id, run.id, ticket.phase === "cancelled");
    return yield* store.write("retry research collection", project, () => {
      const details = saveAttempt(
        run,
        collection,
        !job.preempted,
        ticket.phase === "succeeded",
        job,
      );
      const collected = { ...job, ...details };
      store.ledger.putJob(project, collected);
      if (
        job.preempted ||
        (collection.fetchIncomplete &&
          !collection.receipts.some(({ entry }) => entry.operation !== "artifacts"))
      )
        return;
      const current = lookup(run.id);
      completeRun(current, String(ticket.phase), collection.fetchIncomplete, {
        gpuHours: current.gpuHours,
        usd: current.computeUsd ?? 0,
      });
    });
  });
  const retryCollection = Effect.fn("ResearchComputeService.retryCollection")(function* (
    project: ResearchProjectId,
    runId: ResearchRunId,
  ) {
    return yield* retryHeldCollection(project, runId);
  }, tickLock.withPermits(1));
  const jobLogs = Effect.fn("ResearchComputeService.jobLogs")(function* (
    project: ResearchProjectId,
    runId: ResearchRunId,
  ) {
    const row = runTicket(project, runId);
    if (!row)
      return yield* new ResearchOperationError({
        operation: "research run unavailable in this project",
      });
    const ticket = row.ticket == null ? undefined : scheduler.status(String(row.ticket));
    if (ticket?.phase === "budget-exhausted")
      return {
        text: "No configured backend could run this job within the reserved budget.",
        truncated: false,
        live: false,
      };
    if (
      ticket?.phase === "failed" &&
      scheduler.attempts(String(row.ticket)).at(-1)?.outcome === "staging-failed"
    )
      return {
        text: "Could not stage the job workspace. Check the source folder, backend workspace and rsync connection.",
        truncated: false,
        live: false,
      };
    if (!ticket?.native) return { text: "", truncated: false, live: false };
    const archived = store.db
      .prepare("SELECT text,truncated FROM research_job_logs WHERE job=? AND run=?")
      .get(ticket.native, runId);
    if (archived)
      return { text: String(archived.text), truncated: Boolean(archived.truncated), live: false };
    const backend = scheduler.backendForTicket(String(row.ticket));
    if (!backend)
      return yield* new ResearchOperationError({ operation: "research job backend unavailable" });
    return {
      ...(yield* readLog(backend, JobId.make(String(ticket.native)))),
      live: ticket.phase === "active",
    };
  }, tickLock.withPermits(1));
  const cancelJob = Effect.fn("ResearchComputeService.cancelJob")(
    function* (project: ResearchProjectId, runId: ResearchRunId) {
      yield* store.write("cancel research job in this project", project, () => {
        const row = runTicket(project, runId);
        if (!row?.ticket || store.ledger.run(project, runId)?.endedAt)
          throw Error("No queued job for this run");
        scheduler.cancel(String(row.ticket));
      });
      yield* tick();
    },
    Effect.mapError((error) =>
      error._tag === "ResearchOperationError"
        ? error
        : new ResearchOperationError({ operation: "cancel research job" }),
    ),
  );
  const checkAccountIdle = Effect.fn("ResearchComputeService.checkAccountIdle")(function* (
    provider: CloudProvider,
  ) {
    const tickets = store.db
      .prepare(
        "SELECT id FROM backend_queue WHERE phase IN ('active','submitting','uncertain','cancel-requested')",
      )
      .all();
    if (
      tickets.some(
        (row) => scheduler.backendForTicket(String(row.id))?.config.cloudProvider === provider,
      )
    )
      return yield* new ResearchOperationError({
        operation: "Finish or cancel active jobs before changing the cloud account",
      });
  });
  const connectCloudProvider = Effect.fn("ResearchComputeService.connectCloudProvider")(function* (
    input: CloudConnection,
  ) {
    yield* checkAccountIdle(input.provider);
    return yield* accounts.connectCloudProvider(input);
  }, tickLock.withPermits(1));
  const disconnectCloudProvider = Effect.fn("ResearchComputeService.disconnectCloudProvider")(
    function* (provider: CloudProvider) {
      yield* checkAccountIdle(provider);
      yield* accounts.disconnectCloudProvider(provider);
    },
    tickLock.withPermits(1),
  );
  return {
    submit,
    submitSeeds,
    prepareTrial,
    settleTrial,
    verifyLean,
    tick,
    sample,
    descriptions,
    listSshHosts,
    getBackendSetup,
    getCloudAccount: accounts.getCloudAccount,
    startColabSignIn: accounts.startColabSignIn,
    connectCloudProvider,
    disconnectCloudProvider,
    listBackendHealth,
    reload,
    save,
    remove,
    test,
    authorize,
    ingest,
    resolveGate,
    cancelBranch,
    canServe: (spec: ExperimentSpec) => fitBackends(spec).length > 0,
    requiredGpuHours: (spec: ExperimentSpec) => reservationFor(spec).hours,
    checkFit,
    canDirect: (id: ResearchProjectId) =>
      !stopped() && weeklyLlmUsd(id) < (store.ledger.project(id)?.budget.llmUsdPerWeek ?? 0),
    setSpendSettings,
    setStopped,
    getRunDetail,
    getArtifact,
    retryCollection,
    jobLogs,
    predictionRows,
    cancelJob,
  };
});
export class ResearchComputeService extends Context.Service<
  ResearchComputeService,
  Effect.Success<typeof make>
>()("t3/research/ResearchComputeService") {}
export const layer = Layer.effect(ResearchComputeService, make).pipe(
  Layer.provide(CloudAccounts.layer.pipe(Layer.provide(ServerSecretStore.layer))),
);
