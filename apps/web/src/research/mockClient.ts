import { compareResearchRuns } from "@t3tools/client-runtime/state/research-compare";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  parseResearchArxivId,
  researchExecution,
  type CloudProvider,
  type CloudAccount,
  type CloudConnection,
  type ApprovalMode,
  type BackendConfig,
  type BackendDescription,
  type BackendId,
  type BackendSetup,
  type BackendTestResult,
  type BranchId,
  type Finding,
  type FindingId,
  type Gate,
  type GateId,
  type ResearchActivity,
  type ResearchActivityQuery,
  type ResearchBranch,
  type ResearchProject,
  type ResearchRunDetail,
  type ResearchRunId,
  ResearchProjectId,
} from "@t3tools/contracts/research";

import { mSource, msg } from "gt-react";

import {
  colabNetworkDetail,
  modalBalanceReason,
  validateBackendConfigRules,
} from "./backendSetup.logic";
import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchClient, ResearchProjectBudget, ResearchWorkspaceSnapshot } from "./client";
import {
  createForkedBranchRecord,
  createInitialSeedSnapshots,
  createPrunedNodeRecord,
  createSeedBackendConfigs,
  createStartedProjectSnapshot,
  MOCK_NOW_ISO,
  mockArtifact,
} from "./fixtures/mockSeedData";

type SnapshotListener = (snapshot: ResearchWorkspaceSnapshot) => void;
type ProjectsListener = (projects: ReadonlyArray<ResearchProject>) => void;

export class MockResearchClient implements ResearchClient {
  private readonly snapshots = new Map<ResearchProjectId, ResearchWorkspaceSnapshot>();
  private backendConfigs: BackendConfig[];
  private configError: string | undefined;
  private readonly snapshotListeners = new Map<ResearchProjectId, Set<SnapshotListener>>();
  private readonly projectListeners = new Set<ProjectsListener>();
  private eventSeq = 100;

  constructor(
    initialSnapshots?: ReadonlyArray<ResearchWorkspaceSnapshot>,
    options?: {
      readonly backendConfigs?: ReadonlyArray<BackendConfig>;
      readonly configError?: string | undefined;
    },
  ) {
    this.backendConfigs = [...(options?.backendConfigs ?? createSeedBackendConfigs())];
    this.configError = options?.configError;
    const seeds = initialSnapshots ?? createInitialSeedSnapshots();
    for (const snapshot of seeds) {
      this.snapshots.set(snapshot.project.id, { ...snapshot, revision: snapshot.revision ?? 0 });
    }
  }

  private get backends(): ReadonlyArray<BackendDescription> {
    return this.backendConfigs.map((config) => config.description);
  }

  private buildBackendSetup(): BackendSetup {
    return {
      configs: [...this.backendConfigs],
      ...(this.configError ? { configError: this.configError } : {}),
    };
  }

  private nextEventId(prefix: string): string {
    this.eventSeq += 1;
    return `${prefix}-${this.eventSeq}`;
  }

  private emitSnapshot(next: ResearchWorkspaceSnapshot): void {
    const snapshot = {
      ...next,
      revision: (this.snapshots.get(next.project.id)?.revision ?? 0) + 1,
    };
    this.snapshots.set(snapshot.project.id, snapshot);
    const listeners = this.snapshotListeners.get(snapshot.project.id);
    if (listeners) {
      for (const listener of listeners) {
        listener(snapshot);
      }
    }
    this.emitProjects();
  }

  private emitProjects(): void {
    const projects = [...this.snapshots.values()].map((snapshot) => snapshot.project);
    for (const listener of this.projectListeners) {
      listener(projects);
    }
  }

