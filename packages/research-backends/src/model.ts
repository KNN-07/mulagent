import {
  BackendConfig as ContractBackendConfig,
  ColabGpuTypes,
  isRayDashboardUrl,
  hasBackendSshOptions,
  isBackendSshOptions,
  ResourceRequest,
  researchExecution,
  type BackendDescription,
  type JobId,
  type JobStatus,
  type ResearchRunId,
} from "@t3tools/contracts/research";
import * as S from "effect/Schema";
import { parse } from "yaml";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodePath from "node:path";

export const BackendConfig = ContractBackendConfig;
export type BackendConfig = typeof BackendConfig.Type;
export class BackendConfigError extends S.TaggedError<BackendConfigError>()("BackendConfigError", {
  message: S.String,
}) {}

const decodeConfig = S.decodeUnknownSync(S.Struct({ backends: S.Array(BackendConfig) }), {
  onExcessProperty: "error",
});
const isResourceRequest = S.is(ResourceRequest);

export function parseConfig(source: string) {
  const configs = decodeConfig(parse(source)).backends;
  const ids = new Set<string>();
  for (const c of configs) {
    validateConfig(c);
    if (ids.has(c.description.id))
      throw new BackendConfigError({ message: "Duplicate backend id" });
    ids.add(c.description.id);
  }
  return configs;
}
export function validateConfig(c: BackendConfig) {
  const d = c.description;
  if (
    ![
      c.gpusPerNode ?? 0,
      c.baseUsdPerHour ?? 0,
      c.gpuMemGb ?? 0,
      c.cpusPerNode ?? 0,
      c.memGbPerNode ?? 0,
      d.maxWallHours ?? 0,
    ].every((v) => Number.isFinite(v) && v >= 0) ||
    !NodePath.isAbsolute(c.workRoot) ||
    !/^\/[A-Za-z0-9._/-]+$/.test(c.workRoot) ||
    c.workRoot.split("/").includes("..") ||
    c.maxConcurrent < 1 ||
    (c.preemptionRetries ?? 1) < 0 ||
    ![c.spendCapUsd, d.usdPerGpuHour, c.queueMinutesPerJob ?? 0].every(
      (v) => Number.isFinite(v) && v >= 0,
    )
  )
    throw new BackendConfigError({ message: "Invalid backend capacity, id or workspace" });
  if (
    c.network &&
    (!c.networks?.includes(c.network) ||
      !c.containerRuntime ||
      d.kind === "cloud" ||
      d.kind === "kubernetes")
  )
    throw new BackendConfigError({ message: "Select a configured container network" });
  if (
    !isBackendSshOptions(c) ||
    ((d.kind === "ssh" || hasBackendSshOptions(c)) && !c.host) ||
    (c.host && !/^(?:[\w.]+@)?[a-zA-Z0-9][\w.-]*$/.test(c.host))
  )
    throw new BackendConfigError({ message: "Invalid SSH destination" });
  if (
    d.kind === "ray" &&
    (!isRayDashboardUrl(c.endpoint ?? "") ||
      !c.allowBare ||
      c.containerRuntime ||
      c.defaultImage ||
      c.cloudProvider ||
      (d.nodes ?? 1) !== 1)
  )
    throw new BackendConfigError({
      message:
        "Ray Jobs needs a dashboard URL and explicit permission to run on a single worker without a container",
    });
  if (d.kind === "kubernetes" && !c.workspaceClaim)
    throw new BackendConfigError({
      message: "Kubernetes needs a shared workspaceClaim mounted at workRoot",
    });
  if (
    d.kind === "cloud" &&
    (!c.cloudProvider ||
      (c.cloudProvider === "runpod" && !/^[a-zA-Z0-9_-]+$/.test(c.endpoint ?? "")))
  )
    throw new BackendConfigError({ message: "Configure a cloud provider and RunPod endpoint" });
  if (
    d.kind === "cloud" &&
    c.cloudProvider === "colab" &&
    (!ColabGpuTypes.some((gpu) => gpu === d.accelerator) ||
      d.gpusTotal !== 1 ||
      (d.nodes ?? 1) !== 1 ||
      c.defaultImage ||
      d.usdPerGpuHour <= 0)
  ) {
    throw new BackendConfigError({
      message: "Colab requires one supported GPU, a positive hourly cost and the provider VM image",
    });
  }
  if (
    d.kind === "cloud" &&
    (c.host ||
      (!c.defaultImage && c.cloudProvider !== "colab") ||
      (d.gpusTotal > 0 && !d.accelerator))
  )
    throw new BackendConfigError({
      message: "Cloud requires a local workspace, image and configured accelerator",
    });
  if (d.kind === "cloud" && c.cloudProvider === "runpod" && (d.nodes ?? 1) !== 1)
    throw new BackendConfigError({ message: "Configure the endpoint worker shape as one node" });
  if (
    d.kind === "cloud" &&
    c.cloudProvider === "hf" &&
    (d.gpusTotal < 1 || (d.nodes ?? 1) !== 1 || d.usdPerGpuHour <= 0 || c.isolatedNetwork)
  )
    throw new BackendConfigError({
      message: "Hugging Face Jobs requires a priced GPU on one node with open network access.",
    });
}
export class JobStagingError extends S.TaggedError<JobStagingError>()("JobStagingError", {
  cause: S.Defect(),
}) {
  override get message() {
    return "Could not stage job workspace";
  }
}
export const isJobStagingError = S.is(JobStagingError);
export function preemptionLimit(c: BackendConfig, r: ResourceRequest) {
  return r.preemptibleOk && c.description.preemptible ? (c.preemptionRetries ?? 1) : 0;
}
export function computeCost(c: BackendConfig, gpus: number, seconds: number) {
  const billed = c.cloudProvider === "hf" ? Math.ceil(seconds / 60) * 60 : seconds;
  return ((c.description.usdPerGpuHour * gpus + (c.baseUsdPerHour ?? 0)) * billed) / 3600;
}
export function maximumCost(c: BackendConfig, r: ResourceRequest) {
  return computeCost(c, r.gpus, Math.ceil(r.hours * 3600));
}
export interface Job {
  command: readonly [string, ...string[]];
  cwd: string;
  resources: ResourceRequest;
  env?: Readonly<Record<string, string>>;
  artifacts: readonly string[];
  metrics?: readonly string[];
  network?: string;
  runId?: ResearchRunId;
}
export interface Status extends JobStatus {
  preempted?: boolean;
  estimatedStart?: string;
  elapsedSeconds?: number | undefined;
}
export interface Backend {
  readonly config: BackendConfig;
  describe(): BackendDescription;
  submit(job: Job, id?: JobId, resumeFrom?: JobId): Promise<JobId>;
  status(id: JobId, options?: { includeProgress: boolean }): Promise<Status>;
  logs(id: JobId, options: { follow: boolean; tailBytes?: number }): AsyncIterable<string>;
  cancel(id: JobId): Promise<void>;
  fetch(id: JobId, dest: string): Promise<void>;
}
export const localCapacity = {
  cpusDetected: NodeOS.availableParallelism(),
  memGbDetected: Math.floor(NodeOS.totalmem() / 1024 ** 3),
};

