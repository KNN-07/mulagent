import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

// Shared research-harness domain. The ledger is the source of truth; every
// number a report shows is read from a RunMetric row with its runId attached.

export const ResearchProjectId = TrimmedNonEmptyString.pipe(Schema.brand("ResearchProjectId"));
export type ResearchProjectId = typeof ResearchProjectId.Type;
export const WorkflowNodeId = TrimmedNonEmptyString.pipe(Schema.brand("WorkflowNodeId"));
export type WorkflowNodeId = typeof WorkflowNodeId.Type;
export const BranchId = TrimmedNonEmptyString.pipe(Schema.brand("BranchId"));
export type BranchId = typeof BranchId.Type;
export const ResearchRunId = TrimmedNonEmptyString.pipe(Schema.brand("ResearchRunId"));
export type ResearchRunId = typeof ResearchRunId.Type;
export const FindingId = TrimmedNonEmptyString.pipe(Schema.brand("FindingId"));
export type FindingId = typeof FindingId.Type;
export const GateId = TrimmedNonEmptyString.pipe(Schema.brand("GateId"));
export type GateId = typeof GateId.Type;
export const BackendId = TrimmedNonEmptyString.pipe(Schema.brand("BackendId"));
export type BackendId = typeof BackendId.Type;
export const JobId = TrimmedNonEmptyString.pipe(Schema.brand("JobId"));
export type JobId = typeof JobId.Type;

export const ApprovalMode = Schema.Literals(["ask-always", "ask-risky", "autonomous"]);
export type ApprovalMode = typeof ApprovalMode.Type;

export function parseResearchArxivId(input: string): string | undefined {
  const value = input.trim().toLowerCase();
  const path = value.match(
    /^(?:https?:\/\/)?(?:(?:www\.|export\.)?arxiv|(?:www\.)?alphaxiv)\.org\/(?:abs|pdf|html|overview)\/([^?#]+?)(?:\.pdf)?\/?(?:[?#].*)?$/,
  )?.[1];
  const id = path ?? value.replace(/^arxiv:\s*/, "");
  return /^(?:\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z][a-z.-]{0,31}\/\d{7})(?:v[1-9]\d{0,4})?$/.test(
    id,
  )
    ? id
    : undefined;
}

const NonNegativeAmount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const ResearchSpendSettings = Schema.Struct({
  directorWorkers: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 }))),
  stopOnNonFinite: Schema.optional(Schema.Boolean),
  uncappedCompute: Schema.optional(Schema.Boolean),
  gpuHours: Schema.optional(NonNegativeAmount),
  usd: Schema.optional(NonNegativeAmount),
  riskGpuHours: Schema.optional(NonNegativeAmount),
  llmUsdPerWeek: Schema.optional(NonNegativeAmount),
});
export const ResearchComputeControl = Schema.Struct({
  stopped: Schema.Boolean,
});

export const ResearchProject = Schema.Struct({
  id: ResearchProjectId,
  projectId: ProjectId,
  threadId: Schema.optional(ThreadId),
  title: TrimmedNonEmptyString,
  goal: Schema.String,
  reproductionPaperId: Schema.optional(TrimmedNonEmptyString),
  hasImportedEvidence: Schema.optional(Schema.Boolean),
  workflow: TrimmedNonEmptyString,
  approvalMode: ApprovalMode,
  uncappedCompute: ResearchSpendSettings.fields.uncappedCompute,
  stopOnNonFinite: ResearchSpendSettings.fields.stopOnNonFinite,
  directorWorkers: ResearchSpendSettings.fields.directorWorkers,
  budget: Schema.Struct({
    gpuHours: Schema.Number,
    usd: Schema.Number,
    llmUsdPerWeek: Schema.Number,
  }),
  spent: Schema.Struct({ gpuHours: Schema.Number, usd: Schema.Number, llmUsd: Schema.Number }),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  riskGpuHours: ResearchSpendSettings.fields.riskGpuHours,
  codeRelease: Schema.optional(Schema.Literals(["release", "withhold"])),
});
export type ResearchProject = typeof ResearchProject.Type;

export const NodeStatus = Schema.Literals([
  "pending",
  "running",
  "waiting-gate",
  "waiting-question",
  "done",
  "failed",
  "pruned",
  "skipped",
]);
export type NodeStatus = typeof NodeStatus.Type;

export const NodeKind = Schema.Literals([
  "search",
  "survey",
  "ideas",
  "plan",
  "preflight",
  "repro",
  "experiment",
  "hillclimb",
  "prove",
  "merge",
  "review",
  "report",
  "custom",
]);
export type NodeKind = typeof NodeKind.Type;

export const ResearchDirection = Schema.Struct({
  role: Schema.Literals(["coder", "hardCoder", "debug"]),
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(700)),
  evidenceRunIds: Schema.Array(ResearchRunId).check(Schema.isMaxLength(6)),
  source: Schema.Literals(["model", "fallback"]),
});

