import * as NodeSqlite from "node:sqlite";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Tests use private, disposable OS directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import { BackendId, JobId, ResearchRunId } from "@t3tools/contracts/research";
import { it, expect } from "vite-plus/test";
import { ComputeBackend } from "./backend.ts";
import { batchScript, batchStatus, parsePbs } from "./batch.ts";
import {
  BackendConfigError,
  canServe,
  checkJob,
  maximumCost,
  parseConfig,
  type BackendConfig,
  type Job,
  type Backend,
  type Status,
} from "./model.ts";
import { slurmNodes, pbsNodes } from "./monitor.ts";
import { Scheduler } from "./scheduler.ts";
import { manifest } from "./kubernetes.ts";

function config(kind: BackendConfig["description"]["kind"] = "slurm"): BackendConfig {
  return {
    description: {
      id: BackendId.make(kind),
      kind,
      label: kind,
      gpusTotal: 8,
      nodes: 2,
      healthy: true,
      preemptible: false,
      usdPerGpuHour: 1,
    },
    workRoot: "/var/tmp/mulagent",
    maxConcurrent: 1,
    spendCapUsd: 12,
    gpuMemGb: 40,
    memGbPerNode: 128,
    cpusPerNode: 32,
  };
}
const job: Job = {
  command: ["python", "space ' file.py", "$(false)"],
  cwd: "/tmp/source",
  artifacts: ["out"],
  resources: { gpus: 8, nodes: 2, hours: 1.5, cpus: 4, memGb: 16, preemptibleOk: true },
};

it("requires a research sandbox or explicit bare opt-in and forwards the selected network", async () => {
  const research = {
    ...job,
    resources: { ...job.resources, nodes: 1, gpus: 4 },
    runId: ResearchRunId.make("research-run"),
  };
  const c = config();
  expect(() => checkJob(c, research)).toThrow("research sandbox");
  expect(() => checkJob({ ...c, allowBare: true }, research)).not.toThrow();
  const scripts: string[] = [];
  const execute = async (program: string, _args: readonly string[], input?: string) => {
    if (program === "sbatch") {
      scripts.push(input!);
      return "123";
    }
    return "";
  };
  const container = { ...c, containerRuntime: "docker" as const, defaultImage: "research:test" };
  await new ComputeBackend(container, execute).submit(research);
  await new ComputeBackend(
    { ...container, networks: ["receipts"], network: "receipts" },
    execute,
  ).submit(research);
  expect(scripts[0]).toContain("'docker' 'run' '--rm' '--network' 'none'");
  expect(scripts[0]).toContain("research:test");
  expect(scripts[1]).toContain("'docker' 'run' '--rm' '--network' 'receipts'");
  expect(() => checkJob(container, { ...research, network: "unapproved" })).toThrow("allowlist");
});

it("reserves whole minutes and the full GPU shape for Hugging Face Jobs", () => {
  const cfg = {
    ...config("cloud"),
    description: { ...config("cloud").description, accelerator: "l4x4", nodes: 1, gpusTotal: 4 },
    cloudProvider: "hf" as const,
    defaultImage: "train:v1",
  };
  const request = { gpus: 4, hours: 61 / 3600, preemptibleOk: true };
  expect(maximumCost(cfg, request)).toBeCloseTo((4 * 2) / 60);
  expect(canServe(cfg, request)).toBe(true);
  expect(canServe(cfg, { ...request, gpus: 1 })).toBe(false);
  expect(canServe(cfg, { ...request, image: "other:v1" })).toBe(false);
  expect(() => new ComputeBackend({ ...cfg, isolatedNetwork: true })).toThrow(BackendConfigError);
});

