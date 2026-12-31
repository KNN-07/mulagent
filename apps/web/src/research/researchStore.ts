import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BackendDescription,
  CloudProvider,
  CloudConnection,
  BackendSetup,
  ResearchActivity,
  ResearchActivityQuery,
  ResearchProject,
  ResearchProjectId,
  ResearchSnapshot,
  ResearchReport,
} from "@t3tools/contracts/research";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Cause from "effect/Cause";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { toastManager } from "../components/ui/toast";
import { useEnvironment } from "../state/environments";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import type { ResearchClient, ResearchWorkspaceSnapshot } from "./client";
import {
  normalizeResearchSnapshot,
  researchActivityAtomFamily,
  researchProjectsAtomFamily,
  researchSnapshotAtomFamily,
  RpcResearchClient,
} from "./rpcClient";

export type ResearchResourceStatus =
  | "loading"
  | "ready"
  | "denied"
  | "missing"
  | "unsupported"
  | "disconnected"
  | "error";

export interface ResearchResource<Value> {
  readonly status: ResearchResourceStatus;
  readonly data: Value | null;
  readonly error: string | null;
  readonly stale: boolean;
}

const LOADING_BACKENDS: ResearchResource<ReadonlyArray<BackendDescription>> = {
  status: "loading",
  data: null,
  error: null,
  stale: false,
};

const LOADING_BACKEND_SETUP: ResearchResource<BackendSetup> = {
  status: "loading",
  data: null,
  error: null,
  stale: false,
};

const DISABLED_BACKEND_SETUP: ResearchResource<BackendSetup> = {
  status: "denied",
  data: null,
  error: null,
  stale: false,
};

// useSyncExternalStore needs a stable snapshot; translate the message at render time.
const UNAVAILABLE_BACKENDS: ResearchResource<ReadonlyArray<BackendDescription>> = {
  status: "disconnected",
  data: null,
  error: msg("Research environment unavailable."),
  stale: false,
};

const UNAVAILABLE_BACKEND_SETUP: ResearchResource<BackendSetup> = {
  status: "disconnected",
  data: null,
  error: msg("Research environment unavailable."),
  stale: false,
};

type ResearchReportResource = ResearchResource<string> &
  Pick<ResearchReport, "snapshotRevision" | "generatedAt">;

const MISSING_REPORT: ResearchReportResource = {
  status: "missing",
  data: null,
  error: null,
  stale: false,
};

const LOADING_REPORT: ResearchReportResource = {
  status: "loading",
  data: null,
  error: null,
  stale: false,
};

const EMPTY_PROJECTS_RESULT_ATOM = Atom.make<
  AsyncResult.AsyncResult<ReadonlyArray<ResearchProject>, unknown>
>(AsyncResult.initial(true)).pipe(Atom.withLabel("research:empty-projects-result"));

const EMPTY_SNAPSHOT_RESULT_ATOM = Atom.make<AsyncResult.AsyncResult<ResearchSnapshot, unknown>>(
  AsyncResult.initial(true),
).pipe(Atom.withLabel("research:empty-snapshot-result"));

const EMPTY_ACTIVITY_RESULT_ATOM = Atom.make<AsyncResult.AsyncResult<ResearchActivity, unknown>>(
  AsyncResult.initial(true),
).pipe(Atom.withLabel("research:empty-activity-result"));

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === "string" && maybeMessage.length > 0) return maybeMessage;
  }
  return String(error);
}

export function classifyResearchError(error: unknown): ResearchResourceStatus {
  const message = errorMessage(error).toLowerCase();
  const tag =
    typeof error === "object" && error !== null && "_tag" in error
      ? String((error as { _tag?: unknown })._tag ?? "").toLowerCase()
      : "";
  if (
    tag.includes("authorization") ||
    message.includes("forbidden") ||
    message.includes("unauthorized") ||
    message.includes("denied") ||
    message.includes("permission")
  ) {
    return "denied";
  }
  if (
    message.includes("not implemented") ||
    message.includes("unknown method") ||
    message.includes("unsupported") ||
    message.includes("method not found")
  ) {
    return "unsupported";
  }
  if (
    message.includes("unknown research project") ||
    message.includes("not found") ||
    message.includes("missing")
  ) {
    return "missing";
  }
  if (
    message.includes("disconnected") ||
    message.includes("unavailable") ||
    message.includes("offline") ||
    message.includes("connection")
  ) {
    return "disconnected";
  }
  return "error";
}