export const WorkflowNode = Schema.Struct({
  direction: Schema.optional(ResearchDirection),
  id: WorkflowNodeId,
  researchProjectId: ResearchProjectId,
  key: TrimmedNonEmptyString,
  kind: NodeKind,
  agent: Schema.optional(TrimmedNonEmptyString),
  parentIds: Schema.Array(WorkflowNodeId),
  branchId: Schema.optional(BranchId),
  status: NodeStatus,
  title: Schema.String,
  summary: Schema.optional(Schema.String),
  verdict: Schema.optional(Schema.String),
  startedAt: Schema.optional(IsoDateTime),
  endedAt: Schema.optional(IsoDateTime),
});
export type WorkflowNode = typeof WorkflowNode.Type;

export const ScaleRung = Schema.Literals(["toy", "small", "target"]);
export type ScaleRung = typeof ScaleRung.Type;

export const BranchStatus = Schema.Literals([
  "running",
  "promoted",
  "done",
  "pruned",
  "failed",
  "skipped",
]);
export type BranchStatus = typeof BranchStatus.Type;

export const ResearchBranch = Schema.Struct({
  id: BranchId,
  researchProjectId: ResearchProjectId,
  label: TrimmedNonEmptyString,
  title: Schema.String,
  kind: Schema.Literals(["experiment", "lean", "hillclimb"]),
  status: BranchStatus,
  rung: ScaleRung,
  spec: Schema.optional(Schema.suspend(() => ExperimentSpec)),
  // A paused hillclimb accepts no new runs. Already submitted jobs may finish.
  paused: Schema.optional(Schema.Boolean),
  parentBranchId: Schema.optional(BranchId),
  gitBranch: Schema.optional(TrimmedNonEmptyString),
  threadId: Schema.optional(ThreadId),
  killRule: Schema.optional(Schema.String),
  budgetGpuHours: Schema.Number,
  spentGpuHours: Schema.Number,
});
export type ResearchBranch = typeof ResearchBranch.Type;

export const ResearchPriorWork = Schema.Array(
  Schema.Struct({
    paperId: Schema.NonEmptyString,
    difference: Schema.NonEmptyString,
  }),
);

export const DEFAULT_HILLCLIMB_TRIAL_LIMIT = 12;

export const ExperimentSpec = Schema.Struct({
  hypothesis: Schema.String,
  priorWork: Schema.optional(ResearchPriorWork),
  metric: TrimmedNonEmptyString,
  higherIsBetter: Schema.Boolean,
  baseline: Schema.optional(Schema.Number),
  seeds: Schema.Array(Schema.Int),
  editable: Schema.Array(TrimmedNonEmptyString),
  lockedEval: Schema.optional(
    Schema.Struct({ path: TrimmedNonEmptyString, commit: TrimmedNonEmptyString }),
  ),
  command: TrimmedNonEmptyString,
  resources: Schema.suspend(() => ResourceRequest),
  stopRule: Schema.optional(Schema.String),
  splitHash: Schema.optional(TrimmedNonEmptyString),
  splitId: Schema.optional(TrimmedNonEmptyString),
  baselineProtocol: Schema.optional(TrimmedNonEmptyString),
  frozenAt: Schema.optional(IsoDateTime),
  specHash: Schema.optional(TrimmedNonEmptyString),
  // Comparisons use named ledger metrics on the same run, with the scalar baseline as a fallback.
  comparisonAxis: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  comparisonBaselineMetric: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  trialLimit: Schema.optional(PositiveInt),
});
export type ExperimentSpec = typeof ExperimentSpec.Type;

export const RunVerdict = Schema.Literals(["keep", "discard", "crash", "checks-failed", "pending"]);
export type RunVerdict = typeof RunVerdict.Type;

export const IntegrityVerdict = Schema.Literals([
  "trusted",
  "preliminary",
  "rejected",
  "unchecked",
]);
export type IntegrityVerdict = typeof IntegrityVerdict.Type;

export const IntegrityCheck = Schema.Struct({
  name: Schema.Literals(["spec-diff", "leakage", "sanity", "stats"]),
  passed: Schema.Boolean,
  detail: Schema.String,
});
export type IntegrityCheck = typeof IntegrityCheck.Type;

export const Run = Schema.Struct({
  id: ResearchRunId,
  researchProjectId: ResearchProjectId,
  branchId: BranchId,
  nodeId: Schema.optional(WorkflowNodeId),
  number: PositiveInt,
  change: Schema.String,
  seed: Schema.optional(Schema.Int),
  status: Schema.Literals(["queued", "running", "finished", "failed", "cancelled"]),
  stopReason: Schema.optional(Schema.Literal("non-finite")),
  verdict: RunVerdict,
  integrity: IntegrityVerdict,
  checks: Schema.Array(IntegrityCheck),
  scope: Schema.optional(Schema.String),
  backendId: Schema.optional(BackendId),
  jobId: Schema.optional(JobId),
  sourceRef: Schema.optional(TrimmedNonEmptyString),
  sourceCommit: Schema.optional(TrimmedNonEmptyString),
  specHash: Schema.optional(TrimmedNonEmptyString),
  gainInterval: Schema.optional(
    Schema.Struct({
      lower: Schema.Finite,
      upper: Schema.Finite,
      effect: Schema.Finite,
      seeds: Schema.Array(Schema.Int),
      runIds: Schema.Array(ResearchRunId),
    }),
  ),
  codeHash: Schema.optional(TrimmedNonEmptyString),
  dataHash: Schema.optional(TrimmedNonEmptyString),
  gpuHours: Schema.Number,
  llmUsd: Schema.Number,
  trackerUrls: Schema.Array(
    Schema.Struct({ sink: Schema.Literals(["wandb", "mlflow"]), url: Schema.String }),
  ),
  createdAt: IsoDateTime,
  endedAt: Schema.optional(IsoDateTime),
  computeUsd: Schema.optional(NonNegativeAmount),
  llmTokens: Schema.optional(NonNegativeInt),
});
export type Run = typeof Run.Type;

