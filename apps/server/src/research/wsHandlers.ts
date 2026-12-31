import type { ResearchProjectId, ResearchRunInput } from "@t3tools/contracts/research";
import { ResearchOperationError, researchRpcs } from "@t3tools/contracts/researchRpc";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Stream from "effect/Stream";

import * as ResearchAgentService from "./ResearchAgentService.ts";
import * as ResearchComputeService from "./ResearchComputeService.ts";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";
import * as ResearchReportService from "./ResearchReportService.ts";
import * as ResearchWorkflowService from "./ResearchWorkflowService.ts";

const ResearchRpcGroup = RpcGroup.make(...researchRpcs);
const isResearchOperationError = Schema.is(ResearchOperationError);

export const runHandlers = (compute: ResearchComputeService.ResearchComputeService["Service"]) => ({
  [WS_METHODS.researchGetRunDetail]: ({ researchProjectId, runId }: typeof ResearchRunInput.Type) =>
    compute.getRunDetail(researchProjectId, runId),
  [WS_METHODS.researchGetJobLogs]: ({ researchProjectId, runId }: typeof ResearchRunInput.Type) =>
    compute.jobLogs(researchProjectId, runId),
  [WS_METHODS.researchCancelJob]: ({ researchProjectId, runId }: typeof ResearchRunInput.Type) =>
    compute.cancelJob(researchProjectId, runId),
  [WS_METHODS.researchRetryCollection]: ({
    researchProjectId,
    runId,
  }: typeof ResearchRunInput.Type) => compute.retryCollection(researchProjectId, runId),
});

