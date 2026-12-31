import {
  BackendId,
  ColabGpuTypes,
  isRayDashboardUrl,
  hasBackendSshOptions,
  isBackendSshOptions,
  type BackendCheckName,
  type CloudAccount,
  type BackendConfig,
  type BackendKind,
  type ResearchHostDiscovery,
} from "@t3tools/contracts/research";
import { mSource, msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export const modalBalanceReason = msg("Modal does not expose a credit balance.");
export const colabNetworkDetail = msg("Dedicated disposable VM with open network access");
export function localizeCloudAccount(
  account: CloudAccount,
  resolve: MessageResolver,
): CloudAccount {
  return account.balanceUnavailableReason === "Modal does not expose a credit balance."
    ? { ...account, balanceUnavailableReason: resolve(modalBalanceReason) }
    : account;
}

export type BackendCardType = "local" | "ssh" | "queue" | "cloud";
export type QueueScheduler = "slurm" | "pbs" | "kubernetes" | "ray";
export type ContainerRuntimeChoice = "" | "docker" | "podman";
export type CloudProviderChoice = NonNullable<BackendConfig["cloudProvider"]>;
export type CloudGpuOption = CloudAccount["gpuTypes"][number];
export type LocalComputeProbe = ResearchHostDiscovery["localProbe"];
export type SavedSshHost = ResearchHostDiscovery["sshHosts"][number];

export const BACKEND_CARD_TYPES: ReadonlyArray<BackendCardType> = [
  "local",
  "ssh",
  "queue",
  "cloud",
];

export const QUEUE_SCHEDULERS: ReadonlyArray<QueueScheduler> = [
  "slurm",
  "pbs",
  "kubernetes",
  "ray",
];

export const CLOUD_PROVIDERS: ReadonlyArray<CloudProviderChoice> = [
  "runpod",
  "modal",
  "colab",
  "hf",
];

export const BACKEND_CARD_LABELS: Record<BackendCardType, string | Msg> = {
  local: msg({ context: "compute backend type card" })`This machine`,
  ssh: msg({ context: "compute backend type card" })`Remote GPU server`,
  queue: msg({ context: "compute backend type card" })`Cluster queue`,
  cloud: msg({ context: "compute backend type card" })`Ephemeral cloud sandbox`,
};

export const COMPUTE_MODEL_LABELS: Record<BackendCardType, string | Msg> = {
  local: msg({ context: "badge, where a compute backend runs jobs" })`This host`,
  ssh: msg({ context: "badge, where a compute backend runs jobs" })`Compute-only SSH`,
  queue: msg({ context: "badge, where a compute backend runs jobs" })`Cluster queue`,
  cloud: msg({ context: "badge, where a compute backend runs jobs" })`Cloud sandbox`,
};

export const CONTAINER_RUNTIME_LABELS: Record<Exclude<ContainerRuntimeChoice, "">, string> = {
  docker: "Docker",
  podman: "Podman",
};

export const QUEUE_SCHEDULER_LABELS: Record<QueueScheduler, string> = {
  slurm: "Slurm",
  pbs: "PBS",
  kubernetes: "Kubernetes",
  ray: "Ray Jobs",
};

export const CLOUD_PROVIDER_LABELS: Record<CloudProviderChoice, string> = {
  runpod: "RunPod",
  modal: "Modal",
  colab: "Colab",
  hf: "Hugging Face Jobs",
};

export const CLOUD_PROVIDER_KEY_URLS: Readonly<
  Record<Exclude<CloudProviderChoice, "colab">, string>
> = {
  runpod: "https://www.runpod.io/console/user/settings",
  modal: "https://modal.com/settings/tokens",
  hf: "https://huggingface.co/settings/tokens",
};

export const COLAB_SIGN_IN_TTL_MS = 10 * 60_000;

export function isQueueKind(kind: BackendKind): kind is QueueScheduler {
  return kind === "slurm" || kind === "pbs" || kind === "kubernetes" || kind === "ray";
}

export function backendCardForKind(kind: BackendKind): BackendCardType {
  if (kind === "local") return "local";
  if (kind === "ssh") return "ssh";
  if (kind === "cloud") return "cloud";
  return "queue";
}

export function queueSchedulerForKind(kind: BackendKind): QueueScheduler | null {
  return isQueueKind(kind) ? kind : null;
}

export function kindForBackendCard(
  card: BackendCardType,
  queueScheduler: QueueScheduler = "slurm",
): BackendKind {
  switch (card) {
    case "local":
      return "local";
    case "ssh":
      return "ssh";
    case "queue":
      return queueScheduler;
    case "cloud":
      return "cloud";
  }
}

export function usesSshHost(kind: BackendKind): boolean {
  return kind === "ssh" || kind === "slurm" || kind === "pbs" || kind === "ray";
}

export function supportsContainerRuntime(kind: BackendKind): boolean {
  return kind === "local" || kind === "ssh" || kind === "slurm" || kind === "pbs";
}

export function formatSshDestination(
  config: Pick<BackendConfig, "host" | "sshPort">,
): string | null {
  if (!config.host) return null;
  return config.sshPort === undefined ? config.host : `${config.host}:${config.sshPort}`;
}

export const BACKEND_CHECK_NAMES: ReadonlyArray<BackendCheckName> = [
  "config",
  "connection",
  "workRoot",
  "capacity",
];

export const BACKEND_CHECK_LABELS: Record<BackendCheckName, string | Msg> = {
  config: msg({ context: "backend connection check name" })`Configuration`,
  connection: msg({ context: "backend connection check name" })`Connection`,
  workRoot: msg({ context: "backend connection check name" })`Workspace path`,
  capacity: msg({ context: "backend connection check name" })`Capacity probe`,
};

export interface BackendFormDraft {
  readonly kind: BackendKind;
  readonly id: string;
  readonly label: string;
  readonly workRoot: string;
  readonly maxConcurrent: string;
  readonly spendCapUsd: string;
  readonly gpusTotal: string;
  readonly accelerator: string;
  readonly usdPerGpuHour: string;
  readonly preemptible: boolean;
  readonly host: string;
  readonly sshPort: string;
  readonly sshHostKeyAlias: string;
  readonly sshJumpHost: string;
  readonly partition: string;
  readonly account: string;
  readonly qos: string;
  readonly nodes: string;
  readonly gpusPerNode: string;
  readonly containerRuntime: ContainerRuntimeChoice;
  readonly networks: string;
  readonly namespace: string;
  readonly workspaceClaim: string;
  readonly defaultImage: string;
  readonly cloudProvider: CloudProviderChoice;
  readonly endpoint: string;
  readonly maxWallHours: string;
  readonly baseUsdPerHour: string;
  readonly gpuMemGb: string;
  readonly cpusPerNode: string;
  readonly memGbPerNode: string;
  readonly queueMinutesPerJob: string;
  readonly allowBare: boolean | undefined;
  readonly isolatedNetwork: boolean | undefined;
  readonly network: string;
  readonly preemptionRetries: string;
  readonly original?: BackendConfig;
  readonly healthy: boolean;
}

export type BackendFormField =
  | "allowBare"
  | "containerRuntime"
  | "isolatedNetwork"
  | "network"
  | "networks"
  | "preemptionRetries"
  | "id"
  | "label"
  | "workRoot"
  | "maxConcurrent"
  | "spendCapUsd"
  | "gpusTotal"
  | "accelerator"
  | "usdPerGpuHour"
  | "host"
  | "sshPort"
  | "sshHostKeyAlias"
  | "sshJumpHost"
  | "partition"
  | "account"
  | "qos"
  | "nodes"
  | "gpusPerNode"
  | "namespace"
  | "workspaceClaim"
  | "defaultImage"
  | "cloudProvider"
  | "endpoint"
  | "maxWallHours"
  | "baseUsdPerHour"
  | "gpuMemGb"
  | "cpusPerNode"
  | "memGbPerNode"
  | "queueMinutesPerJob";

const WORK_ROOT_RE = /^\/[A-Za-z0-9._/-]+$/;
const HOST_RE = /^(?:[\w.]+@)?[a-zA-Z0-9][\w.-]*$/;
const SLURM_TOKEN_RE = /^[\w.-]+$/;
const RUNPOD_ENDPOINT_RE = /^[a-zA-Z0-9_-]+$/;

interface KindDefaults {
  readonly workRoot: string;
  readonly maxConcurrent: string;
  readonly spendCapUsd: string;
  readonly gpusTotal: string;
  readonly usdPerGpuHour: string;
  readonly preemptible: boolean;
  readonly nodes: string;
  readonly gpusPerNode: string;
  readonly namespace: string;
  readonly cloudProvider: CloudProviderChoice;
}

const KIND_DEFAULTS: Record<BackendKind, KindDefaults> = {
  local: {
    workRoot: "/var/tmp/mulagent-jobs",
    maxConcurrent: "2",
    spendCapUsd: "0",
    gpusTotal: "0",
    usdPerGpuHour: "0",
    preemptible: false,
    nodes: "",
    gpusPerNode: "",
    namespace: "",
    cloudProvider: "runpod",
  },
  ssh: {
    workRoot: "/var/tmp/mulagent-jobs",
    maxConcurrent: "2",
    spendCapUsd: "50",
    gpusTotal: "1",
    usdPerGpuHour: "0",
    preemptible: false,
    nodes: "",
    gpusPerNode: "",
    namespace: "",
    cloudProvider: "runpod",
  },
  slurm: {
    workRoot: "/scratch/mulagent-jobs",
    maxConcurrent: "4",
    spendCapUsd: "200",
    gpusTotal: "8",
    usdPerGpuHour: "2.5",
    preemptible: false,
    nodes: "1",
    gpusPerNode: "8",
    namespace: "",
    cloudProvider: "runpod",
  },
  pbs: {
    workRoot: "/scratch/mulagent-jobs",
    maxConcurrent: "4",
    spendCapUsd: "200",
    gpusTotal: "8",
    usdPerGpuHour: "2.5",
    preemptible: false,
    nodes: "",
    gpusPerNode: "",
    namespace: "",
    cloudProvider: "runpod",
  },
  ray: {
    workRoot: "/shared/mulagent-jobs",
    maxConcurrent: "2",
    spendCapUsd: "0",
    gpusTotal: "0",
    usdPerGpuHour: "0",
    preemptible: false,
    nodes: "",
    gpusPerNode: "",
    namespace: "",
    cloudProvider: "runpod",
  },
  kubernetes: {
    workRoot: "/workspace/mulagent-jobs",
    maxConcurrent: "4",
    spendCapUsd: "200",
    gpusTotal: "4",
    usdPerGpuHour: "2",
    preemptible: false,
    nodes: "",
    gpusPerNode: "",
    namespace: "default",
    cloudProvider: "runpod",
  },
  cloud: {
    workRoot: "/var/tmp/mulagent-jobs",
    maxConcurrent: "4",
    spendCapUsd: "100",
    gpusTotal: "1",
    usdPerGpuHour: "2.5",
    preemptible: true,
    nodes: "",
    gpusPerNode: "",
    namespace: "",
    cloudProvider: "runpod",
  },
};

export function createDefaultBackendDraft(kind: BackendKind = "local"): BackendFormDraft {
  const defaults = KIND_DEFAULTS[kind];
  return {
    kind,
    id: "",
    label: "",
    workRoot: defaults.workRoot,
    maxConcurrent: defaults.maxConcurrent,
    spendCapUsd: defaults.spendCapUsd,
    gpusTotal: defaults.gpusTotal,
    accelerator: "",
    usdPerGpuHour: defaults.usdPerGpuHour,
    preemptible: defaults.preemptible,
    host: "",
    sshPort: "",
    sshHostKeyAlias: "",
    sshJumpHost: "",
    partition: "",
    account: "",
    qos: "",
    nodes: defaults.nodes,
    gpusPerNode: defaults.gpusPerNode,
    containerRuntime: "",
    networks: "",
    namespace: defaults.namespace,
    workspaceClaim: "",
    defaultImage: "",
    cloudProvider: defaults.cloudProvider,
    endpoint: kind === "ray" ? "http://127.0.0.1:8265" : "",
    maxWallHours: "",
    baseUsdPerHour: "",
    gpuMemGb: "",
    cpusPerNode: "",
    memGbPerNode: "",
    queueMinutesPerJob: "",
    allowBare: undefined,
    isolatedNetwork: undefined,
    network: "",
    preemptionRetries: "",
    healthy: true,
  };
}

export function switchDraftKind(draft: BackendFormDraft, nextKind: BackendKind): BackendFormDraft {
  if (draft.kind === nextKind) return draft;
  const prev = KIND_DEFAULTS[draft.kind];
  const next = KIND_DEFAULTS[nextKind];
  const switched: BackendFormDraft = {
    ...draft,
    kind: nextKind,
    endpoint:
      nextKind === "ray" ? "http://127.0.0.1:8265" : draft.kind === "ray" ? "" : draft.endpoint,
    ...(nextKind === "ray" ? { defaultImage: "", containerRuntime: "", networks: "" } : {}),
    network: "",
    allowBare: undefined,
    isolatedNetwork: undefined,
    workRoot: draft.workRoot === prev.workRoot ? next.workRoot : draft.workRoot,
    maxConcurrent:
      draft.maxConcurrent === prev.maxConcurrent ? next.maxConcurrent : draft.maxConcurrent,
    spendCapUsd: draft.spendCapUsd === prev.spendCapUsd ? next.spendCapUsd : draft.spendCapUsd,
    gpusTotal: draft.gpusTotal === prev.gpusTotal ? next.gpusTotal : draft.gpusTotal,
    usdPerGpuHour:
      draft.usdPerGpuHour === prev.usdPerGpuHour ? next.usdPerGpuHour : draft.usdPerGpuHour,
    preemptible: draft.preemptible === prev.preemptible ? next.preemptible : draft.preemptible,
    nodes: nextKind === "ray" || draft.nodes === prev.nodes ? next.nodes : draft.nodes,
    gpusPerNode:
      nextKind === "ray" || draft.gpusPerNode === prev.gpusPerNode
        ? next.gpusPerNode
        : draft.gpusPerNode,
    namespace: draft.namespace === prev.namespace ? next.namespace : draft.namespace,
    ...(nextKind === "cloud" || nextKind === "local" || nextKind === "kubernetes"
      ? { host: "", sshPort: "", sshHostKeyAlias: "", sshJumpHost: "" }
      : {}),
  };
  if (nextKind === "cloud") {
    return normalizeCloudDraft(switched, switched.cloudProvider);
  }
  return switched;
}

/** Sets one field, along with what follows from it. */
export function updateDraftField<K extends keyof BackendFormDraft>(
  draft: BackendFormDraft,
  field: K,
  value: BackendFormDraft[K],
  localProbe: LocalComputeProbe | null,
): BackendFormDraft {
  const next = { ...draft, [field]: value };
  if (field === "containerRuntime" && !value) return { ...next, network: "" };
  // An image needs a runtime to run in, so pick the usual one and leave the choice to Advanced.
  if (
    field === "defaultImage" &&
    value &&
    !draft.containerRuntime &&
    supportsContainerRuntime(draft.kind)
  ) {
    const onlyPodman =
      draft.kind === "local" && localProbe?.podmanAvailable && !localProbe.dockerAvailable;
    return { ...next, containerRuntime: onlyPodman ? "podman" : "docker" };
  }
  return next;
}

const PROBED_FIELDS = ["gpusTotal", "accelerator", "containerRuntime", "workRoot"] as const;
export type ProbedField = (typeof PROBED_FIELDS)[number];

/** Who last set each field the local probe can fill: the probe, the user, or (absent) nobody. */
export type ProbeOwnership = Partial<Record<ProbedField, "probe" | "user">>;

export interface ProbedDraft {
  readonly draft: BackendFormDraft;
  readonly ownership: ProbeOwnership;
}

function probedDraftFields(probe: LocalComputeProbe): Pick<BackendFormDraft, ProbedField> {
  return {
    gpusTotal: String(probe.gpusDetected),
    accelerator: probe.accelerator ?? "",
    containerRuntime: probe.dockerAvailable ? "docker" : probe.podmanAvailable ? "podman" : "",
    workRoot: probe.defaultWorkRoot,
  };
}

function fillProbedFields(
  { draft, ownership }: ProbedDraft,
  probe: LocalComputeProbe,
  fields: ReadonlyArray<ProbedField>,
): ProbedDraft {
  const probed = probedDraftFields(probe);
  return {
    draft: { ...draft, ...Object.fromEntries(fields.map((field) => [field, probed[field]])) },
    ownership: { ...ownership, ...Object.fromEntries(fields.map((field) => [field, "probe"])) },
  };
}

/** A field the user set stays theirs, even when its value matches a default or the probe. */
function untouchedProbedFields({ draft, ownership }: ProbedDraft): ReadonlyArray<ProbedField> {
  const defaults = createDefaultBackendDraft("local");
  return PROBED_FIELDS.filter(
    (field) => ownership[field] !== "user" && draft[field] === defaults[field],
  );
}

/** Fills only what nobody has set yet. */
export function fillFromLocalProbe(current: ProbedDraft, probe: LocalComputeProbe): ProbedDraft {
  return fillProbedFields(current, probe, untouchedProbedFields(current));
}

/** Overwrites the hardware fields with what the server detected, but keeps a custom workspace. */
export function applyLocalProbe(current: ProbedDraft, probe: LocalComputeProbe): ProbedDraft {
  const untouched = untouchedProbedFields(current);
  return fillProbedFields(
    current,
    probe,
    PROBED_FIELDS.filter((field) => field !== "workRoot" || untouched.includes(field)),
  );
}

/** Takes back what the probe filled, so this machine's hardware does not follow to a remote one. */
export function clearLocalProbe({ draft, ownership }: ProbedDraft): ProbedDraft {
  const defaults = createDefaultBackendDraft("local");
  const filled = PROBED_FIELDS.filter((field) => ownership[field] === "probe");
  return {
    draft: { ...draft, ...Object.fromEntries(filled.map((field) => [field, defaults[field]])) },
    ownership: Object.fromEntries(
      Object.entries(ownership).filter(([, owner]) => owner === "user"),
    ),
  };
}

export function claimProbedField(
  ownership: ProbeOwnership,
  field: keyof BackendFormDraft,
  value: BackendFormDraft[keyof BackendFormDraft],
): ProbeOwnership {
  const claimed = PROBED_FIELDS.find((candidate) => candidate === field);
  if (claimed) return { ...ownership, [claimed]: "user" };
  // The image the user entered runs in the current runtime, so the two now belong together.
  if (field === "defaultImage" && value) return { ...ownership, containerRuntime: "user" };
  return ownership;
}

export function matchesLocalProbe(draft: BackendFormDraft, probe: LocalComputeProbe): boolean {
  const probed = probedDraftFields(probe);
  return (
    draft.gpusTotal.trim() === probed.gpusTotal &&
    draft.accelerator.trim() === probed.accelerator &&
    draft.containerRuntime === probed.containerRuntime
  );
}

/**
 * Selects a saved SSH alias, or clears it with `null`. `~/.ssh/config` already holds the alias's
 * port, key alias and jump host, so overrides typed for another host are dropped. The alias also
 * names the backend until the user types a label.
 */
export function selectSavedSshHost(
  draft: BackendFormDraft,
  host: SavedSshHost | null,
): BackendFormDraft {
  const alias = host?.alias ?? "";
  const labelIsTyped = draft.label.trim() !== "" && draft.label !== draft.host;
  return {
    ...draft,
    host: alias,
    label: labelIsTyped ? draft.label : alias,
    sshPort: "",
    sshHostKeyAlias: "",
    sshJumpHost: "",
  };
}

function normalizeCloudDraft(
  draft: BackendFormDraft,
  provider: CloudProviderChoice,
): BackendFormDraft {
  if (provider === "colab") {
    const parsedRate = parseNonNegativeNumber(draft.usdPerGpuHour);
    const colabAccelerator = ColabGpuTypes.some((gpu) => gpu === draft.accelerator.trim())
      ? draft.accelerator.trim()
      : "";
    return {
      ...draft,
      cloudProvider: "colab",
      endpoint: "",
      defaultImage: "",
      isolatedNetwork: undefined,
      gpusTotal: "1",
      nodes: "",
      accelerator: colabAccelerator,
      usdPerGpuHour: parsedRate !== null && parsedRate > 0 ? draft.usdPerGpuHour : "2.5",
    };
  }
  if (provider === "runpod") {
    return {
      ...draft,
      cloudProvider: "runpod",
      nodes: "",
    };
  }
  if (provider === "hf") {
    return {
      ...draft,
      cloudProvider: "hf",
      endpoint: "",
      nodes: "",
      gpusPerNode: "",
      isolatedNetwork: undefined,
      preemptible: false,
      preemptionRetries: "",
    };
  }
  return {
    ...draft,
    cloudProvider: "modal",
    endpoint: "",
    isolatedNetwork: undefined,
  };
}

export function switchCloudProvider(
  draft: BackendFormDraft,
  nextProvider: CloudProviderChoice,
): BackendFormDraft {
  if (draft.cloudProvider === nextProvider) return draft;
  return normalizeCloudDraft(
    { ...draft, accelerator: "", gpuMemGb: "", usdPerGpuHour: KIND_DEFAULTS.cloud.usdPerGpuHour },
    nextProvider,
  );
}

function formatCloudRateInput(rate: number): string {
  return String(Number(rate.toFixed(4)));
}

export function applyCloudGpuSelection(
  draft: BackendFormDraft,
  gpu: CloudGpuOption,
): BackendFormDraft {
  const isColab = draft.kind === "cloud" && draft.cloudProvider === "colab";
  const currentRate = parseNonNegativeNumber(draft.usdPerGpuHour);
  const nextUsdPerGpuHour =
    gpu.usdPerGpuHour !== undefined
      ? formatCloudRateInput(gpu.usdPerGpuHour)
      : isColab && (currentRate === null || currentRate <= 0)
        ? "2.5"
        : draft.usdPerGpuHour;
  const currentGpus = parseNonNegativeInt(draft.gpusTotal);
  const nextGpusTotal = isColab
    ? "1"
    : currentGpus === null || currentGpus === 0
      ? "1"
      : draft.gpusTotal;
  return {
    ...draft,
    accelerator: gpu.id,
    gpuMemGb: gpu.memoryGb !== undefined ? String(gpu.memoryGb) : "",
    usdPerGpuHour: nextUsdPerGpuHour,
    gpusTotal: gpu.quantity ? String(gpu.quantity) : nextGpusTotal,
  };
}

function optionalNumberToString(value: number | undefined): string {
  return value === undefined ? "" : String(value);
}

export function draftFromBackendConfig(config: BackendConfig): BackendFormDraft {
  const { description } = config;
  return {
    kind: description.kind,
    id: description.id,
    label: description.label,
    workRoot: config.workRoot,
    maxConcurrent: String(config.maxConcurrent),
    spendCapUsd: String(config.spendCapUsd),
    gpusTotal: String(description.gpusTotal),
    accelerator: description.accelerator ?? "",
    usdPerGpuHour: String(description.usdPerGpuHour),
    preemptible: description.preemptible,
    host: config.host ?? "",
    sshPort: optionalNumberToString(config.sshPort),
    sshHostKeyAlias: config.sshHostKeyAlias ?? "",
    sshJumpHost: config.sshJumpHost ?? "",
    partition: config.partition ?? "",
    account: config.account ?? "",
    qos: config.qos ?? "",
    nodes: optionalNumberToString(description.nodes),
    gpusPerNode: optionalNumberToString(config.gpusPerNode),
    containerRuntime: config.containerRuntime ?? "",
    networks: config.networks?.join(", ") ?? "",
    namespace: config.namespace ?? "",
    workspaceClaim: config.workspaceClaim ?? "",
    defaultImage: config.defaultImage ?? "",
    cloudProvider: config.cloudProvider ?? "modal",
    endpoint: config.endpoint ?? "",
    maxWallHours: optionalNumberToString(description.maxWallHours),
    baseUsdPerHour: optionalNumberToString(config.baseUsdPerHour),
    gpuMemGb: optionalNumberToString(config.gpuMemGb),
    cpusPerNode: optionalNumberToString(config.cpusPerNode),
    memGbPerNode: optionalNumberToString(config.memGbPerNode),
    queueMinutesPerJob: optionalNumberToString(config.queueMinutesPerJob),
    original: config,
    allowBare: config.allowBare,
    isolatedNetwork: config.isolatedNetwork,
    network: config.network ?? "",
    preemptionRetries: optionalNumberToString(config.preemptionRetries),
    healthy: description.healthy,
  };
}

export function parseConfiguredNetworks(raw: string): ReadonlyArray<string> {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
}

export function hasAdvancedConfigValues(config: BackendConfig): boolean {
  const { description } = config;
  const defaults = KIND_DEFAULTS[description.kind];
  return (
    config.workRoot !== defaults.workRoot ||
    config.preemptionRetries !== undefined ||
    config.networks !== undefined ||
    config.network !== undefined ||
    description.maxWallHours !== undefined ||
    config.baseUsdPerHour !== undefined ||
    (description.kind !== "cloud" && config.gpuMemGb !== undefined) ||
    config.cpusPerNode !== undefined ||
    config.memGbPerNode !== undefined ||
    config.queueMinutesPerJob !== undefined ||
    (description.kind !== "cloud" &&
      (String(description.usdPerGpuHour) !== defaults.usdPerGpuHour ||
        description.preemptible !== defaults.preemptible)) ||
    (description.kind !== "slurm" &&
      (description.nodes !== undefined || config.gpusPerNode !== undefined))
  );
}

export function isGatewayField(field: BackendFormField): boolean {
  return field === "sshPort" || field === "sshHostKeyAlias" || field === "sshJumpHost";
}

export function isAdvancedField(kind: BackendKind, field: BackendFormField): boolean {
  switch (field) {
    case "id":
    case "workRoot":
    case "containerRuntime":
    case "network":
    case "networks":
    case "usdPerGpuHour":
    case "preemptionRetries":
    case "maxWallHours":
    case "baseUsdPerHour":
    case "gpuMemGb":
    case "cpusPerNode":
    case "memGbPerNode":
    case "queueMinutesPerJob":
      return true;
    // Slurm admits jobs by node shape, so a wrong default would leave them queued forever.
    case "nodes":
    case "gpusPerNode":
      return kind !== "slurm";
    case "accelerator":
      return kind === "cloud";
    default:
      return false;
  }
}

/** With no image yet, the open question is "image or bare host", which the image field asks. */
export function placeBackendErrors(
  draft: BackendFormDraft,
  errors: Partial<Record<BackendFormField, string>>,
): Partial<Record<BackendFormField, string>> {
  if (!errors.containerRuntime || draft.defaultImage.trim()) return errors;
  const { containerRuntime, ...rest } = errors;
  return { ...rest, defaultImage: containerRuntime };
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

function parseNonNegativeInt(raw: string): number | null {
  const value = parseNonNegativeNumber(raw);
  if (value === null || !Number.isInteger(value)) return null;
  return value;
}

function parsePositiveInt(raw: string): number | null {
  const value = parseNonNegativeInt(raw);
  if (value === null || value < 1) return null;
  return value;
}

function isValidWorkRoot(value: string): boolean {
  return WORK_ROOT_RE.test(value) && !value.split("/").includes("..");
}

function isValidHost(value: string): boolean {
  return HOST_RE.test(value);
}

export function suggestBackendId(label: string, existingIds: ReadonlySet<string>): string {
  if (!label.trim()) return "";
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "backend";
  let id = base;
  for (let suffix = 2; existingIds.has(id); suffix++) id = `${base}-${suffix}`;
  return id;
}

export function validateAndBuildBackendConfig(
  draft: BackendFormDraft,
  options?: {
    readonly existingIds?: ReadonlySet<string>;
    readonly replaceId?: BackendId | undefined;
    readonly resolve?: MessageResolver;
  },
): {
  readonly config: BackendConfig | null;
  readonly errors: Partial<Record<BackendFormField, string>>;
} {
  const resolve = options?.resolve ?? mSource;
  const errors: Partial<Record<BackendFormField, string>> = {};

  const id = draft.id.trim();
  if (!id) {
    errors.id = resolve(msg("Enter a backend ID."));
  } else if (options?.existingIds && options.existingIds.has(id) && id !== options.replaceId) {
    errors.id = resolve(msg("Another backend already uses this ID."));
  }

  const label = draft.label.trim();
  if (!label) {
    errors.label = resolve(msg("Enter a display label."));
  }

  const workRoot = draft.workRoot.trim();
  if (!workRoot || !isValidWorkRoot(workRoot)) {
    errors.workRoot = resolve(
      msg("Use an absolute POSIX path with letters, numbers, '.', '_', '-', or '/' and no '..'."),
    );
  }

  const maxConcurrent = parsePositiveInt(draft.maxConcurrent);
  if (maxConcurrent === null) {
    errors.maxConcurrent = resolve(msg("Enter an integer of at least 1."));
  }

  const spendCapUsd = parseNonNegativeNumber(draft.spendCapUsd);
  if (spendCapUsd === null) {
    errors.spendCapUsd = resolve(msg("Enter a number of 0 or greater."));
  }

  const gpusTotal = parseNonNegativeInt(draft.gpusTotal);
  if (gpusTotal === null) {
    errors.gpusTotal = resolve(msg("Enter a whole number of 0 or greater."));
  }

  const usdPerGpuHour = parseNonNegativeNumber(draft.usdPerGpuHour);
  if (usdPerGpuHour === null) {
    errors.usdPerGpuHour = resolve(msg("Enter a number of 0 or greater."));
  }

  const accelerator = draft.accelerator.trim();

  const remote = usesSshHost(draft.kind);
  const host = remote ? draft.host.trim() : "";
  const portText = draft.sshPort.trim();
  const sshPort = portText ? Number(portText) : undefined;
  const sshHostKeyAlias = draft.sshHostKeyAlias.trim();
  const sshJumpHost = draft.sshJumpHost.trim();
  if (remote) {
    const missingHost = resolve(msg("Enter an SSH host (host or user@host)."));
    if (portText && !host) errors.sshPort = missingHost;
    else if (portText && (!/^\d{1,5}$/.test(portText) || !isBackendSshOptions({ sshPort })))
      errors.sshPort = resolve(msg("Enter a port from 1 to 65535."));
    if (sshHostKeyAlias && !host) errors.sshHostKeyAlias = missingHost;
    else if (sshHostKeyAlias && !isBackendSshOptions({ sshHostKeyAlias }))
      errors.sshHostKeyAlias = resolve(msg("Use letters, numbers, '.', '_', or '-'."));
    if (sshJumpHost && !host) errors.sshJumpHost = missingHost;
    else if (sshJumpHost && !isBackendSshOptions({ sshJumpHost }))
      errors.sshJumpHost = resolve(
        msg("Use host, user@host, or user@host:port. Separate several with commas."),
      );
  }
  if (draft.kind === "ssh") {
    if (!host) {
      errors.host = resolve(msg("Enter an SSH host (host or user@host)."));
    } else if (!isValidHost(host)) {
      errors.host = resolve(msg("Use host or user@host with letters, numbers, '.', '_', or '-'."));
    }
  } else if (remote && host && !isValidHost(host)) {
    errors.host = resolve(msg("Use host or user@host with letters, numbers, '.', '_', or '-'."));
  }

  const partition = draft.kind === "slurm" ? draft.partition.trim() : "";
  const account = draft.kind === "slurm" ? draft.account.trim() : "";
  const qos = draft.kind === "slurm" ? draft.qos.trim() : "";
  if (partition && !SLURM_TOKEN_RE.test(partition)) {
    errors.partition = resolve(msg("Use letters, numbers, '.', '_', or '-'."));
  }
  if (account && !SLURM_TOKEN_RE.test(account)) {
    errors.account = resolve(msg("Use letters, numbers, '.', '_', or '-'."));
  }
  if (qos && !SLURM_TOKEN_RE.test(qos)) {
    errors.qos = resolve(msg("Use letters, numbers, '.', '_', or '-'."));
  }

  const workspaceClaim = draft.kind === "kubernetes" ? draft.workspaceClaim.trim() : "";
  const namespace = draft.kind === "kubernetes" ? draft.namespace.trim() : "";
  if (draft.kind === "kubernetes" && !workspaceClaim) {
    errors.workspaceClaim = resolve(
      msg("Kubernetes backends require a shared PVC name mounted at the workspace root."),
    );
  }

  const cloudProvider = draft.kind === "cloud" ? draft.cloudProvider : undefined;
  const defaultImage =
    draft.kind === "cloud" && cloudProvider === "colab" ? "" : draft.defaultImage.trim();
  const endpoint = draft.kind === "ray" || cloudProvider === "runpod" ? draft.endpoint.trim() : "";
  if (draft.kind === "ray") {
    if (!isRayDashboardUrl(endpoint))
      errors.endpoint = resolve(
        msg("Enter a dashboard URL without a path, credentials, or query parameters."),
      );
    if (!draft.allowBare)
      errors.allowBare = resolve(msg("Ray Jobs requires permission to run directly on a worker."));
  }

  if (draft.kind === "cloud") {
    if (cloudProvider === "hf" && (!gpusTotal || !usdPerGpuHour)) {
      errors.accelerator = resolve(msg("Select a GPU with a positive hourly rate."));
    }
    if (cloudProvider === "colab") {
      if (!accelerator) {
        errors.accelerator = resolve(msg("Select a Colab GPU (T4, L4, G4, H100, or A100)."));
      } else if (!ColabGpuTypes.some((gpu) => gpu === accelerator)) {
        errors.accelerator = resolve(msg("Colab supports T4, L4, G4, H100, or A100."));
      }
      if (gpusTotal !== null && gpusTotal !== 1) {
        errors.gpusTotal = resolve(msg("Colab backends use exactly 1 GPU."));
      }
      if (usdPerGpuHour !== null && usdPerGpuHour <= 0) {
        errors.usdPerGpuHour = resolve(
          msg("Enter a positive hourly rate for Colab budget checks."),
        );
      }
    } else {
      if (!defaultImage) {
        errors.defaultImage = resolve(msg("Cloud backends require a default container image."));
      }
      if (gpusTotal !== null && gpusTotal > 0 && !accelerator) {
        errors.accelerator = resolve(
          msg("Specify an accelerator when total GPUs is greater than 0."),
        );
      }
      if (cloudProvider === "runpod" && (!endpoint || !RUNPOD_ENDPOINT_RE.test(endpoint))) {
        errors.endpoint = resolve(
          msg("Enter a RunPod endpoint ID using letters, numbers, '_' or '-'."),
        );
      }
    }
  }

  let nodes: number | undefined;
  if (draft.nodes.trim()) {
    const parsed = parsePositiveInt(draft.nodes);
    if (parsed === null) {
      errors.nodes = resolve(msg("Enter an integer of at least 1."));
    } else if (draft.kind === "cloud" && cloudProvider === "runpod" && parsed !== 1) {
      errors.nodes = resolve(msg("RunPod endpoints must use 1 node."));
    } else if (draft.kind === "cloud" && cloudProvider === "colab" && parsed !== 1) {
      errors.nodes = resolve(msg("Colab backends must use 1 node."));
    } else {
      nodes = parsed;
    }
  }

  let gpusPerNode: number | undefined;
  if (draft.gpusPerNode.trim()) {
    const parsed = parseNonNegativeInt(draft.gpusPerNode);
    if (parsed === null) {
      errors.gpusPerNode = resolve(msg("Enter a whole number of 0 or greater."));
    } else {
      gpusPerNode = parsed;
    }
  }

  let maxWallHours: number | undefined;
  if (draft.maxWallHours.trim()) {
    const parsed = parseNonNegativeNumber(draft.maxWallHours);
    if (parsed === null) {
      errors.maxWallHours = resolve(msg("Enter a number of 0 or greater."));
    } else {
      maxWallHours = parsed;
    }
  }

  let baseUsdPerHour: number | undefined;
  if (draft.baseUsdPerHour.trim()) {
    const parsed = parseNonNegativeNumber(draft.baseUsdPerHour);
    if (parsed === null) {
      errors.baseUsdPerHour = resolve(msg("Enter a number of 0 or greater."));
    } else {
      baseUsdPerHour = parsed;
    }
  }

  let gpuMemGb: number | undefined;
  if (draft.gpuMemGb.trim()) {
    const parsed = parseNonNegativeNumber(draft.gpuMemGb);
    if (parsed === null) {
      errors.gpuMemGb = resolve(msg("Enter a number of 0 or greater."));
    } else {
      gpuMemGb = parsed;
    }
  }

  let cpusPerNode: number | undefined;
  if (draft.cpusPerNode.trim()) {
    const parsed = parseNonNegativeInt(draft.cpusPerNode);
    if (parsed === null) {
      errors.cpusPerNode = resolve(msg("Enter a whole number of 0 or greater."));
    } else {
      cpusPerNode = parsed;
    }
  }

  let memGbPerNode: number | undefined;
  if (draft.memGbPerNode.trim()) {
    const parsed = parseNonNegativeNumber(draft.memGbPerNode);
    if (parsed === null) {
      errors.memGbPerNode = resolve(msg("Enter a number of 0 or greater."));
    } else {
      memGbPerNode = parsed;
    }
  }

  let queueMinutesPerJob: number | undefined;
  if (draft.queueMinutesPerJob.trim()) {
    const parsed = parseNonNegativeNumber(draft.queueMinutesPerJob);
    if (parsed === null) {
      errors.queueMinutesPerJob = resolve(msg("Enter a number of 0 or greater."));
    } else {
      queueMinutesPerJob = parsed;
    }
  }

  const allowsContainerRuntime = supportsContainerRuntime(draft.kind);
  const containerRuntime =
    allowsContainerRuntime &&
    (draft.containerRuntime === "docker" || draft.containerRuntime === "podman")
      ? draft.containerRuntime
      : undefined;

  if (!draft.original) {
    if (allowsContainerRuntime && !containerRuntime && (defaultImage || !draft.allowBare)) {
      errors.containerRuntime = resolve(
        defaultImage
          ? msg("Choose a container runtime for this image.")
          : msg("Enter a container image, or allow jobs without a container."),
      );
    }
    if (!defaultImage && (draft.kind === "kubernetes" || (containerRuntime && !draft.allowBare))) {
      errors.defaultImage = resolve(msg("Enter a default container image."));
    }
    if ((draft.kind === "kubernetes" || cloudProvider === "runpod") && !draft.isolatedNetwork) {
      errors.isolatedNetwork = resolve(msg("Set up network isolation, then turn this on."));
    }
  }

  const networks = allowsContainerRuntime ? parseConfiguredNetworks(draft.networks) : [];

  const retries = parseNonNegativeInt(draft.preemptionRetries);
  if (draft.preemptionRetries.trim() && retries === null)
    errors.preemptionRetries = resolve(msg("Enter a whole number of 0 or greater."));
  if (draft.network && (!containerRuntime || !networks.includes(draft.network)))
    errors.network = resolve(msg("Select a configured container network."));
  if (
    Object.keys(errors).length > 0 ||
    maxConcurrent === null ||
    spendCapUsd === null ||
    gpusTotal === null ||
    usdPerGpuHour === null
  ) {
    return { config: null, errors };
  }

  const config: BackendConfig = {
    description: {
      ...(draft.original?.description.queueDepth !== undefined
        ? { queueDepth: draft.original.description.queueDepth }
        : {}),
      ...(draft.original?.description.gpusFree !== undefined
        ? { gpusFree: draft.original.description.gpusFree }
        : {}),
      id: BackendId.make(id),
      kind: draft.kind,
      label,
      ...(accelerator ? { accelerator } : {}),
      gpusTotal,
      ...(nodes !== undefined ? { nodes } : {}),
      ...(maxWallHours !== undefined ? { maxWallHours } : {}),
      preemptible: draft.preemptible,
      usdPerGpuHour,
      healthy: draft.healthy,
    },
    workRoot,
    maxConcurrent,
    spendCapUsd,
    ...(gpusPerNode !== undefined ? { gpusPerNode } : {}),
    ...(baseUsdPerHour !== undefined ? { baseUsdPerHour } : {}),
    ...(host ? { host } : {}),
    ...(host && sshPort !== undefined ? { sshPort } : {}),
    ...(host && sshHostKeyAlias ? { sshHostKeyAlias } : {}),
    ...(host && sshJumpHost ? { sshJumpHost } : {}),
    ...(partition ? { partition } : {}),
    ...(account ? { account } : {}),
    ...(qos ? { qos } : {}),
    ...(draft.allowBare !== undefined ? { allowBare: draft.allowBare } : {}),
    ...(draft.isolatedNetwork !== undefined ? { isolatedNetwork: draft.isolatedNetwork } : {}),
    ...(draft.network ? { network: draft.network } : {}),
    ...(retries !== null ? { preemptionRetries: retries } : {}),
    ...(containerRuntime ? { containerRuntime } : {}),
    ...(networks.length > 0 ? { networks } : {}),
    ...(gpuMemGb !== undefined ? { gpuMemGb } : {}),
    ...(cpusPerNode !== undefined ? { cpusPerNode } : {}),
    ...(memGbPerNode !== undefined ? { memGbPerNode } : {}),
    ...(queueMinutesPerJob !== undefined ? { queueMinutesPerJob } : {}),
    ...(namespace ? { namespace } : {}),
    ...(workspaceClaim ? { workspaceClaim } : {}),
    ...(defaultImage ? { defaultImage } : {}),
    ...(cloudProvider ? { cloudProvider } : {}),
    ...(endpoint ? { endpoint } : {}),
  };

  if (draft.original?.description.kind === draft.kind) {
    const initial = draftFromBackendConfig(draft.original);
    const retained = Object.fromEntries(
      Object.entries(draft.original).filter(([key]) => {
        if (Object.hasOwn(config, key)) return false;
        const field = key as keyof BackendFormDraft;
        return draft[field] === initial[field];
      }),
    );
    return { config: { ...retained, ...config }, errors: {} };
  }
  return { config, errors: {} };
}

/** Mirrors server-side `validateConfig` rules for mock clients and pre-checks. */
export function validateBackendConfigRules(config: BackendConfig): string | null {
  const d = config.description;
  if (
    ![
      config.gpusPerNode ?? 0,
      config.baseUsdPerHour ?? 0,
      config.gpuMemGb ?? 0,
      config.cpusPerNode ?? 0,
      config.memGbPerNode ?? 0,
      d.maxWallHours ?? 0,
      config.preemptionRetries ?? 0,
      config.spendCapUsd,
      d.usdPerGpuHour,
      config.queueMinutesPerJob ?? 0,
    ].every((v) => Number.isFinite(v) && v >= 0) ||
    !isValidWorkRoot(config.workRoot) ||
    !Number.isInteger(config.maxConcurrent) ||
    config.maxConcurrent < 1
  ) {
    return mSource(msg("Invalid backend capacity, id or workspace"));
  }
  if (
    config.network &&
    (!config.containerRuntime ||
      !config.networks?.includes(config.network) ||
      d.kind === "kubernetes" ||
      d.kind === "cloud")
  )
    return mSource(msg("Select a configured container network."));
  if (
    !isBackendSshOptions(config) ||
    ((d.kind === "ssh" || hasBackendSshOptions(config)) && !config.host) ||
    (config.host && !isValidHost(config.host))
  ) {
    return mSource(msg("Invalid SSH destination"));
  }
  if (d.kind === "kubernetes" && !config.workspaceClaim) {
    return mSource(msg("Kubernetes needs a shared workspaceClaim mounted at workRoot"));
  }
  if (
    d.kind === "cloud" &&
    (!config.cloudProvider ||
      (config.cloudProvider === "runpod" && !RUNPOD_ENDPOINT_RE.test(config.endpoint ?? "")))
  ) {
    return mSource(msg("Configure a cloud provider and RunPod endpoint"));
  }
  if (
    d.kind === "cloud" &&
    config.cloudProvider === "colab" &&
    (!ColabGpuTypes.some((gpu) => gpu === d.accelerator) ||
      d.gpusTotal !== 1 ||
      (d.nodes ?? 1) !== 1 ||
      config.defaultImage ||
      d.usdPerGpuHour <= 0)
  ) {
    return mSource(
      msg("Colab requires one supported GPU, a positive hourly cost and the provider VM image"),
    );
  }
  if (
    d.kind === "cloud" &&
    (config.host ||
      (!config.defaultImage && config.cloudProvider !== "colab") ||
      (d.gpusTotal > 0 && !d.accelerator))
  ) {
    return mSource(msg("Cloud requires a local workspace, image and configured accelerator"));
  }
  if (d.kind === "cloud" && config.cloudProvider === "runpod" && (d.nodes ?? 1) !== 1) {
    return mSource(msg("Configure the endpoint worker shape as one node"));
  }
  if (
    d.kind === "cloud" &&
    config.cloudProvider === "hf" &&
    (d.gpusTotal < 1 || (d.nodes ?? 1) !== 1 || d.usdPerGpuHour <= 0 || config.isolatedNetwork)
  )
    return mSource(
      msg("Hugging Face Jobs requires a priced GPU on one node with open network access."),
    );
  return null;
}
