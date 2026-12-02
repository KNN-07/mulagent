import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ResearchSnapshot } from "@t3tools/contracts";
import { createResearchRpcClient } from "@t3tools/client-runtime/state/research-rpc";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import type { BranchLiveTelemetry, ResearchClient, ResearchWorkspaceSnapshot } from "./client";

export function normalizeResearchSnapshot(s: ResearchSnapshot): ResearchWorkspaceSnapshot {
  const branchLiveTelemetry: Record<string, BranchLiveTelemetry> = {};
  for (const job of s.jobs) {
    if (
      job.state !== "running" ||
      job.step === undefined ||
      job.totalSteps === undefined ||
      job.etaMinutes === undefined
    ) {
      continue;
    }
    const run = s.runs.find((r) => r.id === job.runId);
    const spec = s.branches.find((b) => b.id === run?.branchId)?.spec;
    if (!run || !spec || run.seed === undefined) continue;
    branchLiveTelemetry[run.branchId] = {
      step: job.step,
      totalSteps: job.totalSteps,
      etaMinutes: job.etaMinutes,
      seedIndex: job.seedIndex ?? spec.seeds.indexOf(run.seed) + 1,
      totalSeeds: job.totalSeeds ?? spec.seeds.length,
      gpus: job.gpus ?? spec.resources.gpus,
      runIndex: run.number,
      elapsedLabel: "",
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
    const branch = s.branches.find((b) => b.id === run.branchId);
    if (branch?.spec) {
      threadEvents.push({
        id: run.id,
        kind: "command-run",
        command: branch.spec.command,
        createdAt: run.createdAt,
        runId: run.id,
        durationLabel: "",
      });
    }
  }
  threadEvents.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    ...s,
    workedDurationLabel: "",
    threadEvents,
    horizonSummary: [],
    branchLiveTelemetry,
    branchWorkspaces: {},
    venueChecklist: [],
    workflowYaml: s.workflowYaml ?? "",
  };
}

const {
  researchActivityAtomFamily,
  researchProjectsAtomFamily,
  researchSnapshotAtomFamily,
  setLoopPaused,
  activate,
  listProjects,
  listBackends,
  snapshot,
  streamSnapshot,
  projects,
  report,
  start,
  answer,
  skip,
  approve,
  sendBack,
  reject,
  prune,
  fork,
  message,
  edit,
} = createResearchRpcClient(connectionAtomRuntime, appAtomRegistry, primaryEnvironmentIdAtom);

export { researchActivityAtomFamily, researchProjectsAtomFamily, researchSnapshotAtomFamily };

export function useCanOperateResearch(targetEnvironmentId?: EnvironmentId | null) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return useAtomValue(start.permissionAtom(targetEnvironmentId ?? primaryEnvironmentId));
}

export class RpcResearchClient implements ResearchClient {
  setLoopPaused: ResearchClient["setLoopPaused"] = (environmentId, branchId, paused) =>
    setLoopPaused({ branchId, paused }, environmentId);
  activateProject: ResearchClient["activateProject"] = (environmentId, researchProjectId, goal) =>
    activate({ researchProjectId, goal }, environmentId);
  listProjects: ResearchClient["listProjects"] = (environmentId) => listProjects({}, environmentId);
  listBackends: ResearchClient["listBackends"] = (environmentId) => listBackends({}, environmentId);
  getSnapshot: ResearchClient["getSnapshot"] = async (researchProjectId, environmentId) =>
    normalizeResearchSnapshot(await snapshot({ researchProjectId }, environmentId));
  subscribe: ResearchClient["subscribe"] = (researchProjectId, fn, environmentId) =>
    streamSnapshot({ researchProjectId }, (s) => fn(normalizeResearchSnapshot(s)), environmentId);
  subscribeProjects: ResearchClient["subscribeProjects"] = (fn, environmentId) =>
    projects({}, fn, environmentId);
  getReportHtml: ResearchClient["getReportHtml"] = (researchProjectId, environmentId) =>
    report({ researchProjectId }, environmentId);
  startProject: ResearchClient["startProject"] = async (
    goal,
    name,
    approvalMode,
    budget,
    title,
    environmentId,
  ) => {
    const workflow = name.replace(/\.yaml$/, "");
    if (
      workflow !== "hillclimb" &&
      workflow !== "research" &&
      workflow !== "survey" &&
      workflow !== "prove" &&
      workflow !== "reproduce"
    ) {
      throw Error("Unknown research workflow");
    }
    return start({ goal, workflow, approvalMode, budget, title }, environmentId);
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
