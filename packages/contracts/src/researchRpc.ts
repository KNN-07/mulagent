import * as S from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import * as R from "./research.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
export class ResearchOperationError extends S.TaggedError<ResearchOperationError>()(
  "ResearchOperationError",
  { operation: S.String, cause: S.optionalKey(S.Defect()) },
) {
  override get message() {
    return `Research operation failed (${this.operation}).`;
  }
}
const error = S.Union([ResearchOperationError, EnvironmentAuthorizationError]);
const optionalText = S.optional(S.String);
export const RESEARCH_METHODS = {
  researchCompareRuns: "research.compareRuns",
  researchRevisePlan: "research.revisePlan",
  researchGetRunDetail: "research.getRunDetail",
  researchGetJobLogs: "research.getJobLogs",
  researchCancelJob: "research.cancelJob",
  researchRetryCollection: "research.retryCollection",

  researchListProjects: "research.listProjects",
  researchExportBundle: "research.exportBundle",
  researchImportBundle: "research.importBundle",
  researchListSshHosts: "research.listSshHosts",
  researchSearchLiterature: "research.searchLiterature",
  researchPreviewPaper: "research.previewPaper",
  researchListBackends: "research.listBackends",
  researchGetCloudAccount: "research.getCloudAccount",
  researchConnectCloudProvider: "research.connectCloudProvider",
  researchDisconnectCloudProvider: "research.disconnectCloudProvider",
  researchStartColabSignIn: "research.startColabSignIn",
  researchGetBackendSetup: "research.getBackendSetup",
  researchSaveBackend: "research.saveBackend",
  researchRemoveBackend: "research.removeBackend",
  researchTestBackend: "research.testBackend",
  researchReloadBackends: "research.reloadBackends",
  researchGetSnapshot: "research.getSnapshot",
  researchSubscribeSnapshot: "research.subscribeSnapshot",
  researchSubscribeProjects: "research.subscribeProjects",
  researchSyncOverleaf: "research.syncOverleaf",
  researchGetReportHtml: "research.getReportHtml",
  researchSetLoopPaused: "research.setLoopPaused",
  researchActivateProject: "research.activateProject",
  researchSubscribeActivity: "research.subscribeActivity",
  researchGenerateWorkflow: "research.generateWorkflow",
  researchUpdateWorkflow: "research.updateWorkflow",
  researchStartProject: "research.startProject",
  researchAnswerGate: "research.answerGate",
  researchSkipGate: "research.skipGate",
  researchApproveFinding: "research.approveFinding",
  researchSendBackFinding: "research.sendBackFinding",
  researchRejectFinding: "research.rejectFinding",
  researchPruneBranch: "research.pruneBranch",
  researchForkBranch: "research.forkBranch",
  researchPostMessage: "research.postMessage",
  researchResolvePendingEdit: "research.resolvePendingEdit",
  researchSetKillRule: "research.setKillRule",
  researchSetCodeRelease: "research.setCodeRelease",
  researchSetSpendSettings: "research.setSpendSettings",
} as const;
export const researchRpcs = [
  Rpc.make(RESEARCH_METHODS.researchCompareRuns, {
    payload: R.ResearchCompareRunsInput,
    success: R.ResearchRunComparison,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchRevisePlan, {
    payload: R.ResearchRevisePlanInput,
    success: R.ResearchBranch,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetRunDetail, {
    payload: R.ResearchRunInput,
    success: R.ResearchRunDetail,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetJobLogs, {
    payload: R.ResearchRunInput,
    success: R.ResearchJobLogs,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchCancelJob, {
    payload: R.ResearchRunInput,
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchRetryCollection, {
    payload: R.ResearchRunInput,
    success: S.Void,
    error,
  }),

  Rpc.make(RESEARCH_METHODS.researchExportBundle, {
    payload: S.Struct({ researchProjectId: R.ResearchProjectId }),
    success: S.Struct({ path: TrimmedNonEmptyString }),
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchImportBundle, {
    payload: S.Struct({ path: TrimmedNonEmptyString.check(S.isMaxLength(4096)) }),
    success: R.ResearchProject,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchListProjects, {
    payload: S.Struct({}),
    success: S.Array(R.ResearchProject),
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchListSshHosts, {
    payload: S.Struct({}),
    success: R.ResearchHostDiscovery,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSearchLiterature, {
    payload: R.LiteratureSearchInput,
    success: R.LiteratureSearchResult,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchPreviewPaper, {
    payload: R.PaperPreviewInput,
    success: R.PaperPreview,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchListBackends, {
    payload: S.Struct({}),
    success: S.Array(R.BackendDescription),
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetCloudAccount, {
    payload: S.Struct({ provider: R.CloudProvider }),
    success: R.CloudAccount,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchConnectCloudProvider, {
    payload: R.CloudConnection,
    success: R.CloudAccount,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchDisconnectCloudProvider, {
    payload: S.Struct({ provider: R.CloudProvider }),
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchStartColabSignIn, {
    payload: S.Struct({}),
    success: R.ColabSignIn,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetBackendSetup, {
    payload: S.Struct({}),
    success: R.BackendSetup,
    error,
  }),
  // `replaceId` renames or edits an existing backend; omit it to add a new one.
  Rpc.make(RESEARCH_METHODS.researchSaveBackend, {
    payload: S.Struct({ config: R.BackendConfig, replaceId: S.optional(R.BackendId) }),
    success: R.BackendSetup,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchRemoveBackend, {
    payload: S.Struct({ backendId: R.BackendId }),
    success: R.BackendSetup,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchTestBackend, {
    payload: S.Struct({ config: R.BackendConfig }),
    success: R.BackendTestResult,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchReloadBackends, {
    payload: S.Struct({}),
    success: R.BackendSetup,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetSnapshot, {
    payload: S.Struct({ researchProjectId: R.ResearchProjectId }),
    success: R.ResearchSnapshot,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSubscribeSnapshot, {
    payload: S.Struct({ researchProjectId: R.ResearchProjectId, imported: S.optional(S.Boolean) }),
    success: R.ResearchSnapshot,
    error,
    stream: true,
  }),
  Rpc.make(RESEARCH_METHODS.researchSubscribeProjects, {
    payload: S.Struct({}),
    success: S.Array(R.ResearchProject),
    error,
    stream: true,
  }),
  Rpc.make(RESEARCH_METHODS.researchSyncOverleaf, {
    payload: R.ResearchOverleafRequest,
    success: R.ResearchOverleafState,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchGetReportHtml, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      includeMetadata: S.optional(S.Boolean),
    }),
    success: S.Union([S.String, R.ResearchReport]),
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSetLoopPaused, {
    payload: S.Struct({ branchId: R.BranchId, paused: S.Boolean }),
    success: R.ResearchBranch,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchActivateProject, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      goal: TrimmedNonEmptyString,
      uncappedCompute: R.ResearchProject.fields.uncappedCompute,
    }),
    success: R.ResearchProject,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSubscribeActivity, {
    payload: R.ResearchActivityQuery,
    success: R.ResearchActivity,
    error,
    stream: true,
  }),
  Rpc.make(RESEARCH_METHODS.researchGenerateWorkflow, {
    payload: S.Struct({ prompt: TrimmedNonEmptyString, currentSource: optionalText }),
    success: S.Struct({ source: S.String }),
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchUpdateWorkflow, {
    payload: S.Struct({ researchProjectId: R.ResearchProjectId, source: S.String }),
    success: R.ResearchProject,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchStartProject, {
    payload: S.Struct({
      goal: S.NonEmptyString,
      title: optionalText,
      workflow: S.Literals(["hillclimb", "research", "survey", "reproduce", "prove", "custom"]),
      workflowSource: optionalText,
      arxivId: S.optional(TrimmedNonEmptyString),
      directorWorkers: R.ResearchProject.fields.directorWorkers,
      approvalMode: R.ApprovalMode,
      budget: R.ResearchProject.fields.budget,
      uncappedCompute: R.ResearchProject.fields.uncappedCompute,
    }).check(
      S.makeFilter(
        (input) =>
          (input.workflow === "custom") === (input.workflowSource !== undefined) ||
          "Supply workflowSource exactly when workflow is custom.",
      ),
    ),
    success: R.ResearchProject,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchAnswerGate, {
    payload: S.Struct({ gateId: R.GateId, optionIds: S.Array(S.String), note: optionalText }),
    success: R.Gate,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSkipGate, {
    payload: S.Struct({ gateId: R.GateId }),
    success: R.Gate,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchApproveFinding, {
    payload: S.Struct({ findingId: R.FindingId, note: optionalText }),
    success: R.Finding,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSendBackFinding, {
    payload: S.Struct({ findingId: R.FindingId, note: optionalText }),
    success: R.Finding,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchRejectFinding, {
    payload: S.Struct({ findingId: R.FindingId, note: optionalText }),
    success: R.Finding,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchPruneBranch, {
    payload: S.Struct({ branchId: R.BranchId, reason: optionalText }),
    success: R.ResearchBranch,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchForkBranch, {
    payload: S.Struct({ branchId: R.BranchId, title: optionalText }),
    success: R.ResearchBranch,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchPostMessage, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      body: S.NonEmptyString,
      branchId: S.optional(R.BranchId),
    }),
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchResolvePendingEdit, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      branchId: R.BranchId,
      action: S.Literals(["keep", "undo"]),
    }),
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSetKillRule, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      branchId: R.BranchId,
      rule: S.NullOr(TrimmedNonEmptyString.check(S.isMaxLength(1000))),
    }),
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSetCodeRelease, {
    payload: S.Struct({
      researchProjectId: R.ResearchProjectId,
      choice: S.NullOr(S.Literals(["release", "withhold"])),
    }),
    success: S.Void,
    error,
  }),
  Rpc.make(RESEARCH_METHODS.researchSetSpendSettings, {
    payload: S.Struct({
      projectId: R.ResearchProject.fields.projectId,
      ...R.ResearchSpendSettings.fields,
    }),
    success: R.ResearchProject,
    error,
  }),
] as const;