export function reportMutationError(error: unknown) {
  toastManager.add({ type: "error", title: errorMessage(error) });
}

export function normalizeActivityQuery(query: ResearchActivityQuery): ResearchActivityQuery {
  const unique = [...new Set(query.threadIds)].sort((a, b) => a.localeCompare(b)).slice(0, 100);
  return {
    threadIds: unique,
    ...(query.view !== undefined ? { view: query.view } : {}),
    ...(query.includeWorked ? { includeWorked: true } : {}),
  };
}

function scopedReportKey(environmentId: EnvironmentId, projectId: ResearchProjectId): string {
  return `${environmentId}:${projectId}`;
}

class ScopedResearchCache {
  private readonly researchClient: ResearchClient;
  private readonly backendsByEnv = new Map<
    EnvironmentId,
    ResearchResource<ReadonlyArray<BackendDescription>>
  >();
  private readonly backendsListeners = new Map<EnvironmentId, Set<() => void>>();
  private readonly backendsRequests = new Map<EnvironmentId, symbol>();

  private readonly backendSetupByEnv = new Map<EnvironmentId, ResearchResource<BackendSetup>>();
  private readonly backendSetupListeners = new Map<EnvironmentId, Set<() => void>>();
  private readonly backendSetupRequests = new Map<EnvironmentId, symbol>();

  private readonly reportsByKey = new Map<string, ResearchReportResource>();
  private readonly reportListeners = new Map<string, Set<() => void>>();
  private readonly reportRequests = new Map<string, symbol>();

  constructor(initialClient: ResearchClient) {
    this.researchClient = initialClient;
  }

  getClient(): ResearchClient {
    return this.researchClient;
  }

  private emitBackends(environmentId: EnvironmentId) {
    const listeners = this.backendsListeners.get(environmentId);
    if (!listeners) return;
    for (const listener of listeners) listener();
  }

  private emitBackendSetup(environmentId: EnvironmentId) {
    const listeners = this.backendSetupListeners.get(environmentId);
    if (!listeners) return;
    for (const listener of listeners) listener();
  }

  private emitReport(key: string) {
    const listeners = this.reportListeners.get(key);
    if (!listeners) return;
    for (const listener of listeners) listener();
  }

  refreshBackends(environmentId: EnvironmentId): void {
    const request = Symbol();
    this.backendsRequests.set(environmentId, request);
    const previous = this.backendsByEnv.get(environmentId);
    if (!previous) {
      this.backendsByEnv.set(environmentId, LOADING_BACKENDS);
    }
    void this.researchClient.listBackends(environmentId).then(
      (backends) => {
        if (this.backendsRequests.get(environmentId) !== request) return;
        this.backendsByEnv.set(environmentId, {
          status: "ready",
          data: backends,
          error: null,
          stale: false,
        });
        this.emitBackends(environmentId);
      },
      (error) => {
        if (this.backendsRequests.get(environmentId) !== request) return;
        const prior = this.backendsByEnv.get(environmentId);
        this.backendsByEnv.set(environmentId, {
          status: classifyResearchError(error),
          data: prior?.data ?? null,
          error: errorMessage(error),
          stale: prior?.data !== null && prior?.data !== undefined,
        });
        this.emitBackends(environmentId);
      },
    );
  }