export const RunMetric = Schema.Struct({
  runId: ResearchRunId,
  name: TrimmedNonEmptyString,
  value: Schema.Number,
  step: Schema.optional(NonNegativeInt),
  split: Schema.optional(Schema.Literals(["train", "val", "holdout", "test"])),
});
export type RunMetric = typeof RunMetric.Type;

const MetricReference = Schema.Struct({ runId: ResearchRunId, name: TrimmedNonEmptyString });

export const Finding = Schema.Struct({
  id: FindingId,
  researchProjectId: ResearchProjectId,
  label: TrimmedNonEmptyString,
  claim: Schema.String,
  evidenceRunIds: Schema.Array(ResearchRunId),
  scope: Schema.String,
  status: Schema.Literals([
    "draft",
    "critic-passed",
    "critic-broken",
    "approved",
    "rejected",
    "sent-back",
  ]),
  critic: Schema.Array(
    Schema.Struct({ attack: Schema.String, response: Schema.String, landed: Schema.Boolean }),
  ),
  caveats: Schema.Array(Schema.String),
  preliminary: Schema.optional(Schema.Boolean),
  authorModelFamily: Schema.optional(Schema.Literals(["openai", "anthropic", "google"])),
  ciMetricRefs: Schema.optional(Schema.Struct({ lower: MetricReference, upper: MetricReference })),
  criticModel: Schema.optional(TrimmedNonEmptyString),
});
export type Finding = typeof Finding.Type;

export function gainMetricRefs(runId: ResearchRunId) {
  return {
    lower: { runId, name: "mulagent.gain_ci_lower" },
    upper: { runId, name: "mulagent.gain_ci_upper" },
  };
}

export function researchFindingInterval(
  refs: Finding["ciMetricRefs"],
  evidence: ReadonlySet<ResearchRunId>,
  anchor: Run | undefined,
) {
  if (!refs || !anchor?.gainInterval || anchor.integrity !== "trusted") return;
  const names = gainMetricRefs(anchor.id);
  const interval = anchor.gainInterval;
  if (
    refs.lower.runId === anchor.id &&
    refs.upper.runId === anchor.id &&
    refs.lower.name === names.lower.name &&
    refs.upper.name === names.upper.name &&
    interval.runIds.includes(anchor.id) &&
    interval.runIds.every((id) => evidence.has(id))
  )
    return interval;
}

export const LeanClaim = Schema.Struct({
  name: TrimmedNonEmptyString,
  researchProjectId: ResearchProjectId,
  formalStatement: Schema.optional(Schema.String),
  informal: Schema.String,
  statementApproved: Schema.Boolean,
  status: Schema.Literals(["open", "proven", "disproved", "rejected"]),
  axioms: Schema.Array(Schema.String),
});
export type LeanClaim = typeof LeanClaim.Type;

export const GateKind = Schema.Literals([
  "pick-ideas",
  "budget",
  "claims",
  "lean-statement",
  "question",
]);
export type GateKind = typeof GateKind.Type;

export const Gate = Schema.Struct({
  id: GateId,
  researchProjectId: ResearchProjectId,
  nodeId: Schema.optional(WorkflowNodeId),
  branchId: Schema.optional(BranchId),
  runId: Schema.optional(ResearchRunId),
  budgetRequest: Schema.optional(
    Schema.Struct({
      seed: Schema.Int,
      maximumUsd: NonNegativeAmount,
      gpuHours: NonNegativeAmount,
    }),
  ),
  kind: GateKind,
  title: Schema.String,
  body: Schema.String,
  options: Schema.Array(
    Schema.Struct({ id: TrimmedNonEmptyString, label: Schema.String, recommended: Schema.Boolean }),
  ),
  multiSelect: Schema.Boolean,
  status: Schema.Literals(["open", "answered", "skipped"]),
  answer: Schema.optional(
    Schema.Struct({
      optionIds: Schema.Array(TrimmedNonEmptyString),
      note: Schema.optional(Schema.String),
    }),
  ),
  createdAt: IsoDateTime,
  answeredAt: Schema.optional(IsoDateTime),
  selectionLimit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
});
export type Gate = typeof Gate.Type;

export const ResourceRequest = Schema.Struct({
  gpus: NonNegativeInt,
  gpuMemGb: Schema.optional(Schema.Number),
  cpus: Schema.optional(PositiveInt),
  memGb: Schema.optional(Schema.Number),
  nodes: Schema.optional(PositiveInt),
  hours: Schema.Number,
  preemptibleOk: Schema.optional(Schema.Boolean),
  image: Schema.optional(TrimmedNonEmptyString),
});
export type ResourceRequest = typeof ResourceRequest.Type;

