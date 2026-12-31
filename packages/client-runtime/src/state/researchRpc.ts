import type { ResearchRunInput } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type {
  EnvironmentUnaryRpcTag,
  EnvironmentRpcInput,
  EnvironmentSubscriptionRpcTag,
  EnvironmentRpcStreamValue,
} from "../rpc/client.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";

export function createResearchRpcClient<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
  registry: AtomRegistry.AtomRegistry,
  primaryEnvironmentId?: Atom.Atom<EnvironmentId | null>,
) {
  function command<Tag extends EnvironmentUnaryRpcTag>(tag: Tag) {
    const cmd = createEnvironmentRpcCommand(runtime, { label: tag, tag });
    const run = async (
      input: EnvironmentRpcInput<Tag>,
      environmentId = primaryEnvironmentId ? registry.get(primaryEnvironmentId) : null,
    ) => {
      if (!environmentId) throw Error("Research environment unavailable.");
      const result = await runAtomCommand(registry, cmd, { environmentId, input });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return result.value;
    };
    return Object.assign(run, { command: cmd, permissionAtom: cmd.permissionAtom });
  }

  function subscription<Tag extends EnvironmentSubscriptionRpcTag>(
    tag: Tag,
    family = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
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
        return registry.subscribe(
          family({ environmentId: explicitEnvironmentId, input }),
          (state) => {
            if (state._tag === "Success") onValue(state.value);
          },
          { immediate: true },
        );
      }
      if (!primaryEnvironmentId) throw Error("Research environment unavailable.");
      let detach: (() => void) | undefined;
      const stop = registry.subscribe(
        primaryEnvironmentId,
        (environmentId: EnvironmentId | null) => {
          detach?.();
          if (!environmentId) return;
          detach = registry.subscribe(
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

  const researchActivityAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: WS_METHODS.researchSubscribeActivity,
    tag: WS_METHODS.researchSubscribeActivity,
    idleTtlMs: 0,
  });

  const researchProjectsAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: WS_METHODS.researchSubscribeProjects,
    tag: WS_METHODS.researchSubscribeProjects,
    idleTtlMs: 0,
  });

  const researchSnapshotAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: WS_METHODS.researchSubscribeSnapshot,
    tag: WS_METHODS.researchSubscribeSnapshot,
    idleTtlMs: 0,
  });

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
  const streamSnapshot = subscription(
    methods.researchSubscribeSnapshot,
    researchSnapshotAtomFamily,
  );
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

  return {
    researchActivityAtomFamily,
    researchProjectsAtomFamily,
    researchSnapshotAtomFamily,
    setLoopPaused,
    exportBundle: command(methods.researchExportBundle),
    importBundle: command(methods.researchImportBundle),
    activate,
    listProjects,
    listBackends,
    getCloudAccount: command(methods.researchGetCloudAccount),
    connectCloudProvider: command(methods.researchConnectCloudProvider),
    disconnectCloudProvider: command(methods.researchDisconnectCloudProvider),
    startColabSignIn: command(methods.researchStartColabSignIn),
    listSshHosts: command(methods.researchListSshHosts),
    searchLiterature: command(methods.researchSearchLiterature),
    previewPaper: command(methods.researchPreviewPaper),
    getBackendSetup,
    saveBackend,
    removeBackend,
    testBackend,
    reloadBackends,
    fetchArtifact: createEnvironmentCommand(runtime, {
      label: "research.fetchArtifact",
      execute: ({
        preview,
        ...params
      }: typeof ResearchRunInput.Type & { artifactId: string; preview?: boolean }) => {
        const endpoint = { params, query: preview ? { preview: "1" } : {} };
        return executeConnectedEnvironmentHttpRequest({
          group: "research",
          method: "GET",
          url: (urls) => urls.artifact(endpoint),
          timeoutMs: 60_000,
          requestInit: { redirect: "error" },
          request: ({ client, headers }) =>
            client.artifact({ ...endpoint, headers, responseMode: "response-only" }).pipe(
              Effect.flatMap((response) =>
                response.arrayBuffer.pipe(
                  Effect.map((bytes) => ({
                    status: response.status,
                    bytes: new Uint8Array(bytes),
                    truncated: response.headers["x-preview-truncated"] === "true",
                    contentType: response.headers["content-type"],
                  })),
                ),
              ),
            ),
          isUnauthorizedResponse: (response) => response.status === 401,
        });
      },
    }),
    compareRuns: command(methods.researchCompareRuns),
    revisePlan: command(methods.researchRevisePlan),
    getRunDetail: command(methods.researchGetRunDetail),
    getJobLogs: command(methods.researchGetJobLogs),
    cancelJob: command(methods.researchCancelJob),
    retryCollection: command(methods.researchRetryCollection),
    snapshot,
    streamSnapshot,
    projects,
    report,
    syncOverleaf: command(methods.researchSyncOverleaf),
    generateWorkflow: command(methods.researchGenerateWorkflow),
    updateWorkflow: command(methods.researchUpdateWorkflow),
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
    killRule,
    codeRelease,
    setSpendSettings: command(methods.researchSetSpendSettings),
  };
}