export function canServe(c: BackendConfig, r: ResourceRequest) {
  const d = c.description,
    n = r.nodes ?? 1;
  const local = d.kind === "local" && !c.host;
  return (
    isResourceRequest(r) &&
    Number.isFinite(r.hours) &&
    r.hours > 0 &&
    r.hours <= (d.maxWallHours ?? Infinity) &&
    n <= (d.nodes ?? 1) &&
    (n === 1 || d.kind === "slurm" || d.kind === "pbs") &&
    r.gpus % n === 0 &&
    r.gpus <= d.gpusTotal &&
    r.gpus / n <= (c.gpusPerNode ?? Math.floor(d.gpusTotal / (d.nodes ?? 1))) &&
    (c.cloudProvider !== "colab" || (r.gpus === 1 && !r.image)) &&
    ((c.cloudProvider !== "runpod" && c.cloudProvider !== "hf") ||
      (r.gpus === d.gpusTotal && (!r.image || r.image === c.defaultImage))) &&
    (!d.preemptible || r.preemptibleOk === true) &&
    (r.gpuMemGb ?? 0) >= 0 &&
    (r.gpuMemGb ?? 0) <= (c.gpuMemGb ?? 0) &&
    (r.memGb ?? 0) >= 0 &&
    (r.memGb ?? 0) <= (c.memGbPerNode ?? (local ? localCapacity.memGbDetected : 0)) &&
    (r.cpus ?? 0) <= (c.cpusPerNode ?? (local ? localCapacity.cpusDetected : 0)) &&
    (!r.image || !!c.containerRuntime || ["cloud", "kubernetes"].includes(d.kind)) &&
    (!["cloud", "kubernetes"].includes(d.kind) ||
      c.cloudProvider === "colab" ||
      !!(r.image ?? c.defaultImage))
  );
}
export { researchExecution };
export function checkJob(c: BackendConfig, j: Job) {
  const execution = j.runId ? researchExecution(c, j.resources) : undefined;
  if (j.runId && !execution) throw Error("Backend has no configured research sandbox");
  if (!canServe(c, j.resources) || !j.command[0] || j.command[0].startsWith("-"))
    throw Error("Unsupported job");
  if (
    j.network &&
    (!((execution?.execution === "container" && execution.image) || j.resources.image) ||
      !c.containerRuntime ||
      ["cloud", "kubernetes"].includes(c.description.kind) ||
      !c.networks?.includes(j.network))
  )
    throw Error("Network outside configured allowlist");
  for (const k of Object.keys(j.env ?? {}))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw Error("Invalid environment key");
  for (const p of [...j.artifacts, ...(j.metrics ?? [])])
    if (
      NodePath.isAbsolute(p) ||
      /[\\\x00-\x1f]/.test(p) ||
      p.split("/").some((s) => !s || s === "." || s === "..")
    )
      throw Error("Artifacts must be workspace-relative");
}