export const BackendKind = Schema.Literals([
  "local",
  "ssh",
  "slurm",
  "pbs",
  "kubernetes",
  "ray",
  "cloud",
]);
export type BackendKind = typeof BackendKind.Type;

export const BackendDescription = Schema.Struct({
  id: BackendId,
  kind: BackendKind,
  label: Schema.String,
  accelerator: Schema.optional(Schema.String),
  gpusTotal: NonNegativeInt,
  gpusFree: Schema.optional(NonNegativeInt),
  nodes: Schema.optional(PositiveInt),
  maxWallHours: Schema.optional(Schema.Number),
  preemptible: Schema.Boolean,
  usdPerGpuHour: Schema.Number,
  queueDepth: Schema.optional(NonNegativeInt),
  healthy: Schema.Boolean,
});
export type BackendDescription = typeof BackendDescription.Type;

export const CloudProvider = Schema.Literals(["modal", "runpod", "colab", "hf"]);
export type CloudProvider = typeof CloudProvider.Type;
export const ColabGpuTypes = ["T4", "L4", "G4", "H100", "A100"] as const;
export const CloudAccount = Schema.Struct({
  connected: Schema.Boolean,
  serverLogin: Schema.optional(Schema.Boolean),
  accountLabel: Schema.optional(Schema.String),
  balance: Schema.optional(
    Schema.Struct({ amount: Schema.Finite, unit: Schema.Literals(["usd", "compute_units"]) }),
  ),
  spendPerHour: Schema.optional(Schema.Finite),
  balanceUnavailableReason: Schema.optional(Schema.String),
  gpuTypes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      displayName: Schema.String,
      quantity: Schema.optional(PositiveInt),
      memoryGb: Schema.optional(Schema.Finite),
      usdPerGpuHour: Schema.optional(Schema.Finite),
      computeUnitsPerHour: Schema.optional(Schema.Finite),
      available: Schema.optional(Schema.Boolean),
    }),
  ),
  checkedAt: Schema.String,
});
export type CloudAccount = typeof CloudAccount.Type;
export const CloudConnection = Schema.Union([
  Schema.Struct({
    provider: Schema.Literals(["runpod", "hf"]),
    credentials: Schema.Struct({ apiKey: Schema.NonEmptyString }),
  }),
  Schema.Struct({
    provider: Schema.Literal("modal"),
    credentials: Schema.Struct({
      tokenId: Schema.NonEmptyString,
      tokenSecret: Schema.NonEmptyString,
    }),
  }),
  Schema.Struct({
    provider: Schema.Literal("colab"),
    credentials: Schema.Struct({ flowId: Schema.String, code: Schema.NonEmptyString }),
  }),
]);
export type CloudConnection = typeof CloudConnection.Type;
export const ColabSignIn = Schema.Struct({ flowId: Schema.String, verificationUrl: Schema.String });
export type ColabSignIn = typeof ColabSignIn.Type;

const SshPort = PositiveInt.check(Schema.isLessThanOrEqualTo(65535));
const isSshPort = Schema.is(SshPort);
const SshToken = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][\w.-]{0,252}$/));
const SshJumpHost = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter((value) =>
    value.split(",").every((hop) => {
      const match = /^(?:[\w.][\w.-]*@)?[a-zA-Z0-9][\w.-]*(?::([0-9]{1,5}))?$/.exec(hop);
      return match !== null && (match[1] === undefined || isSshPort(Number(match[1])));
    }),
  ),
);
export const BackendSshOptions = Schema.Struct({
  sshPort: Schema.optional(SshPort),
  sshHostKeyAlias: Schema.optional(SshToken),
  sshJumpHost: Schema.optional(SshJumpHost),
});
export const isBackendSshOptions = Schema.is(BackendSshOptions);
export function hasBackendSshOptions(config: typeof BackendSshOptions.Type) {
  return (
    config.sshPort !== undefined ||
    config.sshHostKeyAlias !== undefined ||
    config.sshJumpHost !== undefined
  );
}

export const BackendConfig = Schema.Struct({
  ...BackendSshOptions.fields,
  description: BackendDescription,
  workRoot: Schema.String,
  gpusPerNode: Schema.optional(Schema.Int),
  baseUsdPerHour: Schema.optional(Schema.Number),
  maxConcurrent: Schema.Int,
  spendCapUsd: Schema.Number,
  host: Schema.optional(Schema.String),
  partition: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  qos: Schema.optional(Schema.String),
  containerRuntime: Schema.optional(Schema.Literals(["docker", "podman"])),
  networks: Schema.optional(Schema.Array(Schema.String)),
  gpuMemGb: Schema.optional(Schema.Number),
  cpusPerNode: Schema.optional(Schema.Int),
  memGbPerNode: Schema.optional(Schema.Number),
  queueMinutesPerJob: Schema.optional(Schema.Number),
  namespace: Schema.optional(Schema.String),
  workspaceClaim: Schema.optional(Schema.String),
  defaultImage: Schema.optional(Schema.String),
  allowBare: Schema.optional(Schema.Boolean),
  network: Schema.optional(Schema.String),
  isolatedNetwork: Schema.optional(Schema.Boolean),
  preemptionRetries: Schema.optional(Schema.Int),
  cloudProvider: Schema.optional(CloudProvider),
  endpoint: Schema.optional(Schema.String),
});
export type BackendConfig = typeof BackendConfig.Type;