export const makeResearchWsHandlers = Effect.gen(function* () {
  const researchStore = yield* ResearchLedgerService.ResearchLedgerService;
  const agent = yield* ResearchAgentService.ResearchAgentService;
  const compute = yield* ResearchComputeService.ResearchComputeService;
  const workflow = yield* ResearchWorkflowService.ResearchWorkflowService;
  const reports = yield* ResearchReportService.ResearchReportService;
  const projects = researchStore.listProjects;
  const snapshot = (id: ResearchProjectId) =>
    Effect.try({
      try: () => ({ ...researchStore.snapshot(id), backends: compute.descriptions() }),
      catch: () => new ResearchOperationError({ operation: "get snapshot" }),
    });
  return ResearchRpcGroup.of({
    ...runHandlers(compute),
    [WS_METHODS.researchListProjects]: () => projects,
    [WS_METHODS.researchExportBundle]: (i) => workflow.exportBundle(i.researchProjectId),
    [WS_METHODS.researchImportBundle]: (i) => workflow.importBundle(i.path),
    [WS_METHODS.researchListBackends]: () => Effect.sync(compute.descriptions),
    [WS_METHODS.researchGetCloudAccount]: ({ provider }) => compute.getCloudAccount(provider),
    [WS_METHODS.researchConnectCloudProvider]: (input) => compute.connectCloudProvider(input),
    [WS_METHODS.researchDisconnectCloudProvider]: ({ provider }) =>
      compute.disconnectCloudProvider(provider),
    [WS_METHODS.researchStartColabSignIn]: () => compute.startColabSignIn(),
    [WS_METHODS.researchListSshHosts]: () => compute.listSshHosts(),
    [WS_METHODS.researchSearchLiterature]: (input) => agent.searchLiterature(input),
    [WS_METHODS.researchPreviewPaper]: ({ paperId }) => workflow.previewPaper(paperId),
    [WS_METHODS.researchGetBackendSetup]: () => compute.getBackendSetup(),
    [WS_METHODS.researchSaveBackend]: ({ config, replaceId }) => compute.save(config, replaceId),
    [WS_METHODS.researchRemoveBackend]: ({ backendId }) => compute.remove(backendId),
    [WS_METHODS.researchTestBackend]: ({ config }) => compute.test(config),
    [WS_METHODS.researchReloadBackends]: () => compute.reload(),
    [WS_METHODS.researchGetSnapshot]: (i) => snapshot(i.researchProjectId),
    [WS_METHODS.researchSubscribeSnapshot]: (i) =>
      i.imported
        ? Stream.fromEffect(researchStore.importedEvidence(i.researchProjectId))
        : researchStore
            .snapshotChanges(i.researchProjectId)
            .pipe(Stream.mapEffect(() => snapshot(i.researchProjectId))),
    [WS_METHODS.researchSubscribeProjects]: () =>
      researchStore.projectChanges.pipe(Stream.mapEffect(() => projects)),
    [WS_METHODS.researchSyncOverleaf]: (i) => reports.syncOverleaf(i),
    [WS_METHODS.researchGetReportHtml]: (i) =>
      i.includeMetadata
        ? reports.getReport(i.researchProjectId)
        : reports.html(i.researchProjectId),
    [WS_METHODS.researchCompareRuns]: (i) => workflow.compareRuns(i),
    [WS_METHODS.researchRevisePlan]: (i) => workflow.revisePlan(i),
    [WS_METHODS.researchSetLoopPaused]: (i) => workflow.setLoopPaused(i.branchId, i.paused),
    [WS_METHODS.researchActivateProject]: (i) =>
      workflow.activateProject(i.researchProjectId, i.goal, {
        uncappedCompute: i.uncappedCompute,
      }),
    [WS_METHODS.researchSubscribeActivity]: (i) => researchStore.subscribeActivity(i),
    [WS_METHODS.researchSetKillRule]: (i) =>
      researchStore.setKillRule(i.researchProjectId, i.branchId, i.rule),
    [WS_METHODS.researchSetCodeRelease]: (i) =>
      researchStore.setCodeRelease(i.researchProjectId, i.choice),
    [WS_METHODS.researchSetSpendSettings]: ({ projectId, ...settings }) =>
      compute.setSpendSettings(projectId, settings),
    [WS_METHODS.researchGenerateWorkflow]: (i) => workflow.generateWorkflow(i),
    [WS_METHODS.researchUpdateWorkflow]: (i) =>
      workflow.updateWorkflow(i.researchProjectId, i.source),
    [WS_METHODS.researchStartProject]: (i) =>
      workflow
        .startProject(i)
        .pipe(
          Effect.mapError((e) =>
            isResearchOperationError(e)
              ? e
              : new ResearchOperationError({ operation: "start project" }),
          ),
        ),
    [WS_METHODS.researchAnswerGate]: (i) =>
      workflow
        .answer(i.gateId, { optionIds: i.optionIds, note: i.note })
        .pipe(
          Effect.mapError(
            (cause) => new ResearchOperationError({ operation: "answer gate", cause }),
          ),
        ),
    [WS_METHODS.researchSkipGate]: (i) =>
      workflow
        .answer(i.gateId, "skip")
        .pipe(
          Effect.mapError((cause) => new ResearchOperationError({ operation: "skip gate", cause })),
        ),
    [WS_METHODS.researchApproveFinding]: (i) => workflow.finding(i.findingId, "approved", i.note),
    [WS_METHODS.researchSendBackFinding]: (i) => workflow.finding(i.findingId, "sent-back", i.note),
    [WS_METHODS.researchRejectFinding]: (i) => workflow.finding(i.findingId, "rejected", i.note),
    [WS_METHODS.researchPruneBranch]: (i) =>
      workflow
        .branch(i.branchId, "prune", i.reason)
        .pipe(
          Effect.mapError(
            (cause) => new ResearchOperationError({ operation: "prune branch", cause }),
          ),
        ),
    [WS_METHODS.researchForkBranch]: (i) =>
      workflow
        .branch(i.branchId, "fork", i.title)
        .pipe(
          Effect.mapError(
            (cause) => new ResearchOperationError({ operation: "fork branch", cause }),
          ),
        ),
    [WS_METHODS.researchPostMessage]: (i) =>
      workflow
        .postMessage(i.researchProjectId, i.body, i.branchId)
        .pipe(
          Effect.mapError(
            (cause) => new ResearchOperationError({ operation: "send message", cause }),
          ),
        ),
    [WS_METHODS.researchResolvePendingEdit]: (i) =>
      workflow
        .resolvePendingEdit(i.researchProjectId, i.branchId, i.action)
        .pipe(
          Effect.mapError(
            (cause) => new ResearchOperationError({ operation: "resolve workspace edit", cause }),
          ),
        ),
  });
});