  subscribeBackends(environmentId: EnvironmentId, listener: () => void): () => void {
    let listeners = this.backendsListeners.get(environmentId);
    if (!listeners) {
      listeners = new Set();
      this.backendsListeners.set(environmentId, listeners);
    }
    const firstConsumer = listeners.size === 0;
    listeners.add(listener);
    if (firstConsumer) {
      this.refreshBackends(environmentId);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.backendsListeners.delete(environmentId);
        this.backendsRequests.delete(environmentId);
      }
    };
  }

  getBackendsState(
    environmentId: EnvironmentId,
  ): ResearchResource<ReadonlyArray<BackendDescription>> {
    return this.backendsByEnv.get(environmentId) ?? LOADING_BACKENDS;
  }

  refreshBackendSetup(environmentId: EnvironmentId): void {
    const request = Symbol();
    this.backendSetupRequests.set(environmentId, request);
    const previous = this.backendSetupByEnv.get(environmentId);
    if (!previous) {
      this.backendSetupByEnv.set(environmentId, LOADING_BACKEND_SETUP);
    }
    void this.researchClient.getBackendSetup(environmentId).then(
      (setup) => {
        if (this.backendSetupRequests.get(environmentId) !== request) return;
        this.backendSetupByEnv.set(environmentId, {
          status: "ready",
          data: setup,
          error: null,
          stale: false,
        });
        this.emitBackendSetup(environmentId);
      },
      (error) => {
        if (this.backendSetupRequests.get(environmentId) !== request) return;
        const prior = this.backendSetupByEnv.get(environmentId);
        this.backendSetupByEnv.set(environmentId, {
          status: classifyResearchError(error),
          data: prior?.data ?? null,
          error: errorMessage(error),
          stale: prior?.data !== null && prior?.data !== undefined,
        });
        this.emitBackendSetup(environmentId);
      },
    );
  }

  subscribeBackendSetup(environmentId: EnvironmentId, listener: () => void): () => void {
    let listeners = this.backendSetupListeners.get(environmentId);
    if (!listeners) {
      listeners = new Set();
      this.backendSetupListeners.set(environmentId, listeners);
    }
    const firstConsumer = listeners.size === 0;
    listeners.add(listener);
    if (firstConsumer) {
      this.refreshBackendSetup(environmentId);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.backendSetupListeners.delete(environmentId);
        this.backendSetupRequests.delete(environmentId);
      }
    };
  }

  getBackendSetupState(environmentId: EnvironmentId): ResearchResource<BackendSetup> {
    return this.backendSetupByEnv.get(environmentId) ?? LOADING_BACKEND_SETUP;
  }

  refreshReportHtml(environmentId: EnvironmentId, projectId: ResearchProjectId): void {
    const key = scopedReportKey(environmentId, projectId);
    const request = Symbol();
    this.reportRequests.set(key, request);
    const prior = this.reportsByKey.get(key);
    if (!prior) {
      this.reportsByKey.set(key, LOADING_REPORT);
    }
    void this.researchClient.getReport(projectId, environmentId).then(
      ({ html, snapshotRevision, generatedAt }) => {
        if (this.reportRequests.get(key) !== request) return;
        this.reportsByKey.set(key, {
          status: "ready",
          data: html,
          snapshotRevision,
          generatedAt,
          error: null,
          stale: false,
        });
        this.emitReport(key);
      },
      (error) => {
        if (this.reportRequests.get(key) !== request) return;
        const existing = this.reportsByKey.get(key);
        this.reportsByKey.set(key, {
          ...existing,
          status: classifyResearchError(error),
          data: existing?.data ?? null,
          error: errorMessage(error),
          stale: existing?.data !== null && existing?.data !== undefined,
        });
        this.emitReport(key);
      },
    );
  }

  subscribeReportHtml(
    environmentId: EnvironmentId,
    projectId: ResearchProjectId,
    listener: () => void,
  ): () => void {
    const key = scopedReportKey(environmentId, projectId);
    let listeners = this.reportListeners.get(key);
    if (!listeners) {
      listeners = new Set();
      this.reportListeners.set(key, listeners);
    }
    listeners.add(listener);
    if (!this.reportsByKey.has(key)) {
      this.reportsByKey.set(key, LOADING_REPORT);
      this.refreshReportHtml(environmentId, projectId);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.reportListeners.delete(key);
        this.reportsByKey.delete(key);
        this.reportRequests.delete(key);
      }
    };
  }

  getReportState(
    environmentId: EnvironmentId,
    projectId: ResearchProjectId,
  ): ResearchReportResource {
    return this.reportsByKey.get(scopedReportKey(environmentId, projectId)) ?? LOADING_REPORT;
  }
}

const researchCache = new ScopedResearchCache(new RpcResearchClient());

export function getResearchClient(): ResearchClient {
  return researchCache.getClient();
}

/** @public */
export function getResearchCloudAccounts(environmentId: EnvironmentId) {
  const client = getResearchClient();
  return {
    getCloudAccount: (provider: CloudProvider) => client.getCloudAccount(provider, environmentId),
    connectCloudProvider: (input: CloudConnection) =>
      client.connectCloudProvider(input, environmentId),
    disconnectCloudProvider: (provider: CloudProvider) =>
      client.disconnectCloudProvider(provider, environmentId),
    startColabSignIn: () => client.startColabSignIn(environmentId),
  };
}

export function refreshResearchBackends(environmentId: EnvironmentId): void {
  researchCache.refreshBackends(environmentId);
}

export function refreshResearchBackendSetup(environmentId: EnvironmentId): void {
  researchCache.refreshBackendSetup(environmentId);
}