export function isRayDashboardUrl(value: string) {
  try {
    const url = new URL(value);
    return /^https?:\/\/[^/?#@\s\\]+\/?$/.test(value) && !!url.hostname;
  } catch {
    return false;
  }
}

export function researchExecution(c: BackendConfig, resources: ResourceRequest) {
  const { kind } = c.description;
  const image = resources.image ?? c.defaultImage;
  if (kind === "cloud" && c.cloudProvider === "hf")
    return image && (resources.nodes ?? 1) === 1
      ? { execution: "container" as const, image, network: "open" as const }
      : undefined;
  if (kind === "cloud" && c.cloudProvider === "colab")
    return !image && (resources.nodes ?? 1) === 1
      ? { execution: "vm" as const, network: "open" as const }
      : undefined;
  const managed = kind === "cloud" || kind === "kubernetes";
  if (managed && !(kind === "cloud" && c.cloudProvider === "modal") && !c.isolatedNetwork) return;
  if (image && (managed || c.containerRuntime) && ((resources.nodes ?? 1) === 1 || c.network))
    return { execution: "container" as const, image, network: c.network ?? "none" };
  if (!image && !managed && c.allowBare) return { execution: "bare" as const, network: undefined };
}

export const ResearchHostDiscovery = Schema.Struct({
  sshHosts: Schema.Array(
    Schema.Struct({
      alias: SshToken,
      hostname: Schema.optional(SshToken),
      user: Schema.optional(Schema.String),
      port: Schema.optional(SshPort),
      hasProxyJump: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(256)),
  localProbe: Schema.Struct({
    gpusDetected: NonNegativeInt,
    cpusDetected: Schema.optional(NonNegativeInt),
    memGbDetected: Schema.optional(NonNegativeInt),
    accelerator: Schema.optional(Schema.String),
    dockerAvailable: Schema.Boolean,
    podmanAvailable: Schema.Boolean,
    defaultWorkRoot: Schema.String,
  }),
});
export type ResearchHostDiscovery = typeof ResearchHostDiscovery.Type;

export const BackendSetup = Schema.Struct({
  configs: Schema.Array(BackendConfig),
  /** Set when research-backends.yaml exists but could not be loaded; the last good configs stay active. */
  configError: Schema.optional(Schema.String),
});
export type BackendSetup = typeof BackendSetup.Type;

export const BackendCheckName = Schema.Literals(["config", "connection", "workRoot", "capacity"]);
export type BackendCheckName = typeof BackendCheckName.Type;

export const BackendTestResult = Schema.Struct({
  healthy: Schema.Boolean,
  checks: Schema.Array(
    Schema.Struct({
      name: BackendCheckName,
      ok: Schema.Boolean,
      detail: Schema.optional(Schema.String),
    }),
  ),
  description: Schema.optional(BackendDescription),
});
export type BackendTestResult = typeof BackendTestResult.Type;

export const JobState = Schema.Literals([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
]);
export type JobState = typeof JobState.Type;

// Unverified progress is for monitoring only. Receipts supply the evidence for findings.
export const LiveRunMetrics = Schema.Struct({
  samples: PositiveInt,
  step: Schema.optional(NonNegativeInt),
  trainLoss: Schema.optional(Schema.Finite),
  holdout: Schema.optional(Schema.Finite),
  baseline: Schema.optional(Schema.Finite),
  nonFinite: Schema.optional(Schema.Boolean),
});

export const JobStatus = Schema.Struct({
  id: JobId,
  backendId: BackendId,
  runId: Schema.optional(ResearchRunId),
  state: JobState,
  nativeId: Schema.optional(Schema.String),
  estimatedStart: Schema.optional(Schema.String),
  preempted: Schema.optional(Schema.Boolean),
  live: Schema.optional(LiveRunMetrics),
  liveAt: Schema.optional(IsoDateTime),
  step: Schema.optional(NonNegativeInt),
  totalSteps: Schema.optional(NonNegativeInt),
  seedIndex: Schema.optional(NonNegativeInt),
  totalSeeds: Schema.optional(NonNegativeInt),
  gpus: Schema.optional(NonNegativeInt),
  etaMinutes: Schema.optional(NonNegativeInt),
  queuePosition: Schema.optional(NonNegativeInt),
  nodes: Schema.Array(Schema.String),
  startedAt: Schema.optional(IsoDateTime),
  endedAt: Schema.optional(IsoDateTime),
  exitCode: Schema.optional(Schema.Int),
  execution: Schema.optional(Schema.Literals(["container", "bare", "vm"])),
  network: Schema.optional(Schema.String),
  gpuHours: Schema.optional(NonNegativeAmount),
  usd: Schema.optional(NonNegativeAmount),
  collectionStatus: Schema.optional(Schema.Literals(["pending", "collected", "partial", "failed"])),
  collectionError: Schema.optional(Schema.String),
  logAvailable: Schema.optional(Schema.Boolean),
  artifacts: Schema.optional(Schema.Array(Schema.String)),
});
export type JobStatus = typeof JobStatus.Type;

export const ResearchSurveyClaim = Schema.Struct({
  claim: Schema.NonEmptyString,
  paperIds: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
});
export const ResearchSurvey = Schema.Struct({
  taxonomy: Schema.Array(
    Schema.Struct({
      label: Schema.NonEmptyString,
      claims: Schema.Array(ResearchSurveyClaim).check(Schema.isMinLength(1)),
    }),
  ),
  baselines: Schema.Array(
    Schema.Struct({
      method: Schema.NonEmptyString,
      dataset: Schema.NonEmptyString,
      metric: Schema.NonEmptyString,
      result: Schema.NonEmptyString,
      citation: Schema.Struct({
        paperId: Schema.NonEmptyString,
        page: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      }),
    }),
  ),
  openProblems: Schema.Array(ResearchSurveyClaim),
});
export const isResearchSurvey = Schema.is(ResearchSurvey);

export const ResearchPaper = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  authors: Schema.Array(Schema.String),
  abstract: Schema.optional(Schema.String),
  year: Schema.optional(Schema.Int),
  published: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  doi: Schema.optional(Schema.String),
  arxivId: Schema.optional(Schema.String),
  pmid: Schema.optional(Schema.String),
  bibtex: Schema.optional(Schema.String),
  excerpts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        page: Schema.Int.check(Schema.isGreaterThan(0)),
        text: Schema.NonEmptyString,
      }),
    ),
  ),
});
export const literatureProviders = [
  "arxiv",
  "semanticScholar",
  "openAlex",
  "alphaxiv",
  "biorxiv",
  "pubmed",
] as const;
const LiteratureProvider = Schema.Literals(literatureProviders);
export const LiteratureSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  sources: Schema.optional(
    Schema.Array(LiteratureProvider).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(literatureProviders.length),
    ),
  ),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(20))),
});
export const LiteratureSearchResult = Schema.Struct({
  papers: Schema.Array(ResearchPaper).check(Schema.isMaxLength(20)),
  warnings: Schema.Array(
    Schema.Struct({ source: LiteratureProvider, reason: Schema.Literal("unavailable") }),
  ),
});
export const PaperPreviewInput = Schema.Struct({
  paperId: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
});
export const PaperPreview = Schema.Struct({
  arxivId: TrimmedNonEmptyString,
  title: ResearchPaper.fields.title,
  authors: ResearchPaper.fields.authors,
  year: ResearchPaper.fields.year,
  abstract: ResearchPaper.fields.abstract,
  url: Schema.String,
  pdfUrl: Schema.String,
  codeUrl: Schema.optional(Schema.String),
});