  private findSnapshotByGate(gateId: GateId): ResearchWorkspaceSnapshot | undefined {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.gates.some((gate) => gate.id === gateId)) return snapshot;
    }
    return undefined;
  }

  private findSnapshotByFinding(findingId: FindingId): ResearchWorkspaceSnapshot | undefined {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.findings.some((finding) => finding.id === findingId)) return snapshot;
    }
    return undefined;
  }

  private findSnapshotByBranch(branchId: BranchId): ResearchWorkspaceSnapshot | undefined {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.branches.some((branch) => branch.id === branchId)) return snapshot;
    }
    return undefined;
  }

  async listProjects(_environmentId?: EnvironmentId): Promise<ReadonlyArray<ResearchProject>> {
    return [...this.snapshots.values()].map((snapshot) => snapshot.project);
  }

  async listBackends(_environmentId?: EnvironmentId): Promise<ReadonlyArray<BackendDescription>> {
    return this.backends;
  }

  private readonly accounts = new Set<string>();
  async getCloudAccount(
    provider: CloudProvider,
    environmentId?: EnvironmentId,
  ): Promise<CloudAccount> {
    const connected = this.accounts.has(JSON.stringify([environmentId, provider]));
    return {
      connected,
      checkedAt: MOCK_NOW_ISO,
      gpuTypes: connected
        ? ["T4", "L4"].map((id, i) => ({
            id,
            displayName: id,
            memoryGb: i ? 24 : 16,
            ...(provider === "colab" ? {} : { usdPerGpuHour: i ? 0.74 : 0.54 }),
          }))
        : [],
      ...(connected && provider === "modal"
        ? { balanceUnavailableReason: mSource(modalBalanceReason) }
        : {}),
      ...(connected && provider !== "modal"
        ? { balance: { amount: 25, unit: provider === "colab" ? "compute_units" : "usd" } as const }
        : {}),
    };
  }
  async connectCloudProvider(input: CloudConnection, environmentId?: EnvironmentId) {
    this.accounts.add(JSON.stringify([environmentId, input.provider]));
    return this.getCloudAccount(input.provider, environmentId);
  }
  async disconnectCloudProvider(provider: CloudProvider, environmentId?: EnvironmentId) {
    this.accounts.delete(JSON.stringify([environmentId, provider]));
  }
  async startColabSignIn() {
    return { flowId: "mock", verificationUrl: "https://example.invalid/mock-colab" };
  }
  listSshHosts: ResearchClient["listSshHosts"] = async () => ({
    sshHosts: [],
    localProbe: {
      gpusDetected: 0,
      dockerAvailable: false,
      podmanAvailable: false,
      defaultWorkRoot: "/var/tmp/mulagent-jobs",
    },
  });
  searchLiterature: ResearchClient["searchLiterature"] = async ({ query, limit }) => {
    const papers = [...this.snapshots.values()].flatMap((snapshot) => snapshot.literature ?? []);
    const matches = papers.filter((paper) =>
      paper.title.toLowerCase().includes(query.trim().toLowerCase()),
    );
    return {
      papers: [...new Map(matches.map((paper) => [paper.id, paper])).values()].slice(
        0,
        limit ?? 20,
      ),
      warnings: [],
    };
  };
  previewPaper: ResearchClient["previewPaper"] = async ({ paperId }) => {
    const arxivId = parseResearchArxivId(paperId);
    const paper = [...this.snapshots.values()]
      .flatMap((snapshot) => snapshot.literature ?? [])
      .find((paper) => paper.arxivId === arxivId);
    if (!arxivId || !paper) throw Error("Paper not found");
    return {
      ...paper,
      arxivId,
      url: `https://arxiv.org/abs/${arxivId}`,
      pdfUrl: `https://arxiv.org/pdf/${arxivId}`,
    };
  };

  async getBackendSetup(_environmentId?: EnvironmentId): Promise<BackendSetup> {
    return this.buildBackendSetup();
  }

  async saveBackend(
    config: BackendConfig,
    replaceId?: BackendId,
    _environmentId?: EnvironmentId,
  ): Promise<BackendSetup> {
    const validationError = validateBackendConfigRules(config);
    if (validationError) {
      throw new Error(validationError);
    }
    const targetId = config.description.id;
    const duplicate = this.backendConfigs.some(
      (existing) => existing.description.id === targetId && existing.description.id !== replaceId,
    );
    if (duplicate) {
      throw new Error(`Duplicate backend id: ${targetId}`);
    }
    if (replaceId !== undefined) {
      const idx = this.backendConfigs.findIndex(
        (existing) => existing.description.id === replaceId,
      );
      if (idx === -1) {
        throw new Error(`Unknown backend: ${replaceId}`);
      }
      this.backendConfigs = this.backendConfigs.map((existing, i) =>
        i === idx ? config : existing,
      );
    } else {
      this.backendConfigs = [...this.backendConfigs, config];
    }
    this.configError = undefined;
    return this.buildBackendSetup();
  }

  async removeBackend(backendId: BackendId, _environmentId?: EnvironmentId): Promise<BackendSetup> {
    const exists = this.backendConfigs.some((existing) => existing.description.id === backendId);
    if (!exists) {
      throw new Error(`Unknown backend: ${backendId}`);
    }
    for (const snapshot of this.snapshots.values()) {
      const activeJob = snapshot.jobs.find(
        (job) => job.backendId === backendId && (job.state === "running" || job.state === "queued"),
      );
      if (activeJob) {
        throw new Error(`Backend "${backendId}" has active jobs.`);
      }
    }
    this.backendConfigs = this.backendConfigs.filter(
      (existing) => existing.description.id !== backendId,
    );
    return this.buildBackendSetup();
  }

  async testBackend(
    config: BackendConfig,
    _environmentId?: EnvironmentId,
  ): Promise<BackendTestResult> {
    const validationError =
      validateBackendConfigRules(config) ??
      (researchExecution(config, { gpus: 0, hours: 1 })
        ? undefined
        : "Backend has no configured research sandbox");
    if (validationError) {
      const skipped = mSource(msg("Skipped due to invalid configuration"));
      return {
        healthy: false,
        checks: [
          { name: "config", ok: false, detail: validationError },
          { name: "connection", ok: false, detail: skipped },
          { name: "workRoot", ok: false, detail: skipped },
          { name: "capacity", ok: false, detail: skipped },
        ],
      };
    }
    const probedDescription: BackendDescription = {
      ...config.description,
      gpusFree: config.description.gpusFree ?? config.description.gpusTotal,
      queueDepth: config.description.queueDepth ?? 0,
      healthy: true,
    };
    return {
      healthy: true,
      checks: [
        {
          name: "config",
          ok: true,
          ...(config.cloudProvider === "colab" ? { detail: mSource(colabNetworkDetail) } : {}),
        },
        { name: "connection", ok: true },
        { name: "workRoot", ok: true, detail: config.workRoot },
        { name: "capacity", ok: true },
      ],
      description: probedDescription,
    };
  }

  async reloadBackends(_environmentId?: EnvironmentId): Promise<BackendSetup> {
    this.configError = undefined;
    return this.buildBackendSetup();
  }

  async getSnapshot(
    researchProjectId: ResearchProjectId,
    _environmentId?: EnvironmentId,
  ): Promise<ResearchWorkspaceSnapshot> {
    const snapshot = this.snapshots.get(researchProjectId);
    if (!snapshot) {
      throw new Error(`Unknown research project: ${researchProjectId}`);
    }
    return snapshot;
  }

  compareRuns: ResearchClient["compareRuns"] = async ({
    researchProjectId,
    baseRunId,
    targetRunId,
  }) => {
    const base = await this.getRunDetail(researchProjectId, baseRunId);
    const target = await this.getRunDetail(researchProjectId, targetRunId);
    return {
      ...compareResearchRuns(base, target),
      diffTruncated: false,
      diffUnavailableReason: "git-unavailable",
    };
  };

  fetchArtifact: ResearchClient["fetchArtifact"] = async ({
    researchProjectId,
    runId,
    artifactId,
  }) => {
    const detail = await this.getRunDetail(researchProjectId, runId);
    const artifact = detail.artifacts.find((entry) => entry.id === artifactId);
    if (!artifact)
      return { status: 404, bytes: new Uint8Array(), truncated: false, contentType: undefined };
    const csv = [
      "metric,split,value",
      ...detail.metrics.map(({ name, split, value }) =>
        [JSON.stringify(name), split, value].join(","),
      ),
    ].join("\n");
    return {
      status: 200,
      bytes: new TextEncoder().encode(csv),
      truncated: false,
      contentType: artifact.contentType,
    };
  };

  async getRunDetail(
    researchProjectId: ResearchProjectId,
    runId: ResearchRunId,
  ): Promise<ResearchRunDetail> {
    const snapshot = await this.getSnapshot(researchProjectId);
    const run = snapshot.runs.find((r) => r.id === runId);
    if (!run) throw Error("Unknown research run");
    const job = snapshot.jobs.find((j) => j.id === run.jobId && j.runId === runId);
    const spec = snapshot.branches.find((b) => b.id === run.branchId)?.spec;
    const metrics = new Map<string, ResearchRunDetail["metrics"][number]>();
    for (const metric of snapshot.metrics) {
      if (metric.runId !== runId) continue;
      const key = JSON.stringify([metric.name, metric.split]);
      if ((metrics.get(key)?.step ?? -1) <= (metric.step ?? -1)) metrics.set(key, metric);
    }
    return {
      run,
      job,
      spec,
      params: run.seed === undefined ? {} : { seed: run.seed },
      metrics: [...metrics.values()],
      logAvailable: job?.logAvailable ?? false,
      artifacts: job?.artifacts?.includes(mockArtifact.path) ? [mockArtifact] : [],
    };
  }

  async getJobLogs(project: ResearchProjectId, runId: ResearchRunId) {
    const { run, logAvailable } = await this.getRunDetail(project, runId);
    return {
      text: logAvailable ? `#${run.number} · ${run.status}\n${run.change}` : "",
      live: run.status === "running",
      truncated: false,
    };
  }

  async cancelJob(project: ResearchProjectId, runId: ResearchRunId) {
    const snapshot = await this.getSnapshot(project);
    const run = snapshot.runs.find((r) => r.id === runId);
    if (!run || (run.status !== "queued" && run.status !== "running"))
      throw Error("No active research run");
    const telemetry = { ...snapshot.branchLiveTelemetry };
    delete telemetry[run.branchId];
    this.emitSnapshot({
      ...snapshot,
      branchLiveTelemetry: telemetry,
      runs: snapshot.runs.map((r) =>
        r.id === runId ? { ...r, status: "cancelled", endedAt: MOCK_NOW_ISO, verdict: "crash" } : r,
      ),
      jobs: snapshot.jobs.map((j) =>
        j.runId === runId
          ? { ...j, state: "cancelled", endedAt: MOCK_NOW_ISO, collectionStatus: "collected" }
          : j,
      ),
    });
  }

  async retryCollection(project: ResearchProjectId, runId: ResearchRunId) {
    const snapshot = await this.getSnapshot(project);
    const run = snapshot.runs.find((r) => r.id === runId);
    const job = snapshot.jobs.find((j) => j.id === run?.jobId && j.runId === runId);
    if (
      !run?.endedAt ||
      !job ||
      (job.collectionStatus !== "partial" &&
        job.collectionStatus !== "failed" &&
        job.collectionStatus !== "pending")
    )
      throw Error("No incomplete research collection");
    this.emitSnapshot({
      ...snapshot,
      jobs: snapshot.jobs.map((j) =>
        j === job
          ? { ...j, collectionStatus: "collected", collectionError: undefined, logAvailable: true }
          : j,
      ),
    });
  }

  async getActivity(
    query: ResearchActivityQuery,
    _environmentId?: EnvironmentId,
  ): Promise<ResearchActivity> {
    const requestedThreads = new Set(query.threadIds);
    const allSnapshots = [...this.snapshots.values()];

    const threads: ResearchActivity["threads"][number][] = [];
    const agents: NonNullable<ResearchActivity["agents"]>[number][] = [];
    const loops: NonNullable<ResearchActivity["loops"]>[number][] = [];
    const jobs: NonNullable<ResearchActivity["jobs"]>[number][] = [];
    const recentRuns: NonNullable<ResearchActivity["recentRuns"]>[number][] = [];

    let runningAgents = 0;
    let runningLoops = 0;
    let runningJobs = 0;
    let queuedJobs = 0;
    let openGate: ResearchActivity["openGate"];

    const nowMs = Date.parse(MOCK_NOW_ISO);
    const bucketStartBaseMs = Math.floor(nowMs / 3_600_000) * 3_600_000 - 23 * 3_600_000;
    const hourlyCounts = Array.from({ length: 24 }, (_, idx) => ({
      hourStart: new Date(bucketStartBaseMs + idx * 3_600_000).toISOString(),
      count: 0,
    }));

    for (const snapshot of allSnapshots) {
      const gateByNode = new Map(
        snapshot.gates
          .filter((gate) => gate.status === "open" && gate.nodeId !== undefined)
          .map((gate) => [gate.nodeId!, gate] as const),
      );
      if (!openGate) {
        const firstOpen = snapshot.gates.find((gate) => gate.status === "open");
        if (firstOpen) {
          openGate = { researchProjectId: snapshot.project.id, gateId: firstOpen.id };
        }
      }

      for (const branch of snapshot.branches) {
        if (branch.kind === "hillclimb") {
          if (branch.status === "running" && !branch.paused) runningLoops += 1;
          loops.push({
            researchProjectId: snapshot.project.id,
            branchId: branch.id,
            title: branch.title.slice(0, 160),
            status: branch.status,
            ...(branch.paused !== undefined ? { paused: branch.paused } : {}),
          });
        }

        const branchThreadId = branch.threadId ?? snapshot.project.threadId;
        if (
          branchThreadId &&
          (requestedThreads.size === 0 || requestedThreads.has(branchThreadId))
        ) {
          const branchRuns = snapshot.runs
            .filter((run) => run.branchId === branch.id)
            .sort((a, b) => b.number - a.number);
          const latestRun = branchRuns[0];
          const metricVal =
            latestRun && branch.spec
              ? latestMetricValueByRun(snapshot.metrics, branch.spec.metric).get(latestRun.id)
              : undefined;
          const branchNode = snapshot.nodes.find((node) => node.branchId === branch.id);
          const gate = branchNode ? gateByNode.get(branchNode.id) : undefined;
          threads.push({
            researchProjectId: snapshot.project.id,
            threadId: branchThreadId,
            ...(branchNode ? { nodeId: branchNode.id } : {}),
            branchId: branch.id,
            status: branchNode?.status ?? (branch.status === "promoted" ? "done" : branch.status),
            ...(gate ? { gateId: gate.id, gateKind: gate.kind } : {}),
            ...(latestRun ? { runNumber: latestRun.number } : {}),
            ...(latestRun && branch.spec && metricVal !== undefined
              ? {
                  metric: {
                    runId: latestRun.id,
                    name: branch.spec.metric,
                    value: metricVal,
                  },
                }
              : {}),
          });
        }
      }

      for (const node of snapshot.nodes) {
        if (node.status === "running") runningAgents += 1;
        if (node.agent || node.status === "running") {
          const branch = node.branchId
            ? snapshot.branches.find((candidate) => candidate.id === node.branchId)
            : undefined;
          const threadId =
            branch?.threadId ??
            snapshot.project.threadId ??
            ThreadId.make(`thread-${snapshot.project.id}`);
          const gate = gateByNode.get(node.id);
          agents.push({
            researchProjectId: snapshot.project.id,
            threadId,
            nodeId: node.id,
            ...(node.branchId ? { branchId: node.branchId } : {}),
            status: node.status,
            ...(gate ? { gateId: gate.id, gateKind: gate.kind } : {}),
            role: (node.agent ?? node.kind).slice(0, 160),
            task: node.title.slice(0, 160),
            ...(node.startedAt ? { startedAt: node.startedAt } : {}),
          });
        }
      }

      for (const job of snapshot.jobs) {
        if (job.state === "running") runningJobs += 1;
        if (job.state === "queued") queuedJobs += 1;
        jobs.push({
          researchProjectId: snapshot.project.id,
          jobId: job.id,
          backendId: job.backendId,
          ...(job.runId ? { runId: job.runId } : {}),
          state: job.state,
          ...(job.gpus !== undefined ? { gpus: job.gpus } : {}),
          ...(job.startedAt ? { startedAt: job.startedAt } : {}),
        });
      }

      for (const run of snapshot.runs) {
        const createdMs = Date.parse(run.createdAt);
        if (!Number.isNaN(createdMs)) {
          const bucketIndex = Math.floor((createdMs - bucketStartBaseMs) / 3_600_000);
          if (bucketIndex >= 0 && bucketIndex < 24) {
            hourlyCounts[bucketIndex]!.count += 1;
          }
        }
        recentRuns.push({
          researchProjectId: snapshot.project.id,
          branchId: run.branchId,
          runId: run.id,
          number: run.number,
          change: run.change.slice(0, 160),
          verdict: run.verdict,
          status: run.status,
          createdAt: run.createdAt,
        });
      }
    }

    recentRuns.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return {
      runningAgents,
      runningLoops,
      runningJobs,
      queuedJobs,
      threads: threads.slice(0, 100),
      ...(query.view === "agents"
        ? {
            hourlyRuns: hourlyCounts,
            ...(openGate ? { openGate } : {}),
            agents: agents.slice(0, 50),
          }
        : {}),
      ...(query.view === "loops" ? { loops: loops.slice(0, 50) } : {}),
      ...(query.view === "compute" ? { jobs: jobs.slice(0, 50) } : {}),
      ...(query.view === "log" ? { recentRuns: recentRuns.slice(0, 50) } : {}),
    };
  }

  subscribe(
    researchProjectId: ResearchProjectId,
    onSnapshot: SnapshotListener,
    _environmentId?: EnvironmentId,
  ): () => void {
    let listeners = this.snapshotListeners.get(researchProjectId);
    if (!listeners) {
      listeners = new Set();
      this.snapshotListeners.set(researchProjectId, listeners);
    }
    listeners.add(onSnapshot);
    return () => {
      listeners.delete(onSnapshot);
      if (listeners.size === 0) {
        this.snapshotListeners.delete(researchProjectId);
      }
    };
  }

  subscribeProjects(onProjects: ProjectsListener, _environmentId?: EnvironmentId): () => void {
    this.projectListeners.add(onProjects);
    return () => {
      this.projectListeners.delete(onProjects);
    };
  }

  async answerGate(
    gateId: GateId,
    optionIds: ReadonlyArray<string>,
    note?: string,
    _environmentId?: EnvironmentId,
  ): Promise<Gate> {
    const snapshot = this.findSnapshotByGate(gateId);
    if (!snapshot) {
      throw new Error(`Unknown gate: ${gateId}`);
    }
    const nowIso = new Date().toISOString();
    let updatedGate: Gate | undefined;
    const gates = snapshot.gates.map((gate) => {
      if (gate.id !== gateId) return gate;
      updatedGate = {
        ...gate,
        status: "answered",
        answer: {
          optionIds: [...optionIds],
          ...(note?.trim() ? { note: note.trim() } : {}),
        },
        answeredAt: nowIso,
      };
      return updatedGate;
    });
    if (!updatedGate) {
      throw new Error(`Unknown gate: ${gateId}`);
    }
    const chosenLabels = updatedGate.options
      .filter((option) => optionIds.includes(option.id))
      .map((option) => option.label)
      .join(", ");
    const threadEvents = [
      ...snapshot.threadEvents,
      {
        id: this.nextEventId("gate"),
        kind: "user-message" as const,
        text: note?.trim() ? `${chosenLabels} (${note.trim()})` : chosenLabels,
        createdAt: nowIso,
      },
    ];
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      gates,
      threadEvents,
    });
    return updatedGate;
  }

  async skipGate(gateId: GateId, _environmentId?: EnvironmentId): Promise<Gate> {
    const snapshot = this.findSnapshotByGate(gateId);
    if (!snapshot) {
      throw new Error(`Unknown gate: ${gateId}`);
    }
    const nowIso = new Date().toISOString();
    let updatedGate: Gate | undefined;
    const gates = snapshot.gates.map((gate) => {
      if (gate.id !== gateId) return gate;
      updatedGate = {
        ...gate,
        status: "skipped",
        answeredAt: nowIso,
      };
      return updatedGate;
    });
    if (!updatedGate) {
      throw new Error(`Unknown gate: ${gateId}`);
    }
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      gates,
    });
    return updatedGate;
  }

  private updateFindingStatus(
    findingId: FindingId,
    status: Finding["status"],
    note?: string,
  ): Finding {
    const snapshot = this.findSnapshotByFinding(findingId);
    if (!snapshot) {
      throw new Error(`Unknown finding: ${findingId}`);
    }
    const nowIso = new Date().toISOString();
    let updatedFinding: Finding | undefined;
    const trimmedNote = note?.trim();
    const findings = snapshot.findings.map((finding) => {
      if (finding.id !== findingId) return finding;
      const caveats =
        status === "approved" && trimmedNote && !finding.caveats.includes(trimmedNote)
          ? [...finding.caveats, trimmedNote]
          : finding.caveats;
      updatedFinding = {
        ...finding,
        status,
        caveats,
      };
      return updatedFinding;
    });
    if (!updatedFinding) {
      throw new Error(`Unknown finding: ${findingId}`);
    }
    const gates = snapshot.gates.map((gate) => {
      if (gate.kind !== "claims" || gate.status !== "open") return gate;
      return {
        ...gate,
        status: "answered" as const,
        answer: {
          optionIds: [status],
          ...(trimmedNote ? { note: trimmedNote } : {}),
        },
        answeredAt: nowIso,
      };
    });
    const nodes = snapshot.nodes.map((node) => {
      if (node.kind !== "merge" || node.status !== "waiting-gate") return node;
      return {
        ...node,
        status: status === "approved" ? ("done" as const) : ("running" as const),
        verdict: status,
      };
    });
    const threadEvents = trimmedNote
      ? [
          ...snapshot.threadEvents,
          {
            id: this.nextEventId("finding"),
            kind: "user-message" as const,
            text: `${updatedFinding.label} (${status}): ${trimmedNote}`,
            createdAt: nowIso,
          },
        ]
      : snapshot.threadEvents;

    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      findings,
      gates,
      nodes,
      threadEvents,
    });
    return updatedFinding;
  }

  async approveFinding(
    findingId: FindingId,
    note?: string,
    _environmentId?: EnvironmentId,
  ): Promise<Finding> {
    return this.updateFindingStatus(findingId, "approved", note);
  }

  async sendBack(
    findingId: FindingId,
    note?: string,
    _environmentId?: EnvironmentId,
  ): Promise<Finding> {
    return this.updateFindingStatus(findingId, "sent-back", note);
  }

  async reject(
    findingId: FindingId,
    note?: string,
    _environmentId?: EnvironmentId,
  ): Promise<Finding> {
    return this.updateFindingStatus(findingId, "rejected", note);
  }

  async pruneBranch(
    branchId: BranchId,
    reason?: string,
    _environmentId?: EnvironmentId,
  ): Promise<ResearchBranch> {
    const snapshot = this.findSnapshotByBranch(branchId);
    if (!snapshot) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const nowIso = new Date().toISOString();
    let prunedBranch: ResearchBranch | undefined;
    const branches = snapshot.branches.map((branch) => {
      if (branch.id !== branchId) return branch;
      prunedBranch = { ...branch, status: "pruned" };
      return prunedBranch;
    });
    if (!prunedBranch) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const prunedNode = createPrunedNodeRecord(prunedBranch, reason);
    const threadEvents = [
      ...snapshot.threadEvents,
      {
        id: this.nextEventId("prune"),
        kind: "branch-pruned" as const,
        branchLabel: prunedBranch.label,
        detail: reason?.trim() || prunedBranch.title,
        createdAt: nowIso,
      },
    ];
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      branches,
      nodes: [...snapshot.nodes, prunedNode],
      threadEvents,
    });
    return prunedBranch;
  }

  revisePlan: ResearchClient["revisePlan"] = async ({
    researchProjectId,
    branchId,
    title,
    spec,
    budgetGpuHours,
  }) => {
    const snapshot = await this.getSnapshot(researchProjectId);
    const parent = snapshot.branches.find((b) => b.id === branchId);
    if (!parent?.spec) throw Error("Unknown experiment");
    const { branch, node } = createForkedBranchRecord(
      parent,
      snapshot.branches.length,
      title ?? parent.title,
    );
    const child: ResearchBranch = {
      ...branch,
      parentBranchId: branchId,
      rung: "toy",
      killRule: undefined,
      budgetGpuHours: budgetGpuHours ?? parent.budgetGpuHours,
      spec: {
        ...spec,
        frozenAt: new Date().toISOString(),
        specHash: this.nextEventId("mock-spec"),
      },
    };
    this.emitSnapshot({
      ...snapshot,
      branches: [...snapshot.branches, child],
      nodes: [...snapshot.nodes, node],
    });
    return child;
  };

  async forkBranch(
    branchId: BranchId,
    title?: string,
    _environmentId?: EnvironmentId,
  ): Promise<ResearchBranch> {
    const snapshot = this.findSnapshotByBranch(branchId);
    if (!snapshot) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const source = snapshot.branches.find((branch) => branch.id === branchId);
    if (!source) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const nowIso = new Date().toISOString();
    const { branch, node } = createForkedBranchRecord(source, snapshot.branches.length, title);
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      branches: [...snapshot.branches, { ...branch, spec: source.spec }],
      nodes: [...snapshot.nodes, node],
    });
    return branch;
  }

  setKillRule: ResearchClient["setKillRule"] = async (id, branchId, rule) => {
    const snapshot = this.snapshots.get(id);
    if (!snapshot?.branches.some((branch) => branch.id === branchId))
      throw new Error("Unknown branch.");
    this.emitSnapshot({
      ...snapshot,
      branches: snapshot.branches.map((branch) => {
        if (branch.id !== branchId) return branch;
        const { killRule: _previous, ...rest } = branch;
        return rule ? { ...rest, killRule: rule } : rest;
      }),
    });
  };

  setCodeRelease: ResearchClient["setCodeRelease"] = async (id, choice) => {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) throw new Error("Unknown research project.");
    const { codeRelease: _previous, ...project } = snapshot.project;
    this.emitSnapshot({
      ...snapshot,
      project: choice ? { ...project, codeRelease: choice } : project,
    });
  };

  setSpendSettings: ResearchClient["setSpendSettings"] = async (id, settings) => {
    const snapshot = [...this.snapshots.values()].find(({ project }) => project.projectId === id);
    if (!snapshot) throw new Error("Unknown research project.");
    const current = snapshot.project;
    const project = {
      ...current,
      uncappedCompute: settings.uncappedCompute ?? current.uncappedCompute,
      stopOnNonFinite: settings.stopOnNonFinite ?? current.stopOnNonFinite,
      directorWorkers: settings.directorWorkers ?? current.directorWorkers,
      riskGpuHours: settings.riskGpuHours ?? current.riskGpuHours,
      budget: {
        gpuHours: settings.gpuHours ?? current.budget.gpuHours,
        usd: settings.usd ?? current.budget.usd,
        llmUsdPerWeek: settings.llmUsdPerWeek ?? current.budget.llmUsdPerWeek,
      },
      updatedAt: new Date().toISOString(),
    };
    this.emitSnapshot({ ...snapshot, project });
    return project;
  };

  async setLoopPaused(_environmentId: EnvironmentId, branchId: BranchId, paused: boolean) {
    const snapshot = this.findSnapshotByBranch(branchId);
    const branch = snapshot?.branches.find((b) => b.id === branchId);
    if (!snapshot || branch?.kind !== "hillclimb" || branch.status !== "running") {
      throw new Error("Loop is unavailable.");
    }
    if ((branch.paused ?? false) === paused) return branch;
    const updated = { ...branch, paused };
    this.emitSnapshot({
      ...snapshot,
      branches: snapshot.branches.map((b) => (b.id === branchId ? updated : b)),
    });
    return updated;
  }

  async activateProject(
    _environmentId: EnvironmentId,
    id: ResearchProjectId,
    goal: string,
    uncappedCompute?: boolean,
  ) {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) throw new Error("Unknown research project.");
    const question = goal.trim();
    if (!question) throw new Error("Enter a research question.");
    if (snapshot.project.goal === question) return snapshot.project;
    if (snapshot.project.goal) throw new Error("Research workflow already started.");
    const started = createStartedProjectSnapshot(
      { ...snapshot.project, goal: question },
      this.backends,
    );
    const project = {
      ...snapshot.project,
      goal: question,
      uncappedCompute: uncappedCompute ?? snapshot.project.uncappedCompute,
      updatedAt: started.project.updatedAt,
    };
    this.emitSnapshot({ ...snapshot, nodes: started.nodes, branches: started.branches, project });
    return project;
  }

  async generateWorkflow(input: { prompt: string; currentSource?: string }) {
    return {
      source:
        input.currentSource ??
        "name: " + JSON.stringify(input.prompt) + "\nnodes:\n  search: { agent: scout }\n",
    };
  }
  async updateWorkflow(id: ResearchProjectId, source: string) {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) throw Error("Unknown research project.");
    this.emitSnapshot({ ...snapshot, workflowYaml: source });
    return snapshot.project;
  }
  async startProject(
    goal: string,
    workflow: string,
    approvalMode: ApprovalMode,
    budget: ResearchProjectBudget,
    title?: string,
    _environmentId?: EnvironmentId,
    uncappedCompute?: boolean,
    workflowSource?: string,
    options?: { directorWorkers?: number | undefined; arxivId?: string | undefined },
  ): Promise<ResearchProject> {
    if ((workflow === "custom") !== (workflowSource !== undefined))
      throw Error("Supply workflowSource only for custom workflows.");
    const trimmedGoal = goal.trim();
    const derivedTitle =
      title?.trim() ||
      trimmedGoal
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) ||
      `research-${this.snapshots.size + 1}`;
    const slugBase = derivedTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    let idCandidate = ResearchProjectId.make(slugBase || `research-${this.snapshots.size + 1}`);
    let suffix = 2;
    while (this.snapshots.has(idCandidate)) {
      idCandidate = ResearchProjectId.make(`${slugBase}-${suffix}`);
      suffix += 1;
    }
    const snapshot = createStartedProjectSnapshot(
      {
        id: idCandidate,
        title: derivedTitle,
        goal: trimmedGoal,
        workflow,
        approvalMode,
        budget,
      },
      this.backends,
    );
    const project = {
      ...snapshot.project,
      uncappedCompute,
      directorWorkers: options?.directorWorkers,
    };
    this.emitSnapshot({
      ...snapshot,
      project,
      workflowYaml: workflowSource ?? snapshot.workflowYaml,
    });
    return project;
  }

  async getReportHtml(
    researchProjectId: ResearchProjectId,
    _environmentId?: EnvironmentId,
  ): Promise<string> {
    return (await this.getReport(researchProjectId)).html;
  }

  getReport: ResearchClient["getReport"] = async (researchProjectId) => {
    const snapshot = await this.getSnapshot(researchProjectId);
    const { renderReport } = await import("@t3tools/research-report");
    const html = renderReport(snapshot, snapshot.metrics, {
      sweeps: snapshot.sweeps,
      branchSpecs: Object.fromEntries(
        snapshot.branches.flatMap((branch) => (branch.spec ? [[branch.id, branch.spec]] : [])),
      ),
    });
    return { html, snapshotRevision: snapshot.revision, generatedAt: new Date().toISOString() };
  };

  async postMessage(
    researchProjectId: ResearchProjectId,
    body: string,
    branchId?: BranchId,
    _environmentId?: EnvironmentId,
  ): Promise<void> {
    const snapshot = this.snapshots.get(researchProjectId);
    const trimmed = body.trim();
    if (!snapshot || !trimmed) return;
    const nowIso = new Date().toISOString();
    if (branchId) {
      const existing = snapshot.branchWorkspaces[branchId];
      if (existing) {
        this.emitSnapshot({
          ...snapshot,
          project: { ...snapshot.project, updatedAt: nowIso },
          branchWorkspaces: {
            ...snapshot.branchWorkspaces,
            [branchId]: {
              ...existing,
              agentNotes: [...existing.agentNotes, trimmed],
            },
          },
        });
        return;
      }
    }
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      threadEvents: [
        ...snapshot.threadEvents,
        {
          id: this.nextEventId("msg"),
          kind: "user-message",
          text: trimmed,
          createdAt: nowIso,
        },
      ],
    });
  }

  async resolvePendingEdit(
    researchProjectId: ResearchProjectId,
    branchId: BranchId,
    _action: "keep" | "undo",
    _environmentId?: EnvironmentId,
  ): Promise<void> {
    const snapshot = this.snapshots.get(researchProjectId);
    if (!snapshot) return;
    const existing = snapshot.branchWorkspaces[branchId];
    if (!existing) return;
    const nowIso = new Date().toISOString();
    this.emitSnapshot({
      ...snapshot,
      project: { ...snapshot.project, updatedAt: nowIso },
      branchWorkspaces: {
        ...snapshot.branchWorkspaces,
        [branchId]: {
          ...existing,
          pendingEdit: null,
        },
      },
    });
  }
}