it("quotes experiment arguments and requests per-node resources and a shared rendezvous", () => {
  const c = {
    ...config(),
    description: { ...config().description, usdPerGpuHour: 0 },
    partition: "a100",
    account: "science",
    qos: "low",
  };
  const s = batchScript(c, job, "/jobs/a/work");
  for (const flag of [
    "--nodes=2",
    "--ntasks-per-node=1",
    "--gpus-per-node=4",
    "--time=01:30:00",
    "--partition=a100",
    "--account=science",
    "--qos=low",
    "--requeue",
  ])
    expect(s).toContain("#SBATCH " + flag + "\n");
  expect(s).toContain("'space '\\'' file.py' '$(false)'");
  expect(s).toContain("srun --ntasks-per-node=1");
  expect(s).toContain('--node-rank="$SLURM_NODEID"');
  expect(() => batchScript({ ...c, partition: "a\nwhoami" }, job, "/jobs/a/work")).toThrow();
  expect(batchScript(config("pbs"), job, "/jobs/a/work")).toContain(
    "#PBS -l select=2:ngpus=4:ncpus=4:mem=16384mb",
  );
  expect(canServe(c, { ...job.resources, nodes: 1 })).toBe(false);
});
it("reads queue estimates and distinguishes preemption from an absent accounting row", async () => {
  expect(
    await batchStatus(
      "slurm",
      async (_p, args) =>
        args.includes("--start")
          ? "2026-11-20T10:00:00"
          : "9|RUNNING|gpu01\n10|PENDING|\n11|PENDING|",
      "11",
    ),
  ).toMatchObject({ state: "queued", queuePosition: 2, estimatedStart: "2026-11-20T10:00:00" });
  expect(
    await batchStatus(
      "slurm",
      async (p) => (p === "sacct" ? "11|PREEMPTED|0:15|gpu01|" : ""),
      "11",
    ),
  ).toMatchObject({ state: "failed", preempted: true });
  expect((await batchStatus("slurm", async () => "", "11")).state).toBe("unknown");
  expect(
    parsePbs(
      '{"Jobs":{"11.server":{"job_state":"F","Exit_status":2,"exec_host":"gpu01/0+gpu01/1"}}}',
      "11.server",
    ),
  ).toEqual({ state: "failed", exitCode: 2, nodes: ["gpu01"] });
});
it("excludes unavailable devices from node reports", () => {
  expect(
    slurmNodes("node01 mix gpu:a100:4(S:0-1) gpu:a100:2(IDX:0-1)\nnode02 drain gpu:4 (null)").map(
      (n) => n.freeGpus,
    ),
  ).toEqual([2, 0]);
  expect(
    pbsNodes(
      '{"nodes":{"n1":{"state":"free","resources_available":{"ngpus":8},"resources_assigned":{"ngpus":2}}}}',
    )[0]?.freeGpus,
  ).toBe(6);
});
it("uses the requested image and exposes only the job workspace and log from the PVC", () => {
  const m = manifest(
    { ...config("kubernetes"), workspaceClaim: "runs" },
    { ...job, resources: { hours: 0.5, gpus: 1, image: "test:v1" } },
    "ma-123",
    "/runs/123/work",
  );
  expect(m.spec.activeDeadlineSeconds).toBe(1800);
  expect(m.spec.template.spec.containers[0]).toMatchObject({
    image: "test:v1",
    resources: { limits: { "nvidia.com/gpu": 1 } },
    volumeMounts: [{ subPath: "123/work" }, { subPath: "123/log" }],
  });
});
it("decodes YAML and JSON and rejects repeat backend ids", () => {
  const c = config();
  expect(parseConfig("backends:\n  - " + JSON.stringify(c))).toEqual([c]);
  expect(() => parseConfig(JSON.stringify({ backends: [c, c] }))).toThrow("Duplicate");
  expect(() => parseConfig(JSON.stringify({ backends: [config("ssh")] }))).toThrow(
    "SSH destination",
  );
});
function fixture(id: string, usd: number, queueDepth: number) {
  const c = config();
  const description = { ...c.description, id: BackendId.make(id), usdPerGpuHour: usd, queueDepth };
  const jobs: Job[] = [];
  let state: Pick<Status, "state" | "preempted"> = { state: "running" };
  const b: Backend = {
    config: { ...c, description, queueMinutesPerJob: 60, spendCapUsd: 3 },
    describe: () => description,
    submit: async (j, id) => {
      jobs.push(j);
      return id ?? JobId.make("1");
    },
    status: async (id) => ({ id, backendId: description.id, nodes: [], ...state }),
    cancel: async () => {},
    fetch: async () => {},
    async *logs() {
      yield "";
    },
  };
  return {
    b,
    jobs,
    setStatus(v: typeof state) {
      state = v;
    },
  };
}
it("prioritizes jobs, prices queue wait, and preserves reservations across scheduler restarts", async () => {
  const a = fixture("busy", 0.1, 4),
    b = fixture("ready", 1, 0);
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const s = new Scheduler([a.b, b.b], db),
    j = { ...job, resources: { gpus: 1, hours: 1 } };
  const inFlight = s.enqueue(j);
  const first = s.enqueue({ ...j, env: { FIRST: "yes" } }, 10);
  await Promise.all([s.tick(), s.tick()]);
  expect(b.jobs.map((j) => j.env)).toEqual([{ FIRST: "yes" }]);
  expect(a.jobs).toHaveLength(1);
  b.setStatus({ state: "failed", preempted: true });
  a.setStatus({ state: "succeeded" });
  const held = s.enqueue(j, 0, 0, true);
  s.release(held);
  await new Scheduler([a.b, b.b], db).tick((ticket) => ticket !== first && ticket !== held);
  expect(s.status(first)?.phase).toBe("waiting");
  expect(s.status(held)?.phase).toBe("waiting");
  expect(s.status(inFlight)?.phase).toBe("succeeded");
  expect(b.jobs).toHaveLength(1);
  await new Scheduler([a.b, b.b], db).tick();
  expect(s.status(first)?.phase).toBe("active");
  expect(s.attempts(first)).toMatchObject([
    { backend: "ready", outcome: "preempted" },
    { backend: "ready" },
  ]);
  expect(() => s.enqueue({ ...j, resources: { gpus: 80, hours: 1 } })).toThrow();
});
it("reserves the full wall time before dispatch and never spends a second attempt past the cap", async () => {
  const a = fixture("only", 3, 0);
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const s = new Scheduler([a.b], db);
  const t = s.enqueue({ ...job, resources: { gpus: 1, hours: 1 } });
  await s.tick();
  a.setStatus({ state: "failed", preempted: true });
  await s.tick();
  expect(a.jobs).toHaveLength(1);
  expect(s.status(t)?.phase).toBe("budget-exhausted");
});
it("releases capacity after a staging failure but preserves uncertain submissions", async () => {
  const c = { ...config(), spendCapUsd: 1 };
  const input = { ...job, resources: { gpus: 1, hours: 1 } };
  let failAt = "rsync";
  const backend = new ComputeBackend(c, async (program) => {
    if (program === failAt) throw Error("lost connection");
    return "";
  });
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const queue = new Scheduler([backend], db);
  const first = queue.enqueue(input);
  await expect(queue.tick()).rejects.toThrow("Backend operations failed");
  expect(queue.status(first)).toMatchObject({ phase: "failed", native: null });
  expect(queue.hasOutstandingWork(c.description.id)).toBe(false);

  failAt = "sbatch";
  const second = queue.enqueue(input);
  await expect(queue.tick()).rejects.toThrow("Backend operations failed");
  expect(queue.status(second)?.phase).toBe("uncertain");
  expect(queue.hasOutstandingWork(c.description.id)).toBe(true);
  expect(() => queue.enqueue(input)).toThrow("budget");
});

