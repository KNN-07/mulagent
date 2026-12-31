import { useAtomValue } from "@effect/atom-react";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_HILLCLIMB_TRIAL_LIMIT,
  type CloudAccount,
  type ResearchSnapshot,
} from "@t3tools/contracts/research";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { createResearchRpcClient } from "@t3tools/client-runtime/state/research-rpc";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import type { BranchLiveTelemetry, ResearchClient, ResearchWorkspaceSnapshot } from "./client";
import { colabNetworkDetail, localizeCloudAccount } from "./backendSetup.logic";
import { getMessages } from "gt-react";
import { formatRunDuration } from "./researchPresentation";
import { comparisonTables, workedDuration } from "./snapshot.logic";

const localizeAccount = async (account: CloudAccount) =>
  localizeCloudAccount(account, await getMessages());

export function normalizeResearchSnapshot(s: ResearchSnapshot): ResearchWorkspaceSnapshot {
  const now = Date.now();
  const branches = new Map(s.branches.map((branch) => [branch.id, branch]));
  const runs = new Map(s.runs.map((run) => [run.id, run]));
  const nodes = new Map(s.nodes.map((node) => [node.id, node]));
  const rungByNode = new Map(
    s.runs.flatMap((run) => (run.nodeId && run.scope ? [[run.nodeId, run.scope] as const] : [])),
  );
  const branchLiveTelemetry: Record<string, BranchLiveTelemetry> = {};
  const branchWorkspaces: Record<string, ResearchWorkspaceSnapshot["branchWorkspaces"][string]> =
    {};
  for (const session of s.sessions ?? []) {
    const node = nodes.get(session.nodeId);
    const branch = node?.branchId ? branches.get(node.branchId) : undefined;
    if (!node || !branch) continue;
    const workspace = branchWorkspaces[branch.id] ?? {
      docPath: "",
      docUpdatedLabel: "",
      agentPrompt: branch.spec?.hypothesis ?? branch.title,
      thoughtDurationLabel: "",
      integritySummary: "",
      sessions: [],
      files: [],
      pendingEdit: null,
      agentNotes: [],
    };
    const rung = rungByNode.get(node.id);
    const start = Date.parse(session.startedAt ?? node.startedAt ?? "");
    const end = node.endedAt ? Date.parse(node.endedAt) : node.status === "running" ? now : start;
    branchWorkspaces[branch.id] = {
      ...workspace,
      sessions: [
        ...workspace.sessions,
        {
          id: session.threadId,
          threadId: session.threadId,
          ...(session.workspace ? { workspace: session.workspace } : {}),
          title: node.title,
          status:
            node.status === "running"
              ? "running"
              : node.status.startsWith("waiting")
                ? "waiting"
                : "done",
          detail:
            rung === "toy" || rung === "small" || rung === "target"
              ? rung
              : node.kind === "repro" || node.kind === "preflight"
                ? "toy"
                : branch.rung,
          ageLabel: Number.isFinite(end - start) ? formatDuration(end - start) : "",
        },
      ],
      agentNotes: node.summary ? [...workspace.agentNotes, node.summary] : workspace.agentNotes,
    };
  }
  for (const job of s.jobs) {
    if (
      job.state !== "running" ||
      job.step === undefined ||
      job.totalSteps === undefined ||
      job.etaMinutes === undefined
    ) {
      continue;
    }
    const run = job.runId ? runs.get(job.runId) : undefined;
    const branch = run && branches.get(run.branchId);
    const spec = branch?.spec;
    if (!run || !spec || run.seed === undefined) continue;
    const totalBudgetRuns =
      spec.trialLimit ?? (branch.kind === "hillclimb" ? DEFAULT_HILLCLIMB_TRIAL_LIMIT : undefined);
    branchLiveTelemetry[run.branchId] = {
      step: job.step,
      totalSteps: job.totalSteps,
      etaMinutes: job.etaMinutes,
      seedIndex: job.seedIndex ?? spec.seeds.indexOf(run.seed) + 1,
      totalSeeds: job.totalSeeds ?? spec.seeds.length,
      gpus: job.gpus ?? spec.resources.gpus,
      runIndex: run.number,
      ...(totalBudgetRuns !== undefined ? { totalBudgetRuns } : {}),
      elapsedLabel: job.startedAt ? formatRunDuration(now - Date.parse(job.startedAt)) : "",
    };
  }
  const threadEvents: ResearchWorkspaceSnapshot["threadEvents"][number][] = (s.messages ?? []).map(
    (m) => ({ id: m.id, kind: "user-message", text: m.body, createdAt: m.createdAt }),
  );
  for (const node of s.nodes) {
    const createdAt = node.endedAt ?? node.startedAt;
    if (node.summary && createdAt) {
      threadEvents.push({ id: node.id, kind: "agent-message", text: node.summary, createdAt });
    }
  }
  for (const run of s.runs) {
    const branch = branches.get(run.branchId);
    if (branch?.spec) {
      threadEvents.push({
        id: run.id,
        kind: "command-run",
        command: branch.spec.command,
        createdAt: run.createdAt,
        runId: run.id,
        durationLabel: run.endedAt
          ? formatRunDuration(Date.parse(run.endedAt) - Date.parse(run.createdAt))
          : "",
      });
    }
  }
  threadEvents.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    ...s,
    workedDurationLabel: formatDuration(workedDuration(s, now)),
    threadEvents,
    comparisons: comparisonTables(s),
    branchLiveTelemetry,
    branchWorkspaces,
    workflowYaml: s.workflowYaml ?? "",
  };
}

