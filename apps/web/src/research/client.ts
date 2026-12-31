import type {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  CloudProvider,
  CloudConnection,
  CloudAccount,
  ColabSignIn,
  ApprovalMode,
  BackendConfig,
  BackendDescription,
  BackendId,
  ResearchHostDiscovery,
  LiteratureSearchInput,
  LiteratureSearchResult,
  PaperPreviewInput,
  PaperPreview,
  BackendSetup,
  BackendTestResult,
  BranchId,
  Finding,
  FindingId,
  Gate,
  GateId,
  ResearchActivity,
  ResearchActivityQuery,
  ResearchBranch,
  ResearchProject,
  ResearchProjectId,
  ResearchRunId,
  ResearchCompareRunsInput,
  ResearchRunComparison,
  ResearchRevisePlanInput,
  ResearchReport,
  ResearchRunDetail,
  ResearchJobLogs,
  ResearchSnapshot,
  ResearchSpendSettings,
} from "@t3tools/contracts/research";

export interface ResearchProjectBudget {
  readonly gpuHours: number;
  readonly usd: number;
  readonly llmUsdPerWeek: number;
}

export type ResearchThreadEvent =
  | {
      readonly id: string;
      readonly kind: "user-message";
      readonly text: string;
      readonly createdAt: IsoDateTime;
    }
  | {
      readonly id: string;
      readonly kind: "agent-message";
      readonly text: string;
      readonly createdAt: IsoDateTime;
      readonly relatedFindingId?: FindingId;
    }
  | {
      readonly id: string;
      readonly kind: "file-edit";
      readonly path: string;
      readonly additions: number;
      readonly deletions: number;
      readonly createdAt: IsoDateTime;
    }
  | {
      readonly id: string;
      readonly kind: "command-run";
      readonly command: string;
      readonly durationLabel: string;
      readonly runId?: ResearchRunId;
      readonly createdAt: IsoDateTime;
    }
  | {
      readonly id: string;
      readonly kind: "lean-proved";
      readonly claimName: string;
      readonly durationLabel: string;
      readonly createdAt: IsoDateTime;
    }
  | {
      readonly id: string;
      readonly kind: "branch-pruned";
      readonly branchLabel: string;
      readonly detail: string;
      readonly createdAt: IsoDateTime;
    };

export interface ComparisonRow {
  readonly axisValue: number;
  readonly treatmentValue: number;
  readonly baselineValue: number;
}

export interface ComparisonTable {
  readonly branchId?: BranchId;
  readonly axis: string;
  readonly metric: string;
  readonly rows: ReadonlyArray<ComparisonRow>;
}

export interface BranchLiveTelemetry {
  readonly step: number;
  readonly totalSteps: number;
  readonly seedIndex: number;
  readonly totalSeeds: number;
  readonly gpus: number;
  readonly etaMinutes: number;
  readonly runIndex: number;
  readonly totalBudgetRuns?: number;
  readonly elapsedLabel: string;
}

export interface BranchSessionItem {
  readonly id: string;
  readonly threadId?: ThreadId;
  readonly workspace?: string;
  readonly title: string;
  readonly status: "running" | "done" | "waiting";
  readonly detail: string;
  readonly ageLabel: string;
}

export interface WorkspaceFileEntry {
  readonly path: string;
  readonly name: string;
  readonly folder: string;
  readonly modified?: boolean;
  readonly locked?: boolean;
  readonly preview?: string;
}

export interface PendingWorkspaceEdit {
  readonly filesChanged: number;
  readonly additions: number;
  readonly deletions: number;
  readonly summary: string;
}

export interface BranchWorkspaceExtras {
  readonly docPath: string;
  readonly docUpdatedLabel: string;
  readonly agentPrompt: string;
  readonly thoughtDurationLabel: string;
  readonly integritySummary: string;
  readonly sessions: ReadonlyArray<BranchSessionItem>;
  readonly files: ReadonlyArray<WorkspaceFileEntry>;
  readonly pendingEdit: PendingWorkspaceEdit | null;
  readonly agentNotes: ReadonlyArray<string>;
}

