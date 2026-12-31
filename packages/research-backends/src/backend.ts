// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodePath from "node:path";
import { cloudCommand } from "./cloudCommand.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodeTimersPromises from "node:timers/promises";
import { JobId, LiveRunMetrics, type BackendDescription } from "@t3tools/contracts/research";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { checkRay, rayStatus, stopRay, submitRay } from "./ray.ts";
import { launchProcess } from "./process.ts";
import { batchScript, batchStatus } from "./batch.ts";
import { manifest } from "./kubernetes.ts";
import {
  JobStagingError,
  validateConfig,
  maximumCost,
  checkJob,
  researchExecution,
  type Backend,
  type Job,
  type BackendConfig,
  type Status,
} from "./model.ts";
import { execute, quote, shell, transport, type Execute } from "./transport.ts";

const readLiveMetrics = Schema.decodeUnknownOption(Schema.fromJsonString(LiveRunMetrics));

export class ComputeBackend implements Backend {
  readonly config: BackendConfig;
  readonly run: Execute;
  readonly hostRun: Execute;
  private readonly rsyncArgs: readonly string[];
  private description: BackendDescription;
  private readonly cloudEnvironment: (() => Promise<Record<string, string>>) | undefined;
  constructor(
    config: BackendConfig,
    run = execute,
    cloudEnvironment?: () => Promise<Record<string, string>>,
  ) {
    validateConfig(config);
    this.cloudEnvironment = cloudEnvironment;
    this.config = config;
    this.run = run;
    const remote = transport(run, config.host, config);
    this.hostRun = remote.hostRun;
    this.rsyncArgs = remote.rsyncArgs;
    this.description = config.description;
  }
  describe() {
    return this.description;
  }
  updateHealth(data: Partial<Pick<BackendDescription, "queueDepth" | "gpusFree" | "healthy">>) {
    this.description = { ...this.description, ...data };
  }
  async checkConnection() {
    switch (this.config.description.kind) {
      case "local":
      case "ssh":
        await this.hostRun("hostname", []);
        if (this.config.containerRuntime && this.config.defaultImage) {
          await this.hostRun(this.config.containerRuntime, ["info"]);
        }
        break;
      case "slurm":
        await this.hostRun("sinfo", ["--version"]);
        break;
      case "pbs":
        await this.hostRun("qstat", ["--version"]);
        break;
      case "ray":
        await checkRay(this.config, this.hostRun);
        break;
      case "kubernetes":
        await this.hostRun("kubectl", ["version", "--client"]);
        if ((await this.kubectl(["auth", "can-i", "create", "jobs"])).trim() !== "yes")
          throw Error("Kubernetes job creation is forbidden");
        break;
      case "cloud":
        await this.cloud("check", this.config.workRoot, JSON.stringify(this.config));
        break;
    }
  }
  async checkWorkRoot() {
    await this.run("rsync", ["--version"]);
    if (this.config.host) await this.hostRun("rsync", ["--version"]);
    await this.hostRun("sh", [
      "-c",
      'set -e; mkdir -p -- "$1"; probe=$(mktemp "$1/.mulagent-probe-XXXXXXXX"); trap \'rm -f -- "$probe"\' EXIT; printf "probe\\n" > "$probe"; rm -- "$probe"; trap - EXIT',
      "sh",
      this.config.workRoot,
    ]);
    return undefined;
  }
  private dir(id: JobId) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid job id");
    return this.config.workRoot + "/" + id;
  }
  private remote(path: string) {
    return this.config.host ? this.config.host + ":" + path : path;
  }
  private kubectl(args: string[], input?: string) {
    return this.hostRun("kubectl", ["-n", this.config.namespace ?? "default", ...args], input);
  }
  async cloud(action: string, dir: string, input?: string) {
    const env = await this.cloudEnvironment?.();
    try {
      return await this.run(
        "python3",
        cloudCommand(action, dir, this.config.cloudProvider),
        input,
        undefined,
        env,
      );
    } catch {
      throw Error("Cloud provider command failed");
    }
  }
  private async metadata(id: JobId): Promise<{
    native: string;
    files: string[];
    runId?: Job["runId"];
    execution?: Status["execution"];
    network?: Status["network"];
  }> {
    return JSON.parse(await this.hostRun("cat", [this.dir(id) + "/metadata"]));
  }
  private async stageWorkspace(dir: string, src: string, resumeFrom?: JobId) {
    const c = this.config;
    const work = dir + "/work";
    if (!c.host && (dir.startsWith(src + "/") || src === "/"))
      throw Error("workRoot must be outside the source tree");
    await this.hostRun("mkdir", ["-p", c.workRoot]);
    await this.hostRun("mkdir", ["-m", "700", dir]);
    await this.hostRun("mkdir", [work]);
    await this.run("rsync", [
      ...this.rsyncArgs,
      "-rlt",
      "--safe-links",
      "--protect-args",
      "--exclude=.git",
      "--exclude=.ssh",
      "--exclude=.aws",
      "--exclude=.kube",
      "--exclude=.t3",
      "--exclude=.gnupg",
      "--exclude=.env*",
      "--exclude=/.mulagent-output",
      "--exclude=node_modules",
      "--",
      src + "/",
      this.remote(work + "/"),
    ]);
    if (resumeFrom) {
      if (c.description.kind === "cloud") await this.cloud("fetch", this.dir(resumeFrom));
      const previous = this.dir(resumeFrom) + "/work/.checkpoints";
      await this.hostRun("sh", [
        "-c",
        "if test -d " +
          quote(previous) +
          "; then " +
          shell(["rsync", "-rlt", "--safe-links", "--", previous + "/", work + "/.checkpoints/"]) +
          "; fi",
      ]);
    }
    await this.hostRun("touch", [dir + "/log"]);
  }
  async submit(j: Job, id = JobId.make(NodeCrypto.randomUUID()), resumeFrom?: JobId) {
    const c = this.config,
      kind = c.description.kind;
    checkJob(c, j);
    const execution = j.runId ? researchExecution(c, j.resources) : undefined;
    const network = j.network ?? c.network;
    if (execution?.execution === "container")
      j = {
        ...j,
        resources: { ...j.resources, image: execution.image },
        ...(network ? { network } : {}),
      };
    if (j.runId && kind === "cloud" && j.resources.preemptibleOk)
      j = { ...j, artifacts: [...j.artifacts, ".checkpoints"] };
    const dir = this.dir(id),
      work = dir + "/work",
      src = NodePath.resolve(j.cwd);
    if (j.runId) {
      const sandboxWork =
        kind === "cloud"
          ? c.cloudProvider === "modal"
            ? "/data/work/"
            : c.cloudProvider === "hf"
              ? "/tmp/mulagent/work/"
              : c.cloudProvider === "colab"
                ? "/content/work/"
                : ""
          : kind !== "kubernetes" && j.resources.image
            ? "/work/"
            : work + "/";
      const receipt = j.env?.MULAGENT_RECEIPT_DIR;
      j = {
        ...j,
        env: {
          ...j.env,
          MULAGENT_ATTEMPT_ID: id,
          ...(receipt ? { MULAGENT_RECEIPT_DIR: sandboxWork + receipt } : {}),
          ...(kind === "kubernetes" || kind === "cloud"
            ? { MULAGENT_CHECKPOINT_DIR: sandboxWork + ".checkpoints" }
            : {}),
        },
      };
    }
    await this.stageWorkspace(dir, src, resumeFrom).catch((cause) => {
      throw new JobStagingError({ cause });
    });
    const writeMetadata = (native: string) =>
      this.hostRun(
        "sh",
        ["-c", "umask 077; cat > " + quote(dir + "/metadata")],
        JSON.stringify({
          native,
          files: [...j.artifacts, ...(j.metrics ?? [])],
          runId: j.runId,
          execution: execution?.execution,
          network: network ?? execution?.network,
        }),
      );
    if (c.cloudProvider === "colab" || c.cloudProvider === "hf")
      await writeMetadata("mulagent-" + id);
    let native: string;
    if (kind === "slurm" || kind === "pbs") {
      native = (
        await this.hostRun(
          kind === "slurm" ? "sbatch" : "qsub",
          kind === "slurm" ? ["--parsable"] : [],
          batchScript(c, j, work),
        )
      )
        .trim()
        .split(";")[0]!;
      if (!/^[0-9]+(?:\.[\w.-]+)?$/.test(native)) throw Error("Unexpected batch job id");
    } else if (kind === "ray") {
      native = "ma-" + id;
      await writeMetadata(native);
      await submitRay(c, this.hostRun, id, dir, j);
      return id;
    } else if (kind === "kubernetes") {
      native = "ma-" + id;
      await this.kubectl(["create", "-f", "-"], JSON.stringify(manifest(c, j, native, work)));
    } else if (kind === "cloud") {
      native = (
        await this.cloud(
          "submit",
          dir,
          JSON.stringify({ job: j, config: c, maximumCost: maximumCost(c, j.resources) }),
        )
      ).trim();
    } else {
      native = await launchProcess(this.hostRun, c, j, dir, id);
      if (!/^\d+$/.test(native)) throw Error("Invalid process id");
    }
    if (c.cloudProvider !== "colab") await writeMetadata(native);
    return id;
  }
  async status(id: JobId, options?: { includeProgress: boolean }): Promise<Status> {
    const dir = this.dir(id),
      m = await this.metadata(id),
      kind = this.config.description.kind;
    const base = {
      id,
      backendId: this.description.id,
      nativeId: m.native,
      ...(m.runId ? { runId: m.runId } : {}),
      ...(m.execution ? { execution: m.execution, network: m.network } : {}),
      nodes: [],
    };
    const local = kind === "local" || kind === "ssh";
    const timing = local
      ? (
          await this.hostRun("sh", [
            "-c",
            'for file do cat "$file" 2>/dev/null || echo; echo; done',
            "sh",
            dir + "/started",
            dir + "/ended",
          ])
        ).split(/\r?\n/)
      : [];
    const asTime = (value: string | undefined) =>
      value?.trim() && /^\d+(\.\d+)?$/.test(value)
        ? DateTime.formatIso(DateTime.makeUnsafe(Number(value) * 1000))
        : undefined;
    const startedAt = asTime(timing[0]),
      endedAt = asTime(timing[1]);
    Object.assign(base, { ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}) });
    // Reuse the cancellation probe. A full artifact fetch can download checkpoints
    // and is unavailable while cloud jobs run.
    const probe = (
      await this.hostRun("sh", [
        "-c",
        `if test -f "$1/cancelled"; then echo cancelled
elif test "$2" = live; then
  d="$1/work/.mulagent-output"
  if test ! -L "$1/work" && test ! -L "$d" && test ! -L "$d/progress.json" && test -f "$d/progress.json"; then
    printf 'file:'
    head -c 512 "$d/progress.json" 2>/dev/null | tr -d '\r\n'
    echo
  fi
  tail -c 65536 "$1/log" 2>/dev/null | LC_ALL=C awk '/^::mulagent::[{].*[}]$/ && length <= 512 { sub(/^::mulagent::/, ""); last=$0 } END { print last }' || :
fi`,
        "sh",
        dir,
        options?.includeProgress && m.runId ? "live" : "",
      ])
    ).trim();
    if (probe === "cancelled") return { ...base, state: "cancelled" };
    let latest: typeof LiveRunMetrics.Type | undefined;
    for (const reading of probe.split("\n")) {
      if (!reading) continue;
      const metrics = readLiveMetrics(reading.replace(/^file:/, ""));
      if (metrics._tag === "Some" && (!latest || metrics.value.samples > latest.samples))
        latest = metrics.value;
    }
    if (latest) Object.assign(base, { live: latest });
    if (kind === "slurm" || kind === "pbs")
      return { ...base, ...(await batchStatus(kind, this.hostRun, m.native)) };
    if (kind === "ray") return { ...base, ...(await rayStatus(this.config, this.hostRun, id)) };
    if (kind === "kubernetes") {
      const s = JSON.parse(await this.kubectl(["get", "job", m.native, "-o", "json"])).status ?? {};
      return {
        ...base,
        ...(s.startTime ? { startedAt: s.startTime } : {}),
        ...(s.completionTime ? { endedAt: s.completionTime } : {}),
        state: s.succeeded
          ? "succeeded"
          : s.conditions?.some(
                (v: { type: string; status: string }) => v.type === "Failed" && v.status === "True",
              )
            ? "failed"
            : s.active
              ? "running"
              : "queued",
      };
    }
    if (kind === "cloud") return { ...base, ...JSON.parse(await this.cloud("status", dir)) };
    const out = (
      await this.hostRun("sh", [
        "-c",
        "if test -f " +
          quote(dir + "/exit") +
          "; then cat " +
          quote(dir + "/exit") +
          "; elif " +
          this.ownsProcess(id, m.native) +
          "; then echo running; else echo unknown; fi",
      ])
    ).trim();
    return /^\d+$/.test(out)
      ? { ...base, state: out === "0" ? "succeeded" : "failed", exitCode: Number(out) }
      : { ...base, state: out === "running" ? "running" : "unknown" };
  }
  private ownsProcess(id: JobId, pid: string) {
    if (!/^\d+$/.test(pid)) throw Error("Invalid process id");
    return (
      "grep -zFxq " +
      quote("MULAGENT_JOB_ID=" + id) +
      " " +
      quote("/proc/" + pid + "/environ") +
      " 2>/dev/null"
    );
  }
  async cancel(id: JobId) {
    const { native } = await this.metadata(id),
      kind = this.config.description.kind,
      dir = this.dir(id);
    if (["cancelled", "failed", "succeeded"].includes((await this.status(id)).state)) return;
    if (kind === "kubernetes") await this.kubectl(["delete", "job", native]);
    else if (kind === "ray") await stopRay(this.config, this.hostRun, id);
    else if (kind === "cloud") await this.cloud("cancel", dir);
    else if (kind === "slurm" || kind === "pbs")
      await this.hostRun(kind === "slurm" ? "scancel" : "qdel", [native]);
    else
      await this.hostRun("sh", [
        "-c",
        this.ownsProcess(id, native) + " && /bin/kill -TERM -- " + native,
      ]);
    await this.hostRun("touch", [dir + "/cancelled"]);
  }
  async *logs(id: JobId, { follow, tailBytes }: { follow: boolean; tailBytes?: number }) {
    const dir = this.dir(id);
    let offset = 0;
    const decoder = new TextDecoder();
    let state = await this.status(id);
    if (tailBytes !== undefined) {
      const size = Number(
        (await this.hostRun("wc", ["-c", "--", dir + "/log"])).trim().split(/\s+/)[0],
      );
      offset = Math.max(0, size - tailBytes);
    }
    for (;;) {
      const encoded = await this.hostRun("sh", [
        "-c",
        "set -e; dd if=" +
          quote(dir + "/log") +
          " iflag=skip_bytes,count_bytes skip=" +
          offset +
          " count=65536 status=none | base64",
      ]);
      const bytes = Buffer.from(encoded, "base64");
      offset += bytes.length;
      if (bytes.length) yield decoder.decode(bytes, { stream: true });
      if (bytes.length === 65536) continue;
      if (!follow || !["running", "queued"].includes(state.state)) break;
      await NodeTimersPromises.setTimeout(1000);
      state = await this.status(id);
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  }
  async fetch(id: JobId, dest: string) {
    const dir = this.dir(id),
      { files } = await this.metadata(id);
    if (this.config.description.kind === "cloud") {
      const { state } = await this.status(id);
      if (!["succeeded", "failed", "cancelled"].includes(state))
        throw Error("Cloud artifacts are available after the job finishes");
      await this.cloud("fetch", dir);
    }
    await NodeFSP.mkdir(dest, { recursive: true });
    if (files.length)
      await this.run(
        "rsync",
        [
          ...this.rsyncArgs,
          "-rt",
          "--recursive",
          "--protect-args",
          "--ignore-missing-args",
          "--no-links",
          "--from0",
          "--files-from=-",
          "--",
          this.remote(dir + "/work/"),
          NodePath.resolve(dest) + "/",
        ],
        files.join("\0") + "\0",
      );
  }
}