const {
  researchActivityAtomFamily,
  researchProjectsAtomFamily,
  researchSnapshotAtomFamily,
  exportBundle,
  importBundle,
  setLoopPaused,
  activate,
  listProjects,
  listBackends,
  getCloudAccount,
  connectCloudProvider,
  disconnectCloudProvider,
  startColabSignIn,
  listSshHosts,
  searchLiterature,
  previewPaper,
  getBackendSetup,
  saveBackend,
  removeBackend,
  testBackend,
  reloadBackends,
  compareRuns,
  revisePlan,
  fetchArtifact,
  getRunDetail,
  getJobLogs,
  cancelJob,
  retryCollection,
  snapshot,
  streamSnapshot,
  projects,
  report,
  start,
  syncOverleaf,
  generateWorkflow,
  updateWorkflow,
  answer,
  skip,
  approve,
  sendBack,
  reject,
  prune,
  fork,
  message,
  edit,
  killRule,
  codeRelease,
  setSpendSettings,
} = createResearchRpcClient(connectionAtomRuntime, appAtomRegistry, primaryEnvironmentIdAtom);

export { syncOverleaf };
export { researchActivityAtomFamily, researchProjectsAtomFamily, researchSnapshotAtomFamily };
export { exportBundle, importBundle };

export function useCanOperateResearch(targetEnvironmentId?: EnvironmentId | null) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return useAtomValue(start.permissionAtom(targetEnvironmentId ?? primaryEnvironmentId));
}

export function useCanReadBackendSetup(targetEnvironmentId?: EnvironmentId | null) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return useAtomValue(getBackendSetup.permissionAtom(targetEnvironmentId ?? primaryEnvironmentId));
}

export function useCanManageBackends(targetEnvironmentId?: EnvironmentId | null) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return useAtomValue(saveBackend.permissionAtom(targetEnvironmentId ?? primaryEnvironmentId));
}