export interface VenueChecklistItem {
  readonly id: "error-bars" | "compute" | "limitations";
  readonly present: boolean;
}

export interface ResearchWorkspaceSnapshot extends ResearchSnapshot {
  readonly workedDurationLabel: string;
  readonly threadEvents: ReadonlyArray<ResearchThreadEvent>;
  readonly comparisons: ReadonlyArray<ComparisonTable>;
  readonly branchLiveTelemetry: Readonly<Record<string, BranchLiveTelemetry>>;
  readonly branchWorkspaces: Readonly<Record<string, BranchWorkspaceExtras>>;
  readonly workflowYaml: string;
}

export interface ResearchClient {
  compareRuns(
    input: ResearchCompareRunsInput,
    environmentId?: EnvironmentId,
  ): Promise<ResearchRunComparison>;
  revisePlan(
    input: ResearchRevisePlanInput,
    environmentId?: EnvironmentId,
  ): Promise<ResearchBranch>;
  fetchArtifact(
    input: {
      researchProjectId: ResearchProjectId;
      runId: ResearchRunId;
      artifactId: string;
      preview?: boolean;
    },
    environmentId?: EnvironmentId,
  ): Promise<{
    status: number;
    bytes: Uint8Array;
    truncated: boolean;
    contentType: string | undefined;
  }>;
  getRunDetail(
    researchProjectId: ResearchProjectId,
    runId: ResearchRunId,
    environmentId?: EnvironmentId,
  ): Promise<ResearchRunDetail>;
  getJobLogs(
    researchProjectId: ResearchProjectId,
    runId: ResearchRunId,
    environmentId?: EnvironmentId,
  ): Promise<ResearchJobLogs>;
  cancelJob(
    researchProjectId: ResearchProjectId,
    runId: ResearchRunId,
    environmentId?: EnvironmentId,
  ): Promise<void>;
  retryCollection(
    researchProjectId: ResearchProjectId,
    runId: ResearchRunId,
    environmentId?: EnvironmentId,
  ): Promise<void>;