export function refreshResearchReport(
  environmentId: EnvironmentId,
  projectId: ResearchProjectId,
): void {
  researchCache.refreshReportHtml(environmentId, projectId);
}

function useSubscriptionResource<Raw, Value>(input: {
  readonly key: string;
  readonly environmentId: EnvironmentId | null;
  readonly disconnected: boolean;
  readonly result: AsyncResult.AsyncResult<Raw, unknown>;
  readonly mapValue: (raw: Raw) => Value;
}): ResearchResource<Value> {
  const m = useMessages();
  const { key, environmentId, disconnected, result, mapValue } = input;
  const [seen, setSeen] = useState<{
    readonly key: string;
    readonly raw: Raw;
    readonly value: Value;
  } | null>(null);

  let currentValue = seen?.key === key ? seen.value : null;
  if (result._tag === "Success") {
    if (seen !== null && seen.key === key && seen.raw === result.value) {
      currentValue = seen.value;
    } else {
      const mapped = mapValue(result.value);
      setSeen({ key, raw: result.value, value: mapped });
      currentValue = mapped;
    }
  }

  if (!environmentId) {
    return {
      status: "disconnected",
      data: currentValue,
      error: m(msg("Research environment unavailable.")),
      stale: currentValue !== null,
    };
  }

  if (result._tag === "Success") {
    if (disconnected) {
      return {
        status: "disconnected",
        data: currentValue,
        error: null,
        stale: true,
      };
    }
    return {
      status: "ready",
      data: currentValue,
      error: null,
      stale: false,
    };
  }

  if (result._tag === "Failure") {
    const error = Cause.squash(result.cause);
    const status = disconnected ? "disconnected" : classifyResearchError(error);
    return {
      status,
      data: currentValue,
      error: errorMessage(error),
      stale: currentValue !== null,
    };
  }

  if (disconnected) {
    return {
      status: "disconnected",
      data: currentValue,
      error: null,
      stale: currentValue !== null,
    };
  }

  return {
    status: currentValue !== null ? "ready" : "loading",
    data: currentValue,
    error: null,
    stale: currentValue !== null,
  };
}

export function useResolvedResearchEnvironmentId(
  explicitEnvironmentId?: EnvironmentId | null,
): EnvironmentId | null {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  return explicitEnvironmentId ?? primaryEnvironmentId;
}

export function useResearchProjects(explicitEnvironmentId?: EnvironmentId | null): ResearchResource<
  ReadonlyArray<ResearchProject>
> & {
  readonly byT3ProjectId: ReadonlyMap<ProjectId, ResearchProject>;
  readonly byResearchId: ReadonlyMap<ResearchProjectId, ResearchProject>;
} {
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvironmentId);
  const env = useEnvironment(environmentId);
  const disconnected = env !== null && env.connection.phase !== "connected";
  const result = useAtomValue(
    environmentId
      ? researchProjectsAtomFamily({ environmentId, input: {} })
      : EMPTY_PROJECTS_RESULT_ATOM,
  );

  const resource = useSubscriptionResource({
    key: environmentId ?? "",
    environmentId,
    disconnected,
    result,
    mapValue: (list) => list,
  });

  const byT3ProjectId = new Map<ProjectId, ResearchProject>();
  const byResearchId = new Map<ResearchProjectId, ResearchProject>();
  for (const project of resource.data ?? []) {
    byT3ProjectId.set(project.projectId, project);
    byResearchId.set(project.id, project);
  }

  return {
    ...resource,
    byT3ProjectId,
    byResearchId,
  };
}

export function useResearchSnapshot(
  environmentId: EnvironmentId | null,
  researchProjectId: ResearchProjectId | null,
  imported = false,
): ResearchResource<ResearchWorkspaceSnapshot> {
  const env = useEnvironment(environmentId);
  const disconnected = env !== null && env.connection.phase !== "connected";
  const result = useAtomValue(
    environmentId && researchProjectId
      ? researchSnapshotAtomFamily({
          environmentId,
          input: { researchProjectId, ...(imported ? { imported } : {}) },
        })
      : EMPTY_SNAPSHOT_RESULT_ATOM,
  );

  const resource = useSubscriptionResource({
    key: `${environmentId ?? ""}:${researchProjectId ?? ""}:${imported}`,
    environmentId,
    disconnected,
    result,
    mapValue: normalizeResearchSnapshot,
  });

  if (!researchProjectId) {
    return { status: "missing", data: null, error: null, stale: false };
  }

  return resource;
}