export class RpcResearchClient implements ResearchClient {
  compareRuns: ResearchClient["compareRuns"] = compareRuns;
  revisePlan: ResearchClient["revisePlan"] = revisePlan;
  fetchArtifact: ResearchClient["fetchArtifact"] = async (
    input,
    environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom) ?? undefined,
  ) => {
    if (!environmentId) throw Error("Research environment unavailable.");
    const result = await runAtomCommand(appAtomRegistry, fetchArtifact, { environmentId, input });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value;
  };
  getRunDetail: ResearchClient["getRunDetail"] = (researchProjectId, runId, environmentId) =>
    getRunDetail({ researchProjectId, runId }, environmentId);
  getJobLogs: ResearchClient["getJobLogs"] = (researchProjectId, runId, environmentId) =>
    getJobLogs({ researchProjectId, runId }, environmentId);
  cancelJob: ResearchClient["cancelJob"] = (researchProjectId, runId, environmentId) =>
    cancelJob({ researchProjectId, runId }, environmentId);
  retryCollection: ResearchClient["retryCollection"] = (researchProjectId, runId, environmentId) =>
    retryCollection({ researchProjectId, runId }, environmentId);

  setKillRule: ResearchClient["setKillRule"] = (researchProjectId, branchId, rule, environmentId) =>
    killRule({ researchProjectId, branchId, rule }, environmentId);
  setCodeRelease: ResearchClient["setCodeRelease"] = (researchProjectId, choice, environmentId) =>
    codeRelease({ researchProjectId, choice }, environmentId);
  setSpendSettings: ResearchClient["setSpendSettings"] = (projectId, settings, environmentId) =>
    setSpendSettings({ ...settings, projectId }, environmentId);
  setLoopPaused: ResearchClient["setLoopPaused"] = (environmentId, branchId, paused) =>
    setLoopPaused({ branchId, paused }, environmentId);
  activateProject: ResearchClient["activateProject"] = (
    environmentId,
    researchProjectId,
    goal,
    uncappedCompute,
  ) => activate({ researchProjectId, goal, uncappedCompute }, environmentId);
  listProjects: ResearchClient["listProjects"] = (environmentId) => listProjects({}, environmentId);
  listBackends: ResearchClient["listBackends"] = (environmentId) => listBackends({}, environmentId);
  getCloudAccount: ResearchClient["getCloudAccount"] = (provider, environmentId) =>
    getCloudAccount({ provider }, environmentId).then(localizeAccount);
  connectCloudProvider: ResearchClient["connectCloudProvider"] = (input, environmentId) =>
    connectCloudProvider(input, environmentId).then(localizeAccount);
  disconnectCloudProvider: ResearchClient["disconnectCloudProvider"] = (provider, environmentId) =>
    disconnectCloudProvider({ provider }, environmentId);
  startColabSignIn: ResearchClient["startColabSignIn"] = (environmentId) =>
    startColabSignIn({}, environmentId);
  listSshHosts: ResearchClient["listSshHosts"] = (environmentId) => listSshHosts({}, environmentId);
  searchLiterature: ResearchClient["searchLiterature"] = searchLiterature;
  previewPaper: ResearchClient["previewPaper"] = previewPaper;
  getBackendSetup: ResearchClient["getBackendSetup"] = (environmentId) =>
    getBackendSetup({}, environmentId);
  saveBackend: ResearchClient["saveBackend"] = (config, replaceId, environmentId) =>
    saveBackend(replaceId !== undefined ? { config, replaceId } : { config }, environmentId);
  removeBackend: ResearchClient["removeBackend"] = (backendId, environmentId) =>
    removeBackend({ backendId }, environmentId);
  testBackend: ResearchClient["testBackend"] = (config, environmentId) =>
    testBackend({ config }, environmentId).then(async (result) => {
      const resolve = await getMessages();
      return {
        ...result,
        checks: result.checks.map((check) =>
          check.detail === "Dedicated disposable VM with open network access"
            ? { ...check, detail: resolve(colabNetworkDetail) }
            : check,
        ),
      };
    });
  reloadBackends: ResearchClient["reloadBackends"] = (environmentId) =>
    reloadBackends({}, environmentId);
  getSnapshot: ResearchClient["getSnapshot"] = async (researchProjectId, environmentId) =>
    normalizeResearchSnapshot(await snapshot({ researchProjectId }, environmentId));
  subscribe: ResearchClient["subscribe"] = (researchProjectId, fn, environmentId) =>
    streamSnapshot({ researchProjectId }, (s) => fn(normalizeResearchSnapshot(s)), environmentId);
  subscribeProjects: ResearchClient["subscribeProjects"] = (fn, environmentId) =>
    projects({}, fn, environmentId);
  getReport: ResearchClient["getReport"] = async (researchProjectId, environmentId) => {
    const result = await report({ researchProjectId, includeMetadata: true }, environmentId);
    return typeof result === "string" ? { html: result } : result;
  };
  getReportHtml: ResearchClient["getReportHtml"] = async (researchProjectId, environmentId) =>
    (await this.getReport(researchProjectId, environmentId)).html;
  generateWorkflow: ResearchClient["generateWorkflow"] = generateWorkflow;
  updateWorkflow: ResearchClient["updateWorkflow"] = (researchProjectId, source, environmentId) =>
    updateWorkflow({ researchProjectId, source }, environmentId);
  startProject: ResearchClient["startProject"] = async (
    goal,
    name,
    approvalMode,
    budget,
    title,
    environmentId,
    uncappedCompute,
    workflowSource,
    options,
  ) => {
    const workflow = name.replace(/\.yaml$/, "");
    if (
      workflow !== "hillclimb" &&
      workflow !== "research" &&
      workflow !== "survey" &&
      workflow !== "prove" &&
      workflow !== "custom" &&
      workflow !== "reproduce"
    ) {
      throw Error("Unknown research workflow");
    }
    return start(
      { goal, workflow, approvalMode, budget, title, uncappedCompute, workflowSource, ...options },
      environmentId,
    );
  };
  answerGate: ResearchClient["answerGate"] = (gateId, optionIds, note, environmentId) =>
    answer({ gateId, optionIds, note }, environmentId);
  skipGate: ResearchClient["skipGate"] = (gateId, environmentId) => skip({ gateId }, environmentId);
  approveFinding: ResearchClient["approveFinding"] = (findingId, note, environmentId) =>
    approve({ findingId, note }, environmentId);
  sendBack: ResearchClient["sendBack"] = (findingId, note, environmentId) =>
    sendBack({ findingId, note }, environmentId);
  reject: ResearchClient["reject"] = (findingId, note, environmentId) =>
    reject({ findingId, note }, environmentId);
  pruneBranch: ResearchClient["pruneBranch"] = (branchId, reason, environmentId) =>
    prune({ branchId, reason }, environmentId);
  forkBranch: ResearchClient["forkBranch"] = (branchId, title, environmentId) =>
    fork({ branchId, title }, environmentId);
  postMessage: ResearchClient["postMessage"] = (researchProjectId, body, branchId, environmentId) =>
    message({ researchProjectId, body, branchId }, environmentId);
  resolvePendingEdit: ResearchClient["resolvePendingEdit"] = (
    researchProjectId,
    branchId,
    action,
    environmentId,
  ) => edit({ researchProjectId, branchId, action }, environmentId);
}