  setKillRule(
    researchProjectId: ResearchProjectId,
    branchId: BranchId,
    rule: string | null,
    environmentId: EnvironmentId,
  ): Promise<void>;
  setCodeRelease(
    researchProjectId: ResearchProjectId,
    choice: NonNullable<ResearchProject["codeRelease"]> | null,
    environmentId: EnvironmentId,
  ): Promise<void>;
  setSpendSettings(
    projectId: ProjectId,
    settings: typeof ResearchSpendSettings.Type,
    environmentId: EnvironmentId,
  ): Promise<ResearchProject>;
  listProjects(environmentId?: EnvironmentId): Promise<ReadonlyArray<ResearchProject>>;
  listBackends(environmentId?: EnvironmentId): Promise<ReadonlyArray<BackendDescription>>;
  getCloudAccount(provider: CloudProvider, environmentId?: EnvironmentId): Promise<CloudAccount>;
  connectCloudProvider(
    input: CloudConnection,
    environmentId?: EnvironmentId,
  ): Promise<CloudAccount>;
  disconnectCloudProvider(provider: CloudProvider, environmentId?: EnvironmentId): Promise<void>;
  startColabSignIn(environmentId?: EnvironmentId): Promise<ColabSignIn>;
  listSshHosts(environmentId?: EnvironmentId): Promise<ResearchHostDiscovery>;
  searchLiterature(
    input: typeof LiteratureSearchInput.Type,
    environmentId?: EnvironmentId,
  ): Promise<typeof LiteratureSearchResult.Type>;
  previewPaper(
    input: typeof PaperPreviewInput.Type,
    environmentId?: EnvironmentId,
  ): Promise<typeof PaperPreview.Type>;
  getBackendSetup(environmentId?: EnvironmentId): Promise<BackendSetup>;
  saveBackend(
    config: BackendConfig,
    replaceId?: BackendId,
    environmentId?: EnvironmentId,
  ): Promise<BackendSetup>;
  removeBackend(backendId: BackendId, environmentId?: EnvironmentId): Promise<BackendSetup>;
  testBackend(config: BackendConfig, environmentId?: EnvironmentId): Promise<BackendTestResult>;
  reloadBackends(environmentId?: EnvironmentId): Promise<BackendSetup>;
  getSnapshot(
    researchProjectId: ResearchProjectId,
    environmentId?: EnvironmentId,
  ): Promise<ResearchWorkspaceSnapshot>;
  subscribe(
    researchProjectId: ResearchProjectId,
    onSnapshot: (snapshot: ResearchWorkspaceSnapshot) => void,
    environmentId?: EnvironmentId,
  ): () => void;
  subscribeProjects(
    onProjects: (projects: ReadonlyArray<ResearchProject>) => void,
    environmentId?: EnvironmentId,
  ): () => void;
  getActivity?(
    query: ResearchActivityQuery,
    environmentId?: EnvironmentId,
  ): Promise<ResearchActivity>;
  answerGate(
    gateId: GateId,
    optionIds: ReadonlyArray<string>,
    note?: string,
    environmentId?: EnvironmentId,
  ): Promise<Gate>;
  skipGate(gateId: GateId, environmentId?: EnvironmentId): Promise<Gate>;
  approveFinding(
    findingId: FindingId,
    note?: string,
    environmentId?: EnvironmentId,
  ): Promise<Finding>;
  sendBack(findingId: FindingId, note?: string, environmentId?: EnvironmentId): Promise<Finding>;
  reject(findingId: FindingId, note?: string, environmentId?: EnvironmentId): Promise<Finding>;
  pruneBranch(
    branchId: BranchId,
    reason?: string,
    environmentId?: EnvironmentId,
  ): Promise<ResearchBranch>;
  forkBranch(
    branchId: BranchId,
    title?: string,
    environmentId?: EnvironmentId,
  ): Promise<ResearchBranch>;
  setLoopPaused(
    environmentId: EnvironmentId,
    branchId: BranchId,
    paused: boolean,
  ): Promise<ResearchBranch>;
  activateProject(
    environmentId: EnvironmentId,
    researchProjectId: ResearchProjectId,
    goal: string,
    uncappedCompute?: boolean,
  ): Promise<ResearchProject>;
  generateWorkflow(
    input: { prompt: string; currentSource?: string },
    environmentId?: EnvironmentId,
  ): Promise<{ source: string }>;
  updateWorkflow(
    researchProjectId: ResearchProjectId,
    source: string,
    environmentId?: EnvironmentId,
  ): Promise<ResearchProject>;
  startProject(
    goal: string,
    workflow: string,
    approvalMode: ApprovalMode,
    budget: ResearchProjectBudget,
    title?: string,
    environmentId?: EnvironmentId,
    uncappedCompute?: boolean,
    workflowSource?: string,
    options?: { arxivId?: string | undefined; directorWorkers?: number | undefined },
  ): Promise<ResearchProject>;
  getReport(
    researchProjectId: ResearchProjectId,
    environmentId?: EnvironmentId,
  ): Promise<ResearchReport>;
  getReportHtml(
    researchProjectId: ResearchProjectId,
    environmentId?: EnvironmentId,
  ): Promise<string>;
  postMessage(
    researchProjectId: ResearchProjectId,
    body: string,
    branchId?: BranchId,
    environmentId?: EnvironmentId,
  ): Promise<void>;
  resolvePendingEdit(
    researchProjectId: ResearchProjectId,
    branchId: BranchId,
    action: "keep" | "undo",
    environmentId?: EnvironmentId,
  ): Promise<void>;
}
