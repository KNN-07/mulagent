import { useAtomValue } from "@effect/atom-react";
import { WS_METHODS, type EnvironmentId, type ResearchSnapshot } from "@t3tools/contracts";
import type {
  EnvironmentUnaryRpcTag,
  EnvironmentRpcInput,
  EnvironmentSubscriptionRpcTag,
  EnvironmentRpcStreamValue,
} from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import type { BranchLiveTelemetry, ResearchClient, ResearchWorkspaceSnapshot } from "./client";

function command<Tag extends EnvironmentUnaryRpcTag>(tag: Tag) {
  const cmd = createEnvironmentRpcCommand(connectionAtomRuntime, { label: tag, tag });
  const run = async (
    input: EnvironmentRpcInput<Tag>,
    environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom),
  ) => {
    if (!environmentId) throw Error("Research environment unavailable.");
    const result = await runAtomCommand(appAtomRegistry, cmd, { environmentId, input });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value;
  };
  return Object.assign(run, { permissionAtom: cmd.permissionAtom });
}

function subscription<Tag extends EnvironmentSubscriptionRpcTag>(
  tag: Tag,
  family = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: tag,
    tag,
    idleTtlMs: 0,
  }),
) {
  return (
    input: EnvironmentRpcInput<Tag>,
    onValue: (v: EnvironmentRpcStreamValue<Tag>) => void,
    explicitEnvironmentId?: EnvironmentId,
  ) => {
    if (explicitEnvironmentId) {
      return appAtomRegistry.subscribe(
        family({ environmentId: explicitEnvironmentId, input }),
        (state) => {
          if (state._tag === "Success") onValue(state.value);
        },
        { immediate: true },
      );
    }
    let detach: (() => void) | undefined;
    const stop = appAtomRegistry.subscribe(
      primaryEnvironmentIdAtom,
      (environmentId: EnvironmentId | null) => {
        detach?.();
        if (!environmentId) return;
        detach = appAtomRegistry.subscribe(
          family({ environmentId, input }),
          (state) => {
            if (state._tag === "Success") onValue(state.value);
          },
          { immediate: true },
        );
      },
      { immediate: true },
    );
    return () => {
      stop();
      detach?.();
    };
  };
}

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

export const researchActivityAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: WS_METHODS.researchSubscribeActivity,
    tag: WS_METHODS.researchSubscribeActivity,
    idleTtlMs: 0,
  },
);

export const researchProjectsAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: WS_METHODS.researchSubscribeProjects,
    tag: WS_METHODS.researchSubscribeProjects,
    idleTtlMs: 0,
  },
);

export const researchSnapshotAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: WS_METHODS.researchSubscribeSnapshot,
    tag: WS_METHODS.researchSubscribeSnapshot,
    idleTtlMs: 0,
  },
);

const methods = WS_METHODS;
const setLoopPaused = command(methods.researchSetLoopPaused);
const activate = command(methods.researchActivateProject);
const listProjects = command(methods.researchListProjects);
const listBackends = command(methods.researchListBackends);
const getBackendSetup = command(methods.researchGetBackendSetup);
const saveBackend = command(methods.researchSaveBackend);
const removeBackend = command(methods.researchRemoveBackend);
const testBackend = command(methods.researchTestBackend);
const reloadBackends = command(methods.researchReloadBackends);
const snapshot = command(methods.researchGetSnapshot);
const streamSnapshot = subscription(methods.researchSubscribeSnapshot, researchSnapshotAtomFamily);
const projects = subscription(methods.researchSubscribeProjects, researchProjectsAtomFamily);
const report = command(methods.researchGetReportHtml);
const start = command(methods.researchStartProject);
const answer = command(methods.researchAnswerGate);
const skip = command(methods.researchSkipGate);
const approve = command(methods.researchApproveFinding);
const sendBack = command(methods.researchSendBackFinding);
const reject = command(methods.researchRejectFinding);
const prune = command(methods.researchPruneBranch);
const fork = command(methods.researchForkBranch);
const message = command(methods.researchPostMessage);
const edit = command(methods.researchResolvePendingEdit);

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
  setLoopPaused: ResearchClient["setLoopPaused"] = (environmentId, branchId, paused) =>
    setLoopPaused({ branchId, paused }, environmentId);
  activateProject: ResearchClient["activateProject"] = (environmentId, researchProjectId, goal) =>
    activate({ researchProjectId, goal }, environmentId);
  listProjects: ResearchClient["listProjects"] = (environmentId) => listProjects({}, environmentId);
  listBackends: ResearchClient["listBackends"] = (environmentId) => listBackends({}, environmentId);
  getBackendSetup: ResearchClient["getBackendSetup"] = (environmentId) =>
    getBackendSetup({}, environmentId);
  saveBackend: ResearchClient["saveBackend"] = (config, replaceId, environmentId) =>
    saveBackend(replaceId !== undefined ? { config, replaceId } : { config }, environmentId);
  removeBackend: ResearchClient["removeBackend"] = (backendId, environmentId) =>
    removeBackend({ backendId }, environmentId);
  testBackend: ResearchClient["testBackend"] = (config, environmentId) =>
    testBackend({ config }, environmentId);
  reloadBackends: ResearchClient["reloadBackends"] = (environmentId) =>
    reloadBackends({}, environmentId);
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