const ResearchSweep = Schema.Struct({
  title: Schema.String,
  subtitle: Schema.optional(Schema.String),
  metric: TrimmedNonEmptyString,
  split: RunMetric.fields.split,
  higherIsBetter: Schema.optional(Schema.Boolean),
  unit: Schema.optional(Schema.String),
  rows: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      metric: Schema.optional(TrimmedNonEmptyString),
      treatmentRunIds: Schema.Array(ResearchRunId),
      baselineRunIds: Schema.optional(Schema.Array(ResearchRunId)),
      baselineValue: Schema.optional(Schema.Finite),
      note: Schema.optional(Schema.String),
    }),
  ),
});
export const ResearchReport = Schema.Struct({
  html: Schema.String,
  snapshotRevision: Schema.optional(NonNegativeInt),
  generatedAt: Schema.optional(IsoDateTime),
});
export type ResearchReport = typeof ResearchReport.Type;

export const PendingEdit = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  checkpointId: Schema.String,
  filesChanged: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  summary: Schema.String,
});
export type PendingEdit = typeof PendingEdit.Type;

export const ResearchSnapshot = Schema.Struct({
  revision: Schema.optional(NonNegativeInt),
  project: ResearchProject,
  nodes: Schema.Array(WorkflowNode),
  branches: Schema.Array(ResearchBranch),
  runs: Schema.Array(Run),
  findings: Schema.Array(Finding),
  gates: Schema.Array(Gate),
  leanClaims: Schema.Array(LeanClaim),
  pendingEdits: Schema.optional(Schema.Record(Schema.String, PendingEdit)),
  workflowYaml: Schema.optional(Schema.String),
  messages: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        body: Schema.String,
        createdAt: IsoDateTime,
        branchId: Schema.optional(Schema.String),
      }),
    ),
  ),
  metrics: Schema.Array(RunMetric).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  backends: Schema.Array(BackendDescription).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  workflowStepCompleted: NonNegativeInt.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  workflowStepTotal: NonNegativeInt.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  literature: Schema.optional(Schema.Array(ResearchPaper)),
  sweeps: Schema.optional(Schema.Array(ResearchSweep)),
  jobs: Schema.Array(JobStatus),
  stageArtifacts: Schema.optional(
    Schema.Array(
      Schema.Struct({ nodeId: WorkflowNodeId, kind: TrimmedNonEmptyString, output: Schema.Json }),
    ),
  ),
  sessions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        nodeId: WorkflowNodeId,
        threadId: ThreadId,
        startedAt: Schema.optional(IsoDateTime),
        workspace: Schema.optional(TrimmedNonEmptyString),
      }),
    ).check(Schema.isMaxLength(100)),
  ),
});
export type ResearchSnapshot = typeof ResearchSnapshot.Type;