export function useResearchActivity(
  environmentId: EnvironmentId | null,
  query: ResearchActivityQuery,
): ResearchResource<ResearchActivity> {
  const env = useEnvironment(environmentId);
  const disconnected = env !== null && env.connection.phase !== "connected";
  const normalized = normalizeActivityQuery(query);
  const result = useAtomValue(
    environmentId
      ? researchActivityAtomFamily({ environmentId, input: normalized })
      : EMPTY_ACTIVITY_RESULT_ATOM,
  );

  return useSubscriptionResource({
    key: `${environmentId ?? ""}:${normalized.view ?? "sidebar"}`,
    environmentId,
    disconnected,
    result,
    mapValue: (activity) => activity,
  });
}

export function useResearchBackends(
  explicitEnvironmentId?: EnvironmentId | null,
): ResearchResource<ReadonlyArray<BackendDescription>> {
  const m = useMessages();
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvironmentId);
  const env = useEnvironment(environmentId);
  const connectionPhase = env?.connection.phase ?? null;
  const prevConnectionRef = useRef(connectionPhase);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh backend capacity when the environment reconnects
  useEffect(() => {
    if (
      environmentId &&
      connectionPhase === "connected" &&
      prevConnectionRef.current !== "connected"
    ) {
      researchCache.refreshBackends(environmentId);
    }
    prevConnectionRef.current = connectionPhase;
  }, [connectionPhase, environmentId]);

  const resource = useSyncExternalStore(
    (listener) =>
      environmentId ? researchCache.subscribeBackends(environmentId, listener) : () => undefined,
    () => (environmentId ? researchCache.getBackendsState(environmentId) : UNAVAILABLE_BACKENDS),
  );

  if (!environmentId) {
    return { ...resource, error: m(UNAVAILABLE_BACKENDS.error!) };
  }

  if (env !== null && env.connection.phase !== "connected") {
    return {
      ...resource,
      status: "disconnected",
      stale: resource.data !== null,
    };
  }
  return resource;
}

export function useResearchBackendSetup(
  explicitEnvironmentId?: EnvironmentId | null,
  options?: { readonly enabled?: boolean },
): ResearchResource<BackendSetup> {
  const m = useMessages();
  const enabled = options?.enabled ?? true;
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvironmentId);
  const env = useEnvironment(environmentId);
  const connectionPhase = env?.connection.phase ?? null;
  const prevConnectionRef = useRef(connectionPhase);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh backend setup when the environment reconnects
  useEffect(() => {
    if (
      enabled &&
      environmentId &&
      connectionPhase === "connected" &&
      prevConnectionRef.current !== "connected"
    ) {
      researchCache.refreshBackendSetup(environmentId);
    }
    prevConnectionRef.current = connectionPhase;
  }, [connectionPhase, enabled, environmentId]);

  const resource = useSyncExternalStore(
    (listener) =>
      enabled && environmentId
        ? researchCache.subscribeBackendSetup(environmentId, listener)
        : () => undefined,
    () =>
      !enabled
        ? DISABLED_BACKEND_SETUP
        : environmentId
          ? researchCache.getBackendSetupState(environmentId)
          : UNAVAILABLE_BACKEND_SETUP,
  );

  if (!enabled) {
    return resource;
  }

  if (!environmentId) {
    return { ...resource, error: m(UNAVAILABLE_BACKEND_SETUP.error!) };
  }

  if (env !== null && env.connection.phase !== "connected") {
    return {
      ...resource,
      status: "disconnected",
      stale: resource.data !== null,
    };
  }
  return resource;
}

export function useResearchReportHtml(
  environmentId: EnvironmentId | null,
  projectId: ResearchProjectId | null,
): ResearchReportResource {
  return useSyncExternalStore(
    (listener) =>
      environmentId && projectId
        ? researchCache.subscribeReportHtml(environmentId, projectId, listener)
        : () => undefined,
    () =>
      environmentId && projectId
        ? researchCache.getReportState(environmentId, projectId)
        : MISSING_REPORT,
  );
}

export function collectVisibleThreadIdsForEnvironment(
  threads: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ThreadId }>,
  environmentId: EnvironmentId | null,
): ReadonlyArray<ThreadId> {
  if (!environmentId) return [];
  const ids = new Set<ThreadId>();
  for (const thread of threads) {
    if (thread.environmentId === environmentId) {
      ids.add(thread.id);
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b)).slice(0, 100);
}
