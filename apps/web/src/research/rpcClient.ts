import { useAtomValue } from "@effect/atom-react";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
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
import { comparisonTables, workedDuration } from "./snapshot.logic";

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
    const spec = run ? branches.get(run.branchId)?.spec : undefined;
    if (!run || !spec || run.seed === undefined) continue;
    branchLiveTelemetry[run.branchId] = {
      step: job.step,
      totalSteps: job.totalSteps,
      etaMinutes: job.etaMinutes,
      seedIndex: job.seedIndex ?? spec.seeds.indexOf(run.seed) + 1,
      totalSeeds: job.totalSeeds ?? spec.seeds.length,
      gpus: job.gpus ?? spec.resources.gpus,
      runIndex: run.number,
      elapsedLabel: job.startedAt ? formatDuration(now - Date.parse(job.startedAt)) : "",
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
          ? formatDuration(Date.parse(run.endedAt) - Date.parse(run.createdAt))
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
const killRule = command(methods.researchSetKillRule);
const codeRelease = command(methods.researchSetCodeRelease);

export function useCanOperateResearch(targetEnvironmentId?: EnvironmentId | null) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return useAtomValue(start.permissionAtom(targetEnvironmentId ?? primaryEnvironmentId));
}

export class RpcResearchClient implements ResearchClient {
  setKillRule: ResearchClient["setKillRule"] = (researchProjectId, branchId, rule, environmentId) =>
    killRule({ researchProjectId, branchId, rule }, environmentId);
  setCodeRelease: ResearchClient["setCodeRelease"] = (researchProjectId, choice, environmentId) =>
    codeRelease({ researchProjectId, choice }, environmentId);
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