it("uses the original adapter for assigned jobs and the edited adapter for new jobs", async () => {
  const original = fixture("cluster", 0, 0);
  const edited = fixture("cluster", 1, 0);
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const backends = [original.b];
  const restore = (config: BackendConfig) => {
    expect(config).toEqual(original.b.config);
    return original.b;
  };
  const running = new Scheduler(backends, db, restore);
  const input = { ...job, resources: { gpus: 1, hours: 1 } };
  const first = running.enqueue(input);
  await running.tick();
  backends[0] = edited.b;
  const second = running.enqueue(input);

  original.setStatus({ state: "succeeded" });
  const resumed = new Scheduler(backends, db, restore);
  await resumed.tick();
  expect(resumed.status(first)?.phase).toBe("succeeded");
  expect(resumed.status(second)?.phase).toBe("active");
  expect(original.jobs).toHaveLength(1);
  expect(edited.jobs).toHaveLength(1);
});
it("executes a local job, resumes status, reads its log and fetches only requested files", async () => {
  const root = await NodeFSP.mkdtemp(NodeOS.tmpdir() + "/ma-test-");
  try {
    const src = root + "/source",
      dest = root + "/out";
    await NodeFSP.mkdir(src);
    await NodeFSP.writeFile(src + "/input", "input");
    const c = { ...config("local"), workRoot: root + "/jobs" };
    const id = await new ComputeBackend(c).submit({
      command: ["sh", "-c", 'cat input; echo "$RESULT" > metric.json'],
      cwd: src,
      resources: { gpus: 0, hours: 0.01 },
      env: { RESULT: "42" },
      artifacts: [],
      metrics: ["metric.json"],
    });
    const resumed = new ComputeBackend(c);
    let output = "";
    for await (const chunk of resumed.logs(id, { follow: true })) output += chunk;
    expect(output).toBe("input");
    expect((await resumed.status(id)).state).toBe("succeeded");
    await resumed.fetch(id, dest);
    expect(await NodeFSP.readdir(dest)).toEqual(["metric.json"]);
    expect(await NodeFSP.readFile(dest + "/metric.json", "utf8")).toBe("42\n");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("uses the same gateway for remote commands, staging and artifact retrieval", async () => {
  const gateway = {
    ...config(),
    host: "alice@127.0.0.1",
    sshPort: 2201,
    sshHostKeyAlias: "192.0.2.20",
    sshJumpHost: "alice@ntu-gateway:2222,internal",
  };
  const transfers: string[] = [];
  const backend = new ComputeBackend(gateway, async (program, args) => {
    if (program === "rsync") {
      expect(args[0]).toBe("-e");
      transfers.push(args[1]!);
      return "";
    }
    expect(program).toBe("ssh");
    expect(args.slice(-8, -1)).toEqual([
      "2201",
      "-o",
      "HostKeyAlias=192.0.2.20",
      "-J",
      gateway.sshJumpHost,
      "--",
      gateway.host,
    ]);
    expect(args.at(-9)).toBe("-p");
    return args.at(-1)?.startsWith("'cat'") ? JSON.stringify({ files: ["out"] }) : "123";
  });
  const id = await backend.submit(job);
  await backend.fetch(id, NodeOS.tmpdir());
  expect(transfers).toHaveLength(2);
  expect(transfers[0]).toBe(transfers[1]);
  expect(transfers[0]).toContain(
    "'-p' '2201' '-o' 'HostKeyAlias=192.0.2.20' '-J' 'alice@ntu-gateway:2222,internal'",
  );
  expect(() =>
    parseConfig(JSON.stringify({ backends: [{ ...gateway, sshPort: "22 -V" }] })),
  ).toThrow();
  for (const invalid of [
    { sshPort: 0 },
    { sshPort: 65536 },
    { sshPort: 1.5 },
    { sshHostKeyAlias: "-F" },
    { sshHostKeyAlias: "box\nProxyCommand=x" },
    { sshHostKeyAlias: "box;id" },
    { sshJumpHost: "admin@-F" },
    { sshJumpHost: "box,other:65536" },
    { sshJumpHost: "box -o" },
    { sshJumpHost: "box,$(id)" },
  ]) {
    const bad = { ...gateway, ...invalid };
    expect(() => new ComputeBackend(bad)).toThrow("Invalid SSH destination");
    expect(() => parseConfig(JSON.stringify({ backends: [bad] }))).toThrow();
  }
});

it("round trips remote argv and submission stdin through one SSH shell boundary", async () => {
  const { transport, execute } = await import("./transport.ts");
  const { hostRun: remote } = transport(async (program, args, input) => {
    expect(program).toBe("ssh");
    expect(args.slice(-3, -1)).toEqual(["--", "research@login"]);
    return execute("sh", ["-c", args.at(-1)!], input);
  }, "research@login");
  expect(await remote("printf", ["%s", "x ' $(echo wrong)"])).toBe("x ' $(echo wrong)");
  expect(await remote("cat", [], "#!/bin/sh\nprintf '%s' ok")).toBe("#!/bin/sh\nprintf '%s' ok");
});
it("cancels a local process and reports its terminal state after reopening the backend", async () => {
  const root = await NodeFSP.mkdtemp(NodeOS.tmpdir() + "/ma-stop-");
  try {
    await NodeFSP.mkdir(root + "/source");
    const c = { ...config("local"), workRoot: root + "/jobs", allowBare: true };
    const b = new ComputeBackend(c);
    const id = await b.submit({
      command: ["sleep", "120"],
      runId: ResearchRunId.make("live"),
      resources: { gpus: 0, hours: 1 },
      cwd: root + "/source",
      artifacts: [],
    });
    const log = c.workRoot + "/" + id + "/log";
    await NodeFSP.appendFile(
      log,
      '::mulagent::{"samples":2,"step":3,"trainLoss":0.3,"extra":"private"}\n::mulagent::cancelled\n',
    );
    const progress = await b.status(id, { includeProgress: true });
    const outputDir = c.workRoot + "/" + id + "/work/.mulagent-output";
    await NodeFSP.mkdir(outputDir);
    await NodeFSP.writeFile(
      outputDir + "/progress.json",
      JSON.stringify({ samples: 4, step: 6, holdout: 0.75 }),
    );
    await NodeFSP.writeFile(log, "no metrics in this log");
    const fromFile = await b.status(id, { includeProgress: true });
    await b.cancel(id);
    expect(fromFile.live).toEqual({ samples: 4, step: 6, holdout: 0.75 });
    expect(progress.state).toBe("running");
    expect(progress.live).toEqual({ samples: 2, step: 3, trainLoss: 0.3 });
    expect((await new ComputeBackend(c).status(id)).state).toBe("cancelled");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("preserves sandbox and retry settings and rejects invalid network or retry policies", () => {
  const backend = {
    ...config(),
    containerRuntime: "docker",
    networks: ["private"],
    network: "private",
    allowBare: false,
    isolatedNetwork: false,
    preemptionRetries: 0,
  };
  const parse = (value: unknown) => parseConfig(JSON.stringify({ backends: [value] }));
  expect(parse(backend)).toEqual([backend]);
  for (const change of [
    { network: "other" },
    { containerRuntime: undefined },
    { preemptionRetries: -1 },
    { description: config("kubernetes").description },
  ]) {
    expect(() => parse({ ...backend, ...change })).toThrow(BackendConfigError);
  }
});

it("records a dedicated Colab VM and open network in research job metadata", async () => {
  const base = config("cloud");
  const cfg: BackendConfig = {
    ...base,
    cloudProvider: "colab",
    description: { ...base.description, nodes: 1, gpusTotal: 1, accelerator: "T4" },
  };
  const metadata: string[] = [];
  const backend = new ComputeBackend(cfg, async (program, args, stdin) => {
    if (program === "sh" && args.at(-1)?.includes("/metadata")) metadata.push(stdin!);
    if (program === "cat") return metadata[0]!;
    if (args.at(-2) === "status") return '{"state":"running"}';
    return "";
  });
  const research = { ...job, resources: { hours: 1, gpus: 1 }, runId: ResearchRunId.make("run") };
  const id = await backend.submit(research);
  expect(await backend.status(id)).toMatchObject({
    execution: "vm",
    network: "open",
    nativeId: "mulagent-" + id,
  });
  expect(canServe(cfg, { ...research.resources, image: "custom:image" })).toBe(false);
  expect(
    () =>
      new ComputeBackend({ ...cfg, description: { ...cfg.description, accelerator: "invalid" } }),
  ).toThrow("supported GPU");
});

it("submits Ray jobs without exposing run credentials in dashboard data and recovers by submission ID", async () => {
  const ray = {
    ...config("ray"),
    description: { ...config("ray").description, nodes: 1 },
    endpoint: "http://127.0.0.1:8265",
    allowBare: true,
  };
  expect(() => new ComputeBackend({ ...ray, allowBare: false })).toThrow(BackendConfigError);
  expect(() => new ComputeBackend({ ...ray, endpoint: "https://user:pass@host" })).toThrow(
    BackendConfigError,
  );
  const id = JobId.make("11111111-1111-1111-1111-111111111111");
  let metadata = "";
  let script = "";
  let submitted = "";
  const run = async (program: string, args: readonly string[], input?: string) => {
    if (program === "cat") return metadata;
    if (program === "sh" && args.at(-1)?.endsWith("ray-job.sh")) script = input!;
    if (program === "sh" && args[1]?.includes("/metadata")) metadata = input!;
    if (program === "python3") {
      if (args.at(-2) === "jobs/") {
        submitted = input!;
        return JSON.stringify({ submission_id: "ma-" + id });
      }
      if (args.at(-2) === "jobs/ma-" + id)
        return '{"status":"SUCCEEDED","driver_exit_code":0,"start_time":1000,"end_time":2000}';
    }
    return "";
  };
  await new ComputeBackend(ray, run).submit(
    {
      ...job,
      runId: ResearchRunId.make("ray-test"),
      env: { MULAGENT_TOKEN: "private-run-token" },
      resources: { ...job.resources, nodes: 1 },
    },
    id,
  );
  expect(script).toContain("private-run-token");
  expect(submitted).not.toContain("private-run-token");
  expect(JSON.parse(submitted)).toMatchObject({
    submission_id: "ma-" + id,
    entrypoint_num_cpus: 4,
    entrypoint_num_gpus: 8,
    entrypoint_memory: 16 * 1024 ** 3,
  });
  expect(await new ComputeBackend(ray, run).status(id)).toMatchObject({
    state: "succeeded",
    exitCode: 0,
    startedAt: "1970-01-01T00:00:01.000Z",
    endedAt: "1970-01-01T00:00:02.000Z",
  });
});