// Navigation follows visible thread shells. Fleet pages opt in to one bounded detail list.
export const ResearchActivityQuery = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(Schema.isMaxLength(100)),
  view: Schema.optional(Schema.Literals(["agents", "loops", "compute", "log", "fleet"])),
  includeWorked: Schema.optional(Schema.Boolean),
});
export type ResearchActivityQuery = typeof ResearchActivityQuery.Type;

const ActivityLabel = Schema.String.check(Schema.isMaxLength(160));
const ThreadActivity = Schema.Struct({
  researchProjectId: ResearchProjectId,
  threadId: ThreadId,
  nodeId: Schema.optional(WorkflowNodeId),
  branchId: Schema.optional(BranchId),
  status: NodeStatus,
  gateId: Schema.optional(GateId),
  gateKind: Schema.optional(GateKind),
  runNumber: Schema.optional(PositiveInt),
  metric: Schema.optional(RunMetric),
  workStartedAt: Schema.optional(IsoDateTime),
  workEndedAt: Schema.optional(IsoDateTime),
});
export const ResearchActivity = Schema.Struct({
  runningAgents: NonNegativeInt,
  runningLoops: NonNegativeInt,
  runningJobs: NonNegativeInt,
  queuedJobs: NonNegativeInt,
  threads: Schema.Array(ThreadActivity).check(Schema.isMaxLength(100)),
  hourlyRuns: Schema.optional(
    Schema.Array(
      Schema.Struct({
        hourStart: IsoDateTime,
        count: NonNegativeInt,
      }),
    ).check(Schema.isMaxLength(24)),
  ),
  openGate: Schema.optional(
    Schema.Struct({ researchProjectId: ResearchProjectId, gateId: GateId }),
  ),
  agents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        ...ThreadActivity.fields,
        role: ActivityLabel,
        task: ActivityLabel,
        model: Schema.optional(ActivityLabel),
        startedAt: Schema.optional(IsoDateTime),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  loops: Schema.optional(
    Schema.Array(
      Schema.Struct({
        researchProjectId: ResearchProjectId,
        branchId: BranchId,
        title: ActivityLabel,
        status: BranchStatus,
        paused: Schema.optional(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  jobs: Schema.optional(
    Schema.Array(
      Schema.Struct({
        researchProjectId: ResearchProjectId,
        jobId: JobId,
        backendId: BackendId,
        runId: Schema.optional(ResearchRunId),
        state: JobState,
        gpus: Schema.optional(NonNegativeInt),
        startedAt: Schema.optional(IsoDateTime),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  recentRuns: Schema.optional(
    Schema.Array(
      Schema.Struct({
        researchProjectId: ResearchProjectId,
        branchId: BranchId,
        runId: ResearchRunId,
        number: PositiveInt,
        change: ActivityLabel,
        verdict: RunVerdict,
        status: Schema.optional(Run.fields.status),
        createdAt: IsoDateTime,
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  fleet: Schema.optional(
    Schema.Struct({
      sessions: Schema.Array(
        Schema.Struct({
          id: ActivityLabel,
          projectId: ProjectId,
          title: ActivityLabel,
          group: Schema.Literals(["waiting-question", "ready-review", "running", "done"]),
          findingId: Schema.optional(FindingId),
          branchId: Schema.optional(BranchId),
        }),
      ).check(Schema.isMaxLength(80)),
      runs: NonNegativeInt,
      gpusInUse: NonNegativeInt,
      firstRunAt: Schema.optional(IsoDateTime),
      llmUsd: Schema.Number,
      computeUsd: Schema.Number,
      unpricedGpuHours: Schema.Array(
        Schema.Struct({
          backendId: BackendId,
          gpuHours: Schema.Number,
        }),
      ).check(Schema.isMaxLength(50)),
    }),
  ),
});
export type ResearchActivity = typeof ResearchActivity.Type;

export const ResearchMetricsBody = Schema.Struct({
  batchId: Schema.optional(TrimmedNonEmptyString),
  metrics: Schema.Array(
    Schema.Struct({
      name: RunMetric.fields.name,
      value: Schema.Finite,
      step: RunMetric.fields.step,
      split: RunMetric.fields.split,
    }),
  ),
});
export const ResearchParamsBody = Schema.Struct({
  params: Schema.Record(Schema.String, Schema.Json),
});
export const ResearchArtifactsBody = Schema.Struct({
  artifact: Schema.Struct({
    path: Schema.String,
    name: Schema.String,
    type: Schema.String,
    sizeBytes: Schema.optional(NonNegativeInt),
    sha256: Schema.optional(TrimmedNonEmptyString),
  }),
});
export const ResearchRunInput = Schema.Struct({
  researchProjectId: ResearchProjectId,
  runId: ResearchRunId,
});
export const ResearchJobLogs = Schema.Struct({
  text: Schema.String,
  truncated: Schema.Boolean,
  live: Schema.Boolean,
});
export type ResearchJobLogs = typeof ResearchJobLogs.Type;
export const ResearchArtifact = Schema.Struct({
  id: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  filename: Schema.String,
  sizeBytes: NonNegativeInt,
  contentType: Schema.String,
  sha256: Schema.optional(TrimmedNonEmptyString),
});
export type ResearchArtifact = typeof ResearchArtifact.Type;
export const ResearchRunDetail = Schema.Struct({
  run: Run,
  spec: Schema.optional(ExperimentSpec),
  params: ResearchParamsBody.fields.params,
  metrics: Schema.Array(RunMetric),
  job: Schema.optional(JobStatus),
  logAvailable: Schema.Boolean,
  artifacts: Schema.Array(ResearchArtifact),
});
export type ResearchRunDetail = typeof ResearchRunDetail.Type;
export const ResearchCompareRunsInput = Schema.Struct({
  researchProjectId: ResearchProjectId,
  baseRunId: ResearchRunId,
  targetRunId: ResearchRunId,
});
export type ResearchCompareRunsInput = typeof ResearchCompareRunsInput.Type;

export const ResearchRevisePlanInput = Schema.Struct({
  researchProjectId: ResearchProjectId,
  branchId: BranchId,
  title: Schema.optional(TrimmedNonEmptyString),
  spec: ExperimentSpec,
  budgetGpuHours: Schema.optional(NonNegativeAmount),
});
export type ResearchRevisePlanInput = typeof ResearchRevisePlanInput.Type;

const compatibilityReason = Schema.Literals([
  "different-metric",
  "different-direction",
  "different-split",
  "different-data-hash",
  "different-split-hash",
  "different-eval-lock",
  "different-spec",
  "missing-evidence",
]);
export const ResearchRunComparison = Schema.Struct({
  ...ResearchCompareRunsInput.fields,
  compatibility: Schema.Struct({
    status: Schema.Literals(["compatible", "caution", "incompatible"]),
    reasons: Schema.Array(compatibilityReason),
  }),
  metricDeltas: Schema.Array(
    Schema.Struct({
      name: RunMetric.fields.name,
      split: RunMetric.fields.split,
      base: Schema.Finite,
      target: Schema.Finite,
      delta: Schema.Finite,
    }),
  ),
  parameterDiffs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.Literals(["added", "removed", "changed"]),
      base: Schema.optional(Schema.Json),
      target: Schema.optional(Schema.Json),
    }),
  ),
  resourceDeltas: Schema.Struct({
    gpuHours: Schema.NullOr(Schema.Finite),
    computeUsd: Schema.NullOr(Schema.Finite),
    durationMs: Schema.NullOr(Schema.Finite),
  }),
  diff: Schema.optional(Schema.String),
  diffTruncated: Schema.Boolean,
  diffUnavailableReason: Schema.optional(
    Schema.Literals(["missing-commit", "invalid-commit", "identical-commits", "git-unavailable"]),
  ),
});
export type ResearchRunComparison = typeof ResearchRunComparison.Type;

export const ResearchFinishBody = Schema.Struct({
  status: Schema.Literals(["finished", "failed", "cancelled"]),
  trackerUrls: Schema.optional(Run.fields.trackerUrls),
  exitCode: Schema.optional(Schema.Int),
  codeHash: Run.fields.codeHash,
  dataHash: Run.fields.dataHash,
  error: Schema.optional(Schema.String),
  llmTokens: Run.fields.llmTokens,
  llmUsd: Schema.optional(NonNegativeAmount),
});
export const ResearchStatusBody = Schema.Struct({
  status: Schema.Literals(["running"]),
  step: JobStatus.fields.step,
  totalSteps: JobStatus.fields.totalSteps,
  seedIndex: JobStatus.fields.seedIndex,
  totalSeeds: JobStatus.fields.totalSeeds,
  gpus: JobStatus.fields.gpus,
  etaMinutes: JobStatus.fields.etaMinutes,
  codeHash: Run.fields.codeHash,
  dataHash: Run.fields.dataHash,
});

export const ResearchOverleafRequest = Schema.Struct({
  researchProjectId: ResearchProjectId,
  action: Schema.Literals(["status", "review", "pull", "publish", "unlink"]),
  remote: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  revision: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  replace: Schema.optional(Schema.Boolean),
});
export type ResearchOverleafRequest = typeof ResearchOverleafRequest.Type;

export const ResearchOverleafState = Schema.Struct({
  configured: Schema.Boolean,
  remote: Schema.optional(Schema.String),
  saved: Schema.optional(Schema.String),
  review: Schema.optional(
    Schema.Struct({
      revision: TrimmedNonEmptyString,
      existing: Schema.optional(Schema.String),
      proposed: Schema.optional(Schema.String),
      approved: Schema.Boolean,
    }),
  ),
});
export type ResearchOverleafState = typeof ResearchOverleafState.Type;
