import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  BranchId,
  FindingId,
  GateId,
  JobId,
  ResearchProjectId,
  type ResearchProject,
} from "@t3tools/contracts/research";
import { describe, expect, it, vi, type Mock } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { useDiffPanelStore } from "~/diffPanelStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { type ThreadPopout, useThreadPopoutStore } from "~/threadPopoutStore";
import { render } from "../../test/render";
import type { ResearchClient, ResearchWorkspaceSnapshot } from "./client";
import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { BranchWorkspaceView } from "./BranchWorkspaceView";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import { ProjectExperimentLogView } from "./ExperimentLogView";
import { GateReviewView } from "./GateReviewView";
import { LineageView } from "./LineageView";
import { MockResearchClient } from "./mockClient";
import { NewResearchProjectDialog } from "./NewResearchProjectDialog";
import { ProjectFilesView } from "./ProjectFilesView";
import { ProjectMapView } from "./ProjectMapView";
import { ProjectOverviewView } from "./ProjectOverviewView";
import { ReportView } from "./ReportView";
import { RunInspector } from "./RunInspector";
import { ThreadResearchRail } from "./ThreadResearchRail";

const mockState: {
  snapshot: ResearchWorkspaceSnapshot | null;
  projects: ReadonlyArray<ResearchProject>;
  canOperate: boolean;
  stale: boolean;
  activateProject: ReturnType<typeof vi.fn>;
  answerGate: ReturnType<typeof vi.fn>;
  skipGate: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
  setKillRule: ReturnType<typeof vi.fn>;
  setCodeRelease: ReturnType<typeof vi.fn>;
  setSpendSettings: ReturnType<typeof vi.fn>;
  generateWorkflow: ReturnType<typeof vi.fn>;
  updateWorkflow: ReturnType<typeof vi.fn>;
  startProject: ReturnType<typeof vi.fn>;
  getRunDetail: ReturnType<typeof vi.fn>;
  getJobLogs: ReturnType<typeof vi.fn>;
  cancelJob: ReturnType<typeof vi.fn>;
  retryCollection: ReturnType<typeof vi.fn>;
  fetchArtifact: Mock<ResearchClient["fetchArtifact"]>;
  revisePlan: Mock<ResearchClient["revisePlan"]>;
  compareRuns: Mock<ResearchClient["compareRuns"]>;
  previewPaper: Mock<ResearchClient["previewPaper"]>;
  searchLiterature: Mock<ResearchClient["searchLiterature"]>;
  refreshReport: Mock<(environmentId: EnvironmentId, projectId: ResearchProjectId) => void>;
  reportRevision: number | undefined;
  files: Record<string, string>;
} = {
  snapshot: null,
  projects: [],
  canOperate: true,
  stale: false,
  activateProject: vi.fn(),
  answerGate: vi.fn(),
  skipGate: vi.fn(),
  postMessage: vi.fn(),
  setKillRule: vi.fn(),
  setCodeRelease: vi.fn(),
  setSpendSettings: vi.fn(),
  generateWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  startProject: vi.fn(),
  getRunDetail: vi.fn(),
  getJobLogs: vi.fn(),
  cancelJob: vi.fn(),
  retryCollection: vi.fn(),
  fetchArtifact: vi.fn(),
  revisePlan: vi.fn(),
  compareRuns: vi.fn(),
  previewPaper: vi.fn(),
  searchLiterature: vi.fn(),
  refreshReport: vi.fn(),
  reportRevision: undefined,
  files: {},
};

vi.mock("./researchStore", () => ({
  getResearchClient: () => ({
    activateProject: mockState.activateProject,
    answerGate: mockState.answerGate,
    skipGate: mockState.skipGate,
    postMessage: mockState.postMessage,
    setKillRule: mockState.setKillRule,
    setCodeRelease: mockState.setCodeRelease,
    setSpendSettings: mockState.setSpendSettings,
    generateWorkflow: mockState.generateWorkflow,
    updateWorkflow: mockState.updateWorkflow,
    startProject: mockState.startProject,
    getRunDetail: mockState.getRunDetail,
    getJobLogs: mockState.getJobLogs,
    cancelJob: mockState.cancelJob,
    retryCollection: mockState.retryCollection,
    fetchArtifact: mockState.fetchArtifact,
    revisePlan: mockState.revisePlan,
    compareRuns: mockState.compareRuns,
    previewPaper: mockState.previewPaper,
    searchLiterature: mockState.searchLiterature,
  }),
  refreshResearchReport: (environmentId: EnvironmentId, projectId: ResearchProjectId) =>
    mockState.refreshReport(environmentId, projectId),
  useResearchReportHtml: () => ({
    status: "ready" as const,
    data: "<p>Report</p>",
    error: null,
    stale: false,
    snapshotRevision: mockState.reportRevision,
  }),
  reportMutationError: vi.fn(),
  errorMessage: (error: Error) => error.message,
  useResearchProjects: () => ({
    status: "ready" as const,
    data: mockState.projects,
    error: null,
    stale: false,
    byT3ProjectId: new Map(mockState.projects.map((p) => [p.projectId, p] as const)),
    byResearchId: new Map(mockState.projects.map((p) => [p.id, p] as const)),
  }),
  useResolvedResearchEnvironmentId: (id: EnvironmentId) => id,
  useResearchSnapshot: () => ({
    status: mockState.snapshot ? ("ready" as const) : ("missing" as const),
    data: mockState.snapshot,
    error: null,
    stale: mockState.stale,
  }),
  useResearchActivity: () => ({ status: "ready" as const, data: null, error: null, stale: false }),
  useResearchBackends: () => ({
    status: "ready" as const,
    data: mockState.snapshot?.backends ?? [],
    error: null,
    stale: false,
  }),
}));

vi.mock("./rpcClient", () => ({
  useCanOperateResearch: () => mockState.canOperate,
}));

// Both read their own RPC atoms, which this file does not provide.
vi.mock("./OverleafSync", () => ({ OverleafSync: () => null }));
vi.mock("./ResearchBundleAction", () => ({ ResearchBundleAction: () => null }));

vi.mock("~/state/entities", () => ({
  useProject: () => ({ title: "World models", workspaceRoot: "/project" }),
  useQuietThreadShell: (ref: ScopedThreadRef | null) =>
    ref?.environmentId === "remote" && ref.threadId === "experiment"
      ? { title: "Experiment chat" }
      : null,
  useProjects: () => [],
  useThreadShellsForProjectRefs: () => [],
  waitForThreadCheckpointRun: (_ref: ScopedThreadRef, checkpointId: string) =>
    Promise.resolve(checkpointId === "checkpoint" ? "run-of-checkpoint" : null),
}));

vi.mock("~/components/files/FileBrowserPanel", () => ({
  default: ({ cwd, onOpenFile }: { cwd: string; onOpenFile: (path: string) => void }) => (
    <button type="button" onClick={() => onOpenFile("src/experiment.py")}>
      {cwd}
    </button>
  ),
}));

// Each read goes to the file named by its asset resource; a path with no entry has no URL.
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const refreshers = new WeakMap<object, () => Promise<string | null>>();
  return {
    ...(await original()),
    useAssetUrlRefresh: (_environmentId, resource) => {
      const key = resource ?? mockState;
      const existing = refreshers.get(key);
      if (existing) return existing;
      const refresh = async () => {
        if (resource?._tag !== "draft-workspace-file") return null;
        const contents = mockState.files[`${resource.cwd}/${resource.path}`];
        return contents === undefined ? null : URL.createObjectURL(new Blob([contents]));
      };
      refreshers.set(key, refresh);
      return refresh;
    },
  };
});

// Never load the original: its highlighter graph can outlast waitFor on a cold CI browser.
vi.mock("~/components/files/ReadOnlySourcePreview", () => ({
  default: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

async function useViewport(width = 1280, height = 800) {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

function useFixedClock(iso: string) {
  vi.setSystemTime(Date.parse(iso));
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

function setup(snapshot: ResearchWorkspaceSnapshot) {
  mockState.snapshot = snapshot;
  mockState.projects = [snapshot.project];
  mockState.canOperate = true;
  mockState.stale = false;
  mockState.activateProject = vi.fn().mockResolvedValue(snapshot.project);
  mockState.answerGate = vi.fn().mockResolvedValue({});
  mockState.skipGate = vi.fn().mockResolvedValue({});
  mockState.postMessage = vi.fn().mockResolvedValue(undefined);
  mockState.setKillRule = vi.fn().mockResolvedValue(undefined);
  mockState.setCodeRelease = vi.fn().mockResolvedValue(undefined);
  mockState.setSpendSettings = vi.fn().mockResolvedValue(snapshot.project);
  mockState.generateWorkflow = vi.fn().mockResolvedValue({
    source:
      "name: generated\nnodes:\n  search: { agent: scout }\n  report: { agent: writer, needs: [search] }\n",
  });
  mockState.updateWorkflow = vi.fn().mockResolvedValue(snapshot.project);
  mockState.startProject = vi.fn().mockResolvedValue(snapshot.project);
  const client = new MockResearchClient([snapshot]);
  mockState.getRunDetail = vi.fn((project, run) => client.getRunDetail(project, run));
  mockState.getJobLogs = vi.fn((project, run) => client.getJobLogs(project, run));
  mockState.cancelJob = vi.fn().mockResolvedValue(undefined);
  mockState.retryCollection = vi.fn().mockResolvedValue(undefined);
  mockState.fetchArtifact = vi.fn(client.fetchArtifact);
  mockState.revisePlan = vi.fn(client.revisePlan);
  mockState.compareRuns = vi.fn(client.compareRuns);
  mockState.previewPaper = vi.fn(client.previewPaper);
  mockState.searchLiterature = vi.fn(client.searchLiterature);
  mockState.refreshReport = vi.fn();
  mockState.reportRevision = undefined;
  mockState.files = {};
}

describe("research workspace browser interactions", () => {
  it("preserves dormant research question text on activation error and retries cleanly", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const dormantSnapshot: ResearchWorkspaceSnapshot = {
      ...base,
      project: {
        ...base.project,
        id: ResearchProjectId.make("dormant-wm"),
        projectId: ProjectId.make("proj-wm"),
        goal: "",
      },
      nodes: [],
      branches: [],
      runs: [],
      findings: [],
      gates: [],
    };
    setup(dormantSnapshot);
    mockState.activateProject.mockRejectedValueOnce(
      new Error("Research workflow already started."),
    );

    const envId = EnvironmentId.make("env-1");
    await using screen = await render(
      <ProjectOverviewView environmentId={envId} projectId={dormantSnapshot.project.projectId} />,
    );

    const textbox = screen.getByRole("textbox");
    await userEvent.type(textbox, "Does latent planning generalize?");
    await userEvent.click(screen.getByRole("button", { name: /Start research/i }));

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Research workflow already started.");
    await expect.element(textbox).toHaveValue("Does latent planning generalize?");

    await userEvent.click(screen.getByRole("button", { name: /Start research/i }));
    expect(mockState.activateProject).toHaveBeenCalledTimes(2);
    expect(mockState.activateProject).toHaveBeenLastCalledWith(
      envId,
      dormantSnapshot.project.id,
      "Does latent planning generalize?",
      false,
    );
  });

  it.each(["linked", "unlinked", "missing"] as const)(
    "shows the recipient for a %s branch",
    async (state) => {
      const base = createInitialSeedSnapshots().find(
        (s) => s.project.id === WORLD_MODEL_PROJECT_ID,
      )!;
      const { threadId: _old, ...branch } = base.branches[0]!;
      const threadId = ThreadId.make("experiment");
      setup({ ...base, branches: [state === "linked" ? { ...branch, threadId } : branch] });
      const environmentId = EnvironmentId.make("remote");
      await using _viewport = await useViewport();
      await using screen = await render(
        <BranchWorkspaceView
          environmentId={environmentId}
          projectId={base.project.projectId}
          branchId={state === "missing" ? BranchId.make("unknown") : branch.id}
        />,
      );
      if (state === "linked") {
        await expect
          .element(screen.getByRole("link", { name: "Open in chat" }))
          .toHaveAttribute("href", "/remote/experiment");
        await expect.element(screen.getByText(/Experiment chat/)).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText("Add a constraint"), "Limit GPU hours");
        await userEvent.click(screen.getByRole("button", { name: "Send constraint" }));
        expect(mockState.postMessage).toHaveBeenCalledExactlyOnceWith(
          base.project.id,
          "Limit GPU hours",
          branch.id,
          environmentId,
        );
      } else {
        await expect.element(screen.getByLabelText("Add a constraint")).not.toBeInTheDocument();
        if (state === "missing") {
          await expect
            .element(screen.getByText("No branch found for this research project."))
            .toBeInTheDocument();
        } else {
          await expect
            .element(screen.getByRole("link", { name: "Project threads" }))
            .toHaveAttribute(
              "href",
              `/research/env/remote/projects/${base.project.projectId}/threads`,
            );
        }
      }
    },
  );

  it("answers a branch's decision and links its runs to the log from the thread's Research tab", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = base.branches[0]!;
    const own = base.gates.find((gate) => gate.kind === "question")!;
    const node = base.nodes.find((candidate) => candidate.branchId === branch.id)!;
    const threadId = ThreadId.make("experiment-thread");
    setup({
      ...base,
      findings: [],
      branches: base.branches.map((entry) =>
        entry.id === branch.id ? { ...entry, threadId } : entry,
      ),
      // An older project-wide question must not come before the branch's own.
      gates: [
        { ...own, id: GateId.make("project-gate"), nodeId: undefined, title: "Project question" },
        { ...own, nodeId: node.id, status: "open" },
      ],
    });
    const env = EnvironmentId.make("remote");
    await using screen = await render(
      <ThreadResearchRail
        environmentId={env}
        projectId={base.project.projectId}
        threadId={threadId}
      />,
    );
    await expect.element(screen.getByText("1 more decision waiting")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(mockState.answerGate.mock.calls[0]?.[0]).toBe(own.id);

    const run = base.runs
      .filter((entry) => entry.branchId === branch.id)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
    await userEvent.click(
      screen.getByRole("listitem").getByRole("link", { name: new RegExp(`^#${run.number} · `) }),
    );
    expect(screen.router?.state.location.pathname).toBe(
      `/research/env/remote/projects/${base.project.projectId}/experiments`,
    );
    expect(screen.router?.state.location.hash).toBe(`run-${run.id}`);
  });

  it("offers no decision, Keep or Undo in the Research tab while its snapshot is stale", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = base.branches[0]!;
    const threadId = ThreadId.make("experiment-thread");
    setup({
      ...base,
      branches: [{ ...branch, threadId }],
      pendingEdits: {
        [branch.id]: {
          checkpointId: "checkpoint",
          filesChanged: 1,
          additions: 2,
          deletions: 1,
          summary: "Shorter horizon",
        },
      },
    });
    const panel = () => (
      <ThreadResearchRail
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
        threadId={threadId}
      />
    );
    await using screen = await render(panel());
    await expect.element(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
    await expect.element(screen.getByRole("button", { name: "Continue" })).toBeVisible();

    mockState.stale = true;
    await screen.rerender(panel());
    await expect.element(screen.getByRole("button", { name: "Keep" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  });

  it("reviews a pending edit in the thread that made it, not the one on screen", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = base.branches[0]!;
    const env = EnvironmentId.make("remote");
    const preflight = ThreadId.make("preflight");
    const hillclimb = ThreadId.make("hillclimb");
    setup({
      ...base,
      branches: [{ ...branch, threadId: preflight }],
      pendingEdits: {
        [branch.id]: {
          threadId: hillclimb,
          checkpointId: "checkpoint",
          filesChanged: 1,
          additions: 2,
          deletions: 1,
          summary: "train.py",
        },
      },
    });
    const onOpenDiff = vi.fn();
    const panel = (threadId: ThreadId) => (
      <ThreadResearchRail
        environmentId={env}
        projectId={base.project.projectId}
        threadId={threadId}
        onOpenDiff={onOpenDiff}
      />
    );
    const selection = (threadId: ThreadId) =>
      useDiffPanelStore.getState().byThreadKey[scopedThreadKey(scopeThreadRef(env, threadId))];
    await using screen = await render(panel(preflight));
    await userEvent.click(screen.getByRole("link", { name: "Review changes" }));
    expect(screen.router?.state.location.pathname).toBe("/remote/hillclimb");
    await vi.waitFor(() =>
      expect(selection(hillclimb)).toMatchObject({ kind: "turn", turnId: "run-of-checkpoint" }),
    );
    expect(selection(preflight)).toBeUndefined();
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(env, hillclimb),
      )?.kind,
    ).toBe("diff");
    expect(onOpenDiff).not.toHaveBeenCalled();

    // A thread in its own window comes forward there, and this window stays where it is.
    const target = scopeThreadRef(env, hillclimb);
    await screen.router!.navigate({ to: "/" });
    useThreadPopoutStore.setState({
      popouts: [{ key: scopedThreadKey(target), name: "popout" } as ThreadPopout],
    });
    using _popouts = {
      [Symbol.dispose]: () => useThreadPopoutStore.setState({ popouts: [] }),
    };
    await userEvent.click(screen.getByRole("link", { name: "Review changes" }));
    expect(screen.router?.state.location.pathname).toBe("/");

    mockState.snapshot = {
      ...mockState.snapshot!,
      branches: [{ ...branch, threadId: hillclimb }],
    };
    await screen.rerender(panel(hillclimb));
    await userEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(onOpenDiff).toHaveBeenCalledOnce();
  });

  it("clears map guidance when the linked recipient changes", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branches = base.branches.map((branch) => ({
      ...branch,
      threadId: ThreadId.make("chat-" + branch.id),
    }));
    setup({ ...base, branches });
    const env = EnvironmentId.make("remote");
    await using screen = await render(
      <ProjectMapView environmentId={env} projectId={base.project.projectId} />,
    );
    const input = screen.getByLabelText("Research question or branch guidance");
    await userEvent.click(screen.getByRole("button", { name: /Latent rollouts with curriculum/ }));
    await userEvent.type(input, "For A only");
    await userEvent.click(screen.getByRole("button", { name: /Value-guided tree search/ }));
    await expect.element(input).toHaveValue("");
    const send = screen.getByRole("button", { name: "Send message" });
    await expect.element(send).toBeDisabled();
    await userEvent.type(input, "For B only");
    await userEvent.click(send);
    expect(mockState.postMessage).toHaveBeenCalledExactlyOnceWith(
      base.project.id,
      "For B only",
      branches[1]!.id,
      env,
    );
  });

  it("edits the kill rule shown from the branch spec", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    const branch = base.branches[0]!;
    const { killRule: _old, ...rest } = branch;
    setup({
      ...base,
      branches: [
        { ...rest, spec: { ...branch.spec!, stopRule: "Stop after two failed rungs" } },
        ...base.branches.slice(1),
      ],
    });
    const environmentId = EnvironmentId.make("remote");
    await using screen = await render(
      <LineageView environmentId={environmentId} projectId={base.project.projectId} />,
    );
    await expect.element(screen.getByText("Stop after two failed rungs")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Edit kill rule" }));
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Kill rule" }),
      "Stop at the time limit",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
    expect(mockState.setKillRule).toHaveBeenCalledExactlyOnceWith(
      base.project.id,
      branch.id,
      "Stop at the time limit",
      environmentId,
    );
  });

  it("opens and closes files from the branch session's worktree", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    const branch = base.branches[0]!;
    const extras = base.branchWorkspaces[branch.id]!;
    setup({
      ...base,
      branchWorkspaces: {
        [branch.id]: {
          ...extras,
          files: [],
          sessions: [
            {
              id: "branch-session",
              threadId: ThreadId.make("experiment"),
              workspace: "/branch-worktree",
              title: "Toy experiment",
              status: "running",
              detail: "toy",
              ageLabel: "2m",
            },
          ],
        },
      },
    });
    mockState.files = { "/branch-worktree/src/experiment.py": "horizon = 32" };
    const environmentId = EnvironmentId.make("remote");
    await using _viewport = await useViewport();
    await using screen = await render(
      <BranchWorkspaceView
        environmentId={environmentId}
        projectId={base.project.projectId}
        branchId={branch.id}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "/branch-worktree" }));
    await expect.element(screen.getByText("horizon = 32")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Close src/experiment.py" }));
    await expect.element(screen.getByText("horizon = 32")).not.toBeInTheDocument();
  });

  it("renders the notebook named in the URL and keeps the URL on the open file", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    setup(base);
    mockState.files = {
      "/project/analysis.ipynb": JSON.stringify({
        nbformat: 4,
        metadata: { language_info: { name: "python" } },
        cells: [
          { cell_type: "markdown", source: "# Horizon sweep" },
          {
            cell_type: "code",
            source: "print(best)",
            execution_count: 1,
            outputs: [{ output_type: "stream", name: "stdout", text: "success 0.771" }],
          },
        ],
      }),
      "/project/src/experiment.py": "horizon = 32",
    };
    const files = `/research/env/remote/projects/${base.project.projectId}/files`;
    await using _viewport = await useViewport();
    await using screen = await render(
      <ProjectFilesView
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
      />,
      { router: `${files}?file=analysis.ipynb` },
    );
    await expect.element(screen.getByRole("heading", { name: "Horizon sweep" })).toBeVisible();
    await expect.element(screen.getByText("print(best)")).toBeVisible();
    await expect.element(screen.getByText("success 0.771")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "/project" }));
    await expect.element(screen.getByText("horizon = 32")).toBeVisible();
    expect(screen.router?.state.location.search).toEqual({ file: "src/experiment.py" });
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect.element(screen.getByText("horizon = 32")).not.toBeInTheDocument();
    expect(screen.router?.state.location.search).toEqual({});
  });

  it("cancels one run from its inspector and reads its log only when asked", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const run = base.runs.find((entry) => entry.status === "running")!;
    setup(base);
    const environmentId = EnvironmentId.make("remote");
    const view = () => (
      <BranchWorkspaceView
        environmentId={environmentId}
        projectId={base.project.projectId}
        branchId={run.branchId}
      />
    );
    await using _viewport = await useViewport();
    await using screen = await render(view());
    await userEvent.click(screen.getByRole("row").getByRole("button", { name: run.change }));
    const inspector = screen.getByRole("region", { name: `Run ${run.number} inspector` });
    await expect.element(inspector).toBeVisible();
    expect(mockState.getJobLogs).not.toHaveBeenCalled();
    await userEvent.click(inspector.getByRole("button", { name: "Logs" }));
    await expect.element(inspector.getByText(new RegExp(`#${run.number} · running`))).toBeVisible();
    await expect.element(inspector.getByText("Live")).toBeVisible();

    await userEvent.click(inspector.getByRole("button", { name: "Cancel run" }));
    expect(mockState.cancelJob).not.toHaveBeenCalled();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Cancel run" }),
    );
    expect(mockState.cancelJob).toHaveBeenCalledExactlyOnceWith(
      base.project.id,
      run.id,
      environmentId,
    );

    mockState.stale = true;
    await screen.rerender(view());
    await expect.element(inspector.getByRole("button", { name: "Cancel run" })).toBeDisabled();
  });

  it("retries missing evidence and shows artifacts without fetching ones over the limit", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const job = base.jobs.find((entry) => entry.collectionStatus === "partial")!;
    const run = {
      ...base.runs.find((entry) => entry.id === job.runId)!,
      trackerUrls: [
        { sink: "wandb" as const, url: "https://wandb.ai/run" },
        { sink: "mlflow" as const, url: "javascript:alert(1)" },
      ],
    };
    setup({ ...base, runs: base.runs.map((entry) => (entry.id === run.id ? run : entry)) });
    const detail = await new MockResearchClient([base]).getRunDetail(base.project.id, run.id);
    const table = detail.artifacts[0]!;
    const figure = { ...table, id: "f", filename: "loss.png", contentType: "image/png" };
    const notes = { ...table, id: "n", filename: "notes.md", contentType: "text/plain" };
    const checkpoint = {
      ...table,
      id: "c",
      filename: "model.pt",
      sizeBytes: 3 * 1024 ** 3,
      contentType: "application/octet-stream",
      sha256: "deadbeef",
    };
    mockState.getRunDetail.mockResolvedValue({
      ...detail,
      artifacts: [table, figure, checkpoint, notes],
    });
    const png = await new Promise<Blob>((resolve, reject) =>
      Object.assign(document.createElement("canvas"), { width: 4, height: 4 }).toBlob((blob) =>
        blob ? resolve(blob) : reject(Error("Canvas has no pixels")),
      ),
    );
    mockState.fetchArtifact.mockImplementation(async ({ artifactId }) => ({
      status: 200,
      contentType: undefined,
      bytes:
        artifactId === figure.id
          ? new Uint8Array(await png.arrayBuffer())
          : new TextEncoder().encode(
              artifactId === notes.id ? "![x](https://evil.example/x.png)" : "seed,score\n0,0.77",
            ),
      truncated: artifactId === table.id,
    }));
    using created = vi.spyOn(URL, "createObjectURL");
    using revoked = vi.spyOn(URL, "revokeObjectURL");
    const environmentId = EnvironmentId.make("remote");
    await using _viewport = await useViewport();
    await using screen = await render(
      <ProjectExperimentLogView environmentId={environmentId} projectId={base.project.projectId} />,
      { router: `/log#run-${run.id}` },
    );
    const inspector = screen.getByRole("region", { name: `Run ${run.number} inspector` });
    await expect.element(inspector.getByText("Log fetch failed")).toBeVisible();
    await userEvent.click(inspector.getByRole("button", { name: "Retry collection" }));
    expect(mockState.retryCollection).toHaveBeenCalledExactlyOnceWith(
      base.project.id,
      run.id,
      environmentId,
    );
    // The recovered evidence shows without waiting for the ledger to report a change.
    await vi.waitFor(() => expect(mockState.getRunDetail).toHaveBeenCalledTimes(2));
    await expect.element(inspector.getByRole("link", { name: "wandb" })).toBeVisible();
    await expect.element(inspector.getByRole("link", { name: "mlflow" })).not.toBeInTheDocument();

    await userEvent.click(inspector.getByRole("button", { name: /^Artifacts/ }));
    const image = inspector.getByRole("img", { name: "loss.png" });
    await vi.waitFor(() =>
      expect((image.element() as HTMLImageElement).naturalWidth).toBeGreaterThan(0),
    );
    await userEvent.click(inspector.getByRole("button", { name: "Zoom loss.png" }));
    const zoomed = page.getByRole("dialog").getByRole("img", { name: "loss.png" });
    await vi.waitFor(() =>
      expect((zoomed.element() as HTMLImageElement).naturalWidth).toBeGreaterThan(0),
    );
    expect(revoked).not.toHaveBeenCalledWith((zoomed.element() as HTMLImageElement).src);
    await userEvent.keyboard("{Escape}");
    await expect.element(zoomed).not.toBeInTheDocument();
    await expect.element(inspector.getByText(/^Too large for browser preview/)).toBeVisible();
    await expect.element(inspector.getByText("deadbeef")).toBeVisible();
    await userEvent.click(inspector.getByRole("button", { name: "Preview scores.csv" }));
    await expect.element(inspector.getByText("0.77")).toBeVisible();
    await expect.element(inspector.getByText(/^Showing the first 256 KB/)).toBeVisible();
    expect(mockState.fetchArtifact.mock.calls).toEqual(
      [figure, table].map(({ id }) => [
        { researchProjectId: base.project.id, runId: run.id, artifactId: id, preview: true },
        environmentId,
      ]),
    );
    // An experiment's Markdown must not reach the network, so it shows as source.
    await userEvent.click(inspector.getByRole("button", { name: "Preview notes.md" }));
    await expect.element(inspector.getByText("![x](https://evil.example/x.png)")).toBeVisible();

    await userEvent.click(inspector.getByRole("button", { name: "Metrics and checks" }));
    expect(revoked.mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining(created.mock.results.map((result) => result.value)),
    );
  });

  it("keeps parameter names readable beside long sample lists on a phone", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const run = base.runs[0]!;
    setup(base);
    const detail = await new MockResearchClient([base]).getRunDetail(base.project.id, run.id);
    mockState.getRunDetail.mockResolvedValue({
      ...detail,
      params: {
        epochs: 3,
        splitHash: "9f".repeat(32),
        testIds: Array.from({ length: 540 }, (_, index) => `sample-${index}`),
        trainIds: Array.from({ length: 2_000 }, (_, index) => index),
      },
    });
    await using _viewport = await useViewport(390, 844);
    await using screen = await render(
      <RunInspector
        environmentId={EnvironmentId.make("remote")}
        snapshot={base}
        run={run}
        stale={false}
      />,
    );
    const size = screen.getByText("540 items");
    await expect.element(size).toBeVisible();
    await expect.element(screen.getByText("2000 items")).toBeVisible();
    for (const name of ["splitHash", "testIds", "trainIds"])
      expect(
        screen.getByText(name, { exact: true }).element().getBoundingClientRect().height,
      ).toBeLessThan(30);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    expect(screen.container.textContent).not.toContain("sample-539");
    await userEvent.click(size);
    await expect.element(screen.getByText(/"sample-0","sample-1"/)).toBeVisible();
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(screen.getByRole("button", { name: "Copy contents" }).first());
    expect(write.mock.lastCall?.[0]).toContain('"sample-539"');
  });

  it("shows the recorded numbers in a claim, its critic, and the note to the writer", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const run = base.runs[0]!;
    const cite = `{{metric:${run.id}:accuracy}}`;
    const finding = {
      ...base.findings[0]!,
      claim: `Curriculum reaches ${cite}.`,
      caveats: [`Only ${cite} on one split`],
      critic: [
        {
          ...base.findings[0]!.critic[0]!,
          attack: `Is ${cite} noise?`,
          response: `Compare {{metric:${run.id}:f1}}.`,
        },
      ],
    };
    setup({
      ...base,
      findings: [finding],
      metrics: [
        ...base.metrics,
        { runId: run.id, name: "accuracy", value: 0.972, split: "holdout", step: 1 },
      ],
    });
    const view = () => (
      <GateReviewView
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
        findingId={finding.id}
      />
    );
    await using screen = await render(view());
    await expect.element(screen.getByText("Curriculum reaches 97.2%.")).toBeVisible();
    await expect.element(screen.getByText("Is 97.2% noise?")).toBeVisible();
    await expect.element(screen.getByText("Compare [f1 unavailable].")).toBeVisible();
    const note = screen.getByLabelText("Note to the writer");
    await expect.element(note).toHaveValue("Add the critic's caveat: Only 97.2% on one split");
    expect(screen.container.textContent).not.toContain("{{metric");

    // An untouched note follows the ledger. An edited one is the reviewer's.
    const record = async (value: number, step: number) => {
      const metric = { runId: run.id, name: "accuracy", value, split: "holdout" as const, step };
      mockState.snapshot = {
        ...mockState.snapshot!,
        metrics: [...mockState.snapshot!.metrics, metric],
      };
      await screen.rerender(view());
    };
    await record(0.981, 2);
    await expect.element(note).toHaveValue("Add the critic's caveat: Only 98.1% on one split");
    await userEvent.fill(note, "");
    await record(0.99, 3);
    await expect.element(screen.getByText("Curriculum reaches 99.0%.")).toBeVisible();
    await expect.element(note).toHaveValue("");
  });

  it("lists a pending edit and a new project's age in the overview", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = base.branches[0]!;
    const createdAt = "2026-06-01T12:00:14.000Z";
    using _clock = useFixedClock(createdAt);
    setup({
      ...base,
      project: { ...base.project, createdAt },
      findings: [],
      gates: [],
      runs: base.runs.filter((run) => run.branchId === branch.id).slice(0, 1),
      pendingEdits: {
        [branch.id]: {
          checkpointId: "checkpoint",
          filesChanged: 1,
          additions: 2,
          deletions: 1,
          summary: "train.py",
        },
      },
    });
    await using screen = await render(
      <ProjectOverviewView
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
      />,
    );
    await expect.element(screen.getByText("started just now")).toBeVisible();
    await expect.element(screen.getByText(/ after each run · 1 run, /)).toBeVisible();
    const needsYou = screen.getByRole("region", { name: "Needs you" });
    await expect.element(needsYou.getByText("1 item")).toBeVisible();
    await expect
      .element(needsYou.getByRole("link", { name: "Review" }))
      .toHaveAttribute(
        "href",
        `/research/env/remote/projects/${base.project.projectId}/branches/${branch.id}`,
      );
  });

  it("shows the saved code-release choice and submits a change", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    setup({ ...base, project: { ...base.project, codeRelease: "withhold" } });
    const environmentId = EnvironmentId.make("remote");
    await using screen = await render(
      <GateReviewView
        environmentId={environmentId}
        projectId={base.project.projectId}
        findingId={base.findings[0]!.id}
      />,
    );
    const choice = screen.getByRole("combobox", { name: "Code release" });
    await expect.element(choice).toHaveTextContent("Withhold");
    await userEvent.click(choice);
    await userEvent.click(screen.getByRole("option", { name: "Release", exact: true }));
    expect(mockState.setCodeRelease).toHaveBeenCalledExactlyOnceWith(
      base.project.id,
      "release",
      environmentId,
    );
    await screen.rerender(
      <GateReviewView
        environmentId={environmentId}
        projectId={base.project.projectId}
        findingId={FindingId.make("removed")}
      />,
    );
    await expect.element(screen.getByText("Claim not found in this project.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Approve with note" }))
      .not.toBeInTheDocument();
  });

  it("supports keyboard and pointer node selection in ProjectMapView", async () => {
    const snapshot = createInitialSeedSnapshots().find(
      (s) => s.project.id === WORLD_MODEL_PROJECT_ID,
    )!;
    setup(snapshot);

    const envId = EnvironmentId.make("env-1");
    await using screen = await render(
      <ProjectMapView environmentId={envId} projectId={snapshot.project.projectId} />,
    );

    const rootNode = screen.getByRole("button", {
      name: new RegExp(snapshot.project.goal.slice(0, 20)),
    });
    await userEvent.click(rootNode);
    await expect.element(rootNode).toHaveAttribute("aria-pressed", "true");
  });

  it("reproduces a specific paper from an alphaXiv URL without sending tracking parameters", async () => {
    setup(createInitialSeedSnapshots()[0]!);
    const envId = EnvironmentId.make("env-1");
    await using screen = await render(
      <NewResearchProjectDialog
        open
        onOpenChange={vi.fn()}
        environmentId={envId}
        onCreated={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Start research in a new project" });
    // Newcomers see goals. The preset files are for those who open the rest.
    await expect.element(dialog).not.toMatchTextContent(/\.yaml/);
    await userEvent.click(dialog.getByRole("radio", { name: "Reproduce a paper" }));
    const paper = dialog.getByLabelText("Paper link or arXiv ID (optional)");
    const start = dialog.getByRole("button", { name: "Start research loop" });
    await userEvent.fill(paper, "https://example.org/abs/1706.03762");
    await expect.element(start).toBeDisabled();
    await userEvent.fill(paper, "https://www.alphaxiv.org/abs/1706.03762v7?ref=test");
    await expect.element(start).toBeEnabled();
    await expect
      .element(dialog.getByLabelText("Reproduction target (optional)"))
      .not.toBeRequired();
    await userEvent.click(dialog.getByText("Swarm director"));
    (start.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(mockState.startProject).toHaveBeenCalledExactlyOnceWith(
        "Reproduce the main result using the published metric and data split.\nhttps://arxiv.org/abs/1706.03762v7",
        "reproduce.yaml",
        "ask-risky",
        { gpuHours: 40, usd: 150, llmUsdPerWeek: 45 },
        undefined,
        envId,
        undefined,
        undefined,
        { arxivId: "1706.03762v7", directorWorkers: 2 },
      );
    });
  });

  it("previews the paper last entered and offers its title as the project name", async () => {
    setup(createInitialSeedSnapshots()[0]!);
    const environmentId = EnvironmentId.make("remote");
    const preview = (arxivId: string, title: string) => ({
      arxivId,
      title,
      authors: ["Ada", "Ben", "Cleo", "Dev"],
      year: 2017,
      abstract: "We propose a new network.",
      url: `https://arxiv.org/abs/${arxivId}`,
      pdfUrl: `https://arxiv.org/pdf/${arxivId}`,
    });
    const first = Promise.withResolvers<ReturnType<typeof preview>>();
    mockState.previewPaper
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("Requested version not found"))
      .mockResolvedValueOnce({
        ...preview("2401.00001v3", "Second paper"),
        pdfUrl: "javascript:alert(1)",
        codeUrl: "https://github.com/example/second",
      });
    await using _viewport = await useViewport();
    await using screen = await render(
      <NewResearchProjectDialog
        open
        onOpenChange={vi.fn()}
        environmentId={environmentId}
        initialPaperId="1706.03762"
        onCreated={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByRole("radio", { name: "Reproduce a paper" })).toBeChecked();
    await vi.waitFor(() =>
      expect(mockState.previewPaper).toHaveBeenCalledExactlyOnceWith(
        { paperId: "1706.03762" },
        environmentId,
      ),
    );
    // Start is ready as soon as a paper is given, so focus must not wait on it.
    await expect.element(dialog.getByLabelText("Reproduction target (optional)")).toHaveFocus();

    const paper = dialog.getByLabelText("Paper link or arXiv ID (optional)");
    await userEvent.fill(paper, "arxiv.org/abs/2401.00001v3");
    await userEvent.keyboard("{Enter}");
    await expect.element(dialog.getByText("Requested version not found")).toBeVisible();
    expect(mockState.startProject).not.toHaveBeenCalled();
    first.resolve(preview("1706.03762v7", "First paper"));
    await first.promise;
    await userEvent.click(dialog.getByRole("button", { name: "Try again" }));

    const card = dialog.getByRole("article", { name: "Second paper" });
    await expect.element(card.getByText("arXiv:2401.00001v3")).toBeVisible();
    await expect.element(card.getByText("Ada, Ben, Cleo et al.")).toBeVisible();
    await expect
      .element(card.getByRole("link", { name: "Code repository" }))
      .toHaveAttribute("href", "https://github.com/example/second");
    await expect.element(card.getByRole("link", { name: "PDF" })).not.toBeInTheDocument();
    await expect.element(dialog.getByText("First paper")).not.toBeInTheDocument();

    await userEvent.click(card.getByRole("button", { name: "Use title as project name" }));
    await expect
      .element(dialog.getByLabelText("Project name (optional)"))
      .toHaveValue("Second paper");
  });

  it("starts over when another paper or machine replaces an open dialog", async () => {
    setup(createInitialSeedSnapshots()[0]!);
    mockState.previewPaper.mockRejectedValue(new Error("offline"));
    const starting = Promise.withResolvers<ResearchProject>();
    mockState.startProject.mockReturnValueOnce(starting.promise);
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();
    const view = (environmentId: string, paperId: string) => (
      <NewResearchProjectDialog
        open
        onOpenChange={onOpenChange}
        environmentId={EnvironmentId.make(environmentId)}
        initialPaperId={paperId}
        onCreated={onCreated}
      />
    );
    await using screen = await render(view("local", "1706.03762"));
    const dialog = screen.getByRole("dialog");
    const paper = dialog.getByLabelText("Paper link or arXiv ID (optional)");
    const name = dialog.getByLabelText("Project name (optional)");
    await userEvent.fill(name, "first");

    await screen.rerender(view("local", "2401.00001"));
    await expect.element(paper).toHaveValue("2401.00001");
    await expect.element(name).toHaveValue("");

    await userEvent.fill(name, "second");
    (
      dialog.getByRole("button", { name: "Start research loop" }).element() as HTMLButtonElement
    ).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(name).toBeDisabled();
    await screen.rerender(view("remote", "2401.00001"));
    await expect.element(name).toHaveValue("");
    await expect.element(name).toBeEnabled();
    // The replaced dialog's start settles late and must leave the new dialog open.
    starting.resolve(mockState.projects[0]!);
    await starting.promise;
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("searches the literature, reports missing sources, and starts a reproduction", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    setup({
      ...base,
      literature: [{ id: "arxiv:2401.00001", title: "Saved paper", authors: ["Ada"] }],
    });
    mockState.searchLiterature
      .mockRejectedValueOnce(new Error("search literature"))
      .mockResolvedValueOnce({
        papers: [
          {
            id: "arxiv:1706.03762",
            title: "Attention",
            authors: ["Ada"],
            arxivId: "1706.03762",
            url: "https://arxiv.org/abs/1706.03762",
          },
          { id: "pubmed:7", title: "Vision", authors: [], url: "javascript:alert(1)" },
        ],
        warnings: [{ source: "semanticScholar", reason: "unavailable" }],
      });
    const environmentId = EnvironmentId.make("remote");
    await using _viewport = await useViewport();
    await using screen = await render(
      <ReportView environmentId={environmentId} projectId={base.project.projectId} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Literature" }));
    const panel = page.getByRole("dialog", { name: "Literature" });
    await expect.element(panel.getByRole("article", { name: "Saved paper" })).toBeVisible();

    for (const source of ["arXiv", "Semantic Scholar", "PubMed"])
      await userEvent.click(panel.getByRole("button", { name: source, exact: true }));
    await userEvent.fill(panel.getByRole("searchbox"), "attention");
    await userEvent.keyboard("{Enter}");
    await expect.element(panel.getByText("Literature search failed")).toBeVisible();
    await userEvent.click(panel.getByRole("button", { name: "Clear search" }));
    await expect.element(panel.getByRole("article", { name: "Saved paper" })).toBeVisible();
    await userEvent.fill(panel.getByRole("searchbox"), "attention");
    await userEvent.keyboard("{Enter}");
    expect(mockState.searchLiterature).toHaveBeenLastCalledWith(
      { query: "attention", sources: ["arxiv", "semanticScholar", "pubmed"] },
      environmentId,
    );
    await expect
      .element(
        panel.getByText("Couldn't reach Semantic Scholar. Showing results from 2 other sources."),
      )
      .toBeVisible();
    // The same query again is a new search, not the previous answer.
    const repeated =
      Promise.withResolvers<Awaited<ReturnType<ResearchClient["searchLiterature"]>>>();
    const answer = await mockState.searchLiterature.mock.results.at(-1)!.value;
    mockState.searchLiterature.mockReturnValueOnce(repeated.promise);
    await userEvent.click(panel.getByRole("button", { name: "Clear search" }));
    await userEvent.fill(panel.getByRole("searchbox"), "attention");
    await userEvent.keyboard("{Enter}");
    await expect.element(panel.getByText("Searching papers…")).toBeVisible();
    await expect.element(panel.getByRole("article")).not.toBeInTheDocument();
    repeated.resolve(answer);

    const vision = panel.getByRole("article", { name: "Vision" });
    await expect.element(vision.getByText("PubMed")).toBeVisible();
    await expect.element(vision.getByRole("link")).not.toBeInTheDocument();
    await expect
      .element(vision.getByRole("button", { name: "Reproduce paper" }))
      .not.toBeInTheDocument();

    await userEvent.click(
      panel
        .getByRole("article", { name: "Attention" })
        .getByRole("button", { name: "Reproduce paper" }),
    );
    const dialog = page.getByRole("dialog", { name: "Start research in a new project" });
    await expect
      .element(dialog.getByLabelText("Paper link or arXiv ID (optional)"))
      .toHaveValue("1706.03762");
    // The sheet behind the dialog must stay out of the Tab order, and get focus back after it.
    const sheet = document.querySelector('[data-slot="sheet-popup"]')!;
    // Presses within one frame outrun the focus guards.
    for (const keys of ["{Tab}".repeat(40), `{Shift>}${"{Tab}".repeat(40)}{/Shift}`]) {
      await userEvent.keyboard(keys);
      expect(sheet.contains(document.activeElement)).toBe(false);
    }
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect
      .element(
        panel
          .getByRole("article", { name: "Attention" })
          .getByRole("button", { name: "Reproduce paper" }),
      )
      .toHaveFocus();
  });

  it("supports uncapped compute and custom workflow generation with stale cancellation in NewResearchProjectDialog", async () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    setup(snapshot);
    const envId = EnvironmentId.make("env-1");
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();

    let resolveFirst!: (value: { source: string }) => void;
    mockState.generateWorkflow
      .mockImplementationOnce(
        () =>
          new Promise<{ source: string }>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        source:
          "name: custom-v1\nnodes:\n  search: { agent: scout }\n  report: { agent: writer, needs: [search] }\n",
      })
      .mockResolvedValueOnce({
        source:
          "name: custom-v2\nnodes:\n  search: { agent: scout }\n  critic: { agent: critic, needs: [search] }\n  report: { agent: writer, needs: [critic] }\n",
      });

    await using _screen = await render(
      <NewResearchProjectDialog
        open
        onOpenChange={onOpenChange}
        environmentId={envId}
        onCreated={onCreated}
      />,
    );

    const dialog = page.getByRole("dialog", { name: "Start research in a new project" });
    await userEvent.fill(
      dialog.getByLabelText("Research goal", { exact: true }),
      "Test custom uncapped loop",
    );

    // Toggle uncapped compute: disables GPU-hours and USD cap inputs, keeps LLM cap enabled.
    await userEvent.click(dialog.getByText("No compute cap"));
    await expect.element(dialog.getByRole("switch", { name: "No compute cap" })).toBeChecked();
    await expect.element(dialog.getByLabelText("GPU-hours cap")).toBeDisabled();
    await expect.element(dialog.getByLabelText("Compute USD cap")).toBeDisabled();
    await expect.element(dialog.getByLabelText("LLM USD / week")).toBeEnabled();
    await expect.element(dialog.getByText(/weekly LLM cap still applies/i)).toBeVisible();

    // Switch to custom workflow: Start is disabled until YAML exists.
    await userEvent.click(dialog.getByRole("button", { name: "More workflows" }));
    await expect.element(dialog.getByText("survey.yaml")).toBeVisible();
    await userEvent.click(dialog.getByRole("radio", { name: "Custom workflow" }));
    const startBtn = dialog.getByRole("button", { name: "Start research loop" });
    await expect.element(startBtn).toBeDisabled();

    // Start generation then cancel so stale result is ignored.
    const promptInput = dialog.getByLabelText("Describe your workflow");
    await userEvent.fill(promptInput, "Stale prompt");
    await userEvent.click(dialog.getByRole("button", { name: "Generate workflow" }));
    await expect.element(dialog.getByRole("status")).toHaveTextContent("Generating workflow…");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }).first());

    // Generate for real, then refine with currentSource.
    await userEvent.fill(promptInput, "Search then write report");
    await userEvent.click(dialog.getByRole("button", { name: "Generate workflow" }));
    const yamlBox = dialog.getByLabelText("Workflow YAML");
    await expect
      .element(yamlBox)
      .toHaveValue(
        "name: custom-v1\nnodes:\n  search: { agent: scout }\n  report: { agent: writer, needs: [search] }\n",
      );
    await expect.element(startBtn).toBeEnabled();
    // The cancelled request settles late; the revision below must still build on custom-v1.
    resolveFirst({ source: "name: stale\nnodes:\n  stale: { agent: scout }\n" });

    await userEvent.fill(dialog.getByLabelText("Refine workflow prompt"), "Add critic step");
    await userEvent.click(dialog.getByRole("button", { name: "Revise", exact: true }));
    await expect
      .element(yamlBox)
      .toHaveValue(
        "name: custom-v2\nnodes:\n  search: { agent: scout }\n  critic: { agent: critic, needs: [search] }\n  report: { agent: writer, needs: [critic] }\n",
      );
    expect(mockState.generateWorkflow).toHaveBeenLastCalledWith(
      {
        prompt: "Add critic step",
        currentSource:
          "name: custom-v1\nnodes:\n  search: { agent: scout }\n  report: { agent: writer, needs: [search] }",
      },
      envId,
    );

    // Submit via keyboard since Base UI's unstyled backdrop intercepts pointer coordinates without CSS.
    (startBtn.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(mockState.startProject).toHaveBeenCalledExactlyOnceWith(
        "Test custom uncapped loop",
        "custom",
        "ask-risky",
        { gpuHours: 40, usd: 150, llmUsdPerWeek: 45 },
        undefined,
        envId,
        true,
        "name: custom-v2\nnodes:\n  search: { agent: scout }\n  critic: { agent: critic, needs: [search] }\n  report: { agent: writer, needs: [critic] }",
        { arxivId: undefined, directorWorkers: undefined },
      );
    });
  });

  it("renders uncapped state without a progressbar and edits spend settings in ProjectOverviewView", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    setup(base);
    const envId = EnvironmentId.make("env-1");

    await using screen = await render(
      <ProjectOverviewView environmentId={envId} projectId={base.project.projectId} />,
    );

    await expect.element(screen.getByRole("progressbar")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit cap" }));
    await userEvent.fill(screen.getByLabelText("GPU-hours cap"), "75");
    await userEvent.fill(screen.getByLabelText("Compute USD cap"), "300");
    await userEvent.click(screen.getByRole("button", { name: "Save cap" }));
    expect(mockState.setSpendSettings).toHaveBeenCalledWith(
      base.project.projectId,
      { gpuHours: 75, usd: 300 },
      envId,
    );

    await userEvent.click(screen.getByText("Swarm director"));
    expect(mockState.setSpendSettings).toHaveBeenLastCalledWith(
      base.project.projectId,
      { directorWorkers: 2 },
      envId,
    );
    await userEvent.click(screen.getByText("Stop runs on NaN or infinity"));
    expect(mockState.setSpendSettings).toHaveBeenLastCalledWith(
      base.project.projectId,
      { stopOnNonFinite: true },
      envId,
    );
    await userEvent.click(screen.getByText("No compute cap"));
    expect(mockState.setSpendSettings).toHaveBeenLastCalledWith(
      base.project.projectId,
      { uncappedCompute: true },
      envId,
    );

    // Re-render in uncapped + read-only mode: no progressbar and spend switch disabled.
    mockState.snapshot = { ...base, project: { ...base.project, uncappedCompute: true } };
    mockState.projects = [mockState.snapshot.project];
    mockState.canOperate = false;
    await screen.rerender(
      <ProjectOverviewView environmentId={envId} projectId={base.project.projectId} />,
    );
    await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Uncapped compute")).toBeVisible();
    await expect.element(screen.getByRole("switch", { name: "No compute cap" })).toBeDisabled();
    await expect
      .element(screen.getByRole("switch", { name: "Stop runs on NaN or infinity" }))
      .toBeDisabled();
  });

  it("edits and revises workflow YAML inline in LineageView with server error feedback", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    setup(base);
    const envId = EnvironmentId.make("env-1");

    await using screen = await render(
      <LineageView environmentId={envId} projectId={base.project.projectId} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "YAML", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));

    mockState.updateWorkflow.mockRejectedValueOnce(
      new Error("Cannot remove or change agent or needs of started node survey"),
    );
    const editor = screen.getByLabelText("Workflow YAML");
    await userEvent.fill(editor, "name: broken\nnodes:\n  report: { agent: writer }\n");
    await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Cannot remove or change agent or needs of started node survey");

    await userEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));

    // Revise with prompt flow.
    const revisedSource = `${base.workflowYaml}  audit: { agent: critic, needs: [report] }\n`;
    mockState.generateWorkflow.mockResolvedValueOnce({ source: revisedSource });
    await userEvent.click(screen.getByRole("button", { name: "Revise with prompt" }));
    await userEvent.fill(screen.getByLabelText("Revision prompt"), "Add an audit step at the end");
    await userEvent.click(screen.getByRole("button", { name: "Generate revision" }));

    expect(mockState.generateWorkflow).toHaveBeenCalledWith(
      { prompt: "Add an audit step at the end", currentSource: base.workflowYaml.trim() },
      envId,
    );
    await expect.element(screen.getByText("Proposed diff")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Apply", exact: true }));
    expect(mockState.updateWorkflow).toHaveBeenLastCalledWith(
      base.project.id,
      revisedSource,
      envId,
    );
  });

  it("shows the frozen plan and revises it into a new branch without losing rejected edits", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = {
      ...base.branches[0]!,
      killRule: undefined,
      spec: {
        ...base.branches[0]!.spec!,
        baselineProtocol: "Greedy decoding on the same maps",
        splitId: "ood-mazes",
        splitHash: "split-hash",
        stopRule: "minGain=0, maxGpuHours=4",
        priorWork: [{ paperId: "2401.00001", difference: "Plans only one step ahead" }],
      },
    };
    setup({
      ...base,
      branches: [branch, ...base.branches.slice(1)],
      literature: [
        { id: "2401.00001", title: "One-step planning", authors: [], url: "https://arxiv.org/x" },
      ],
    });
    mockState.revisePlan.mockRejectedValueOnce(
      new Error("Revised experiment exceeds the available GPU budget"),
    );
    const environmentId = EnvironmentId.make("remote");
    const view = () => (
      <BranchWorkspaceView
        environmentId={environmentId}
        projectId={base.project.projectId}
        branchId={branch.id}
      />
    );
    await using _viewport = await useViewport();
    await using screen = await render(view());
    await userEvent.click(screen.getByRole("button", { name: "Plan", exact: true }));
    const plan = screen.getByRole("article", { name: "Research plan" });
    for (const text of [
      "Frozen",
      branch.spec.specHash!,
      branch.spec.hypothesis,
      "higher is better",
      "Greedy decoding on the same maps",
      "ood-mazes",
      "0, 1, 2, 3, 4",
      "models/latent.py",
      "Plans only one step ahead",
    ])
      await expect.element(plan.getByText(text, { exact: true })).toBeVisible();
    await expect
      .element(plan.getByRole("link", { name: "One-step planning" }))
      .toHaveAttribute("href", "https://arxiv.org/x");

    await userEvent.click(plan.getByRole("button", { name: "Revise as new experiment" }));
    const dialog = page.getByRole("dialog");
    const create = dialog.getByRole("button", { name: "Create experiment" });
    await expect.element(create).toBeDisabled();
    await userEvent.fill(dialog.getByLabelText("Hypothesis"), "Longer rollouts help");
    await userEvent.fill(dialog.getByLabelText("Evaluation split"), "ood-forests");
    await userEvent.fill(dialog.getByLabelText("Planned seeds"), "7, 7");
    await userEvent.click(create);
    await expect
      .element(dialog.getByText("Enter different whole numbers, separated by commas."))
      .toBeVisible();
    expect(mockState.revisePlan).not.toHaveBeenCalled();

    await userEvent.fill(dialog.getByLabelText("Planned seeds"), "7, 8, 9");
    await userEvent.click(create);
    await expect.element(dialog.getByRole("alert")).toMatchTextContent(/available GPU budget/);
    await expect.element(dialog.getByLabelText("Hypothesis")).toHaveValue("Longer rollouts help");

    await userEvent.click(create);
    await expect.element(dialog).not.toBeInTheDocument();
    const [input, target] = mockState.revisePlan.mock.lastCall!;
    expect(target).toBe(environmentId);
    expect(input).toMatchObject({
      branchId: branch.id,
      spec: { hypothesis: "Longer rollouts help", splitId: "ood-forests", seeds: [7, 8, 9] },
    });
    // The hash pinned the old split, so carrying it over would fail every run of the new plan.
    for (const field of ["splitHash", "specHash", "frozenAt"])
      expect(input.spec).not.toHaveProperty(field);
    expect(input).not.toHaveProperty("budgetGpuHours");
    const child = await mockState.revisePlan.mock.results.at(-1)!.value;
    expect(screen.router?.state.location.pathname).toBe(
      `/research/env/remote/projects/${base.project.projectId}/branches/${child.id}`,
    );

    mockState.stale = true;
    await screen.rerender(view());
    await expect
      .element(plan.getByRole("button", { name: "Revise as new experiment" }))
      .toBeDisabled();
  });

  it("summarizes a budget request, including one that only has its JSON body", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const branch = base.branches[1]!;
    const run = base.runs.find((entry) => entry.branchId === branch.id)!;
    const { nodeId: _node, ...question } = base.gates.find((gate) => gate.kind === "question")!;
    const legacy = {
      ...question,
      kind: "budget" as const,
      title: "Approve experiment",
      body: JSON.stringify({ seed: 5, change: "Deeper search", maximumUsd: 9, gpuHours: 3 }),
    };
    setup(base);
    const card = (gate: typeof question) => (
      <DecisionQuestionCard
        key={gate.id}
        gate={gate}
        snapshot={base}
        onAnswer={mockState.answerGate as never}
        onSkip={mockState.skipGate as never}
      />
    );
    await using screen = await render(
      <>
        {card({
          ...legacy,
          id: GateId.make("structured"),
          branchId: branch.id,
          runId: run.id,
          budgetRequest: { seed: 7, gpuHours: 7 / 3, maximumUsd: 12.5 },
        })}
        {card({ ...legacy, id: GateId.make("legacy") })}
        {card({ ...legacy, id: GateId.make("prose"), body: "Approve four GPU-hours?" })}
      </>,
    );
    const [structured, json, prose] = screen
      .getByRole("region", { name: "Approve experiment" })
      .all();
    for (const text of [run.change, "7", "2.33", "$12.50"])
      await expect.element(structured!.getByText(text, { exact: true })).toBeVisible();
    await expect.element(structured!).toMatchTextContent(/B · value search/);
    for (const text of ["Deeper search", "5", "3", "$9.00"])
      await expect.element(json!.getByText(text, { exact: true })).toBeVisible();
    await expect.element(json!).not.toMatchTextContent(/maximumUsd/);
    await expect.element(prose!.getByText("Approve four GPU-hours?")).toBeVisible();
  });

  it("shows sub-minute run times and distinguishes equal durations from a positive delta", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const timedRun = (index: number, elapsedMs: number) => {
      const run = base.runs[index]!;
      return { ...run, endedAt: new Date(Date.parse(run.createdAt) + elapsedMs).toISOString() };
    };
    const instant = timedRun(0, 0);
    const left = timedRun(1, 8_077);
    const longer = timedRun(2, 11_549);
    const equal = timedRun(3, 8_077);
    const clockSkewed = timedRun(4, -1_000);
    setup({ ...base, runs: [instant, left, longer, equal, clockSkewed], jobs: [] });
    await using _viewport = await useViewport();
    await using screen = await render(
      <ProjectExperimentLogView
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
      />,
    );
    for (const [run, label] of [
      [instant, "0s"],
      [clockSkewed, "0s"],
      [left, "8.1s"],
    ] as const) {
      await userEvent.click(
        screen.getByRole("button", { name: `Run ${run.number} · ${run.change}` }),
      );
      const inspector = screen.getByRole("region", { name: `Run ${run.number} inspector` });
      await expect.element(inspector.getByText(label, { exact: true })).toBeVisible();
    }

    await userEvent.click(screen.getByRole("button", { name: "Compare runs" }));
    const compare = (run: typeof left) =>
      userEvent.click(
        screen.getByRole("button", { name: `Compare run ${run.number} · ${run.change}` }),
      );
    await compare(longer);
    const panel = screen.getByRole("region", { name: "Run comparison" });
    await expect
      .element(panel.getByRole("row", { name: "Duration 8.1s 12s +3.5s", exact: true }))
      .toBeVisible();
    await compare(equal);
    await expect
      .element(panel.getByRole("row", { name: "Duration 8.1s 8.1s 0s", exact: true }))
      .toBeVisible();
  });

  it("times a run from its job's start, live and in a comparison alike", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const now = Date.parse("2026-06-01T12:00:14.000Z");
    using _clock = useFixedClock("2026-06-01T12:00:14.000Z");
    const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
    const job = base.jobs[0]!;
    const { endedAt: _ended, jobId: _job, ...rest } = base.runs[0]!;
    const live = { ...rest, status: "running" as const, createdAt: iso(60_000) };
    const done = (index: number, seconds: number) => ({
      ...base.runs[index]!,
      status: "finished" as const,
      jobId: undefined,
      createdAt: iso(100_000),
      endedAt: iso(90_000 - seconds * 1_000),
    });
    const left = done(1, 11);
    const right = done(2, 15);
    setup({
      ...base,
      runs: [live, left, right],
      jobs: [
        { ...job, id: JobId.make("live"), runId: live.id, startedAt: iso(14_000) },
        ...[left, right].map((run) => ({
          ...job,
          id: JobId.make(`job-${run.id}`),
          runId: run.id,
          startedAt: iso(90_000),
        })),
      ],
    });
    await using _viewport = await useViewport();
    await using screen = await render(
      <ProjectExperimentLogView
        environmentId={EnvironmentId.make("remote")}
        projectId={base.project.projectId}
      />,
    );
    const inspect = async (run: { readonly number: number; readonly change: string }) => {
      await userEvent.click(
        screen.getByRole("button", { name: `Run ${run.number} · ${run.change}` }),
      );
      return screen.getByRole("region", { name: `Run ${run.number} inspector` });
    };
    const inspector = await inspect(live);
    await expect.element(inspector.getByText("14s", { exact: true })).toBeVisible();
    vi.setSystemTime(now + 20_000);
    await expect.element(inspector.getByText("34s", { exact: true })).toBeVisible();
    await expect.element((await inspect(left)).getByText("11s", { exact: true })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Compare runs" }));
    await userEvent.click(
      screen.getByRole("button", { name: `Compare run ${right.number} · ${right.change}` }),
    );
    await expect
      .element(
        screen
          .getByRole("region", { name: "Run comparison" })
          .getByRole("row", { name: "Duration 11s 15s +4s", exact: true }),
      )
      .toBeVisible();
  });

  it("compares two selected runs and warns that an unfinished one proves nothing", async () => {
    const base = createInitialSeedSnapshots().find((s) => s.project.id === WORLD_MODEL_PROJECT_ID)!;
    const [first, second] = base.branches;
    const left = base.runs.find((run) => run.branchId === first!.id)!;
    const right = {
      ...base.runs.find((run) => run.branchId === second!.id)!,
      status: "failed" as const,
      integrity: "rejected" as const,
    };
    setup({
      ...base,
      branches: base.branches.map((branch) =>
        branch.id === first!.id || branch.id === second!.id
          ? { ...branch, spec: { ...branch.spec!, metric: "loss", higherIsBetter: false } }
          : branch,
      ),
      runs: [left, right],
    });
    mockState.compareRuns.mockResolvedValue({
      researchProjectId: base.project.id,
      baseRunId: left.id,
      targetRunId: right.id,
      compatibility: { status: "incompatible", reasons: ["different-eval-lock"] },
      metricDeltas: [
        { name: "tokens", split: "holdout", base: 100, target: 400, delta: 300 },
        { name: "loss", split: "holdout", base: 2, target: 1.5, delta: -0.5 },
      ],
      parameterDiffs: [
        { name: "horizon", kind: "changed", base: 16, target: 32 },
        { name: "curriculum", kind: "added", target: { warmup: 2 } },
      ],
      resourceDeltas: { gpuHours: 1.5, computeUsd: null, durationMs: null },
      diff: "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n---x\n+horizon = 32\n",
      diffTruncated: true,
    });
    const environmentId = EnvironmentId.make("remote");
    await using _viewport = await useViewport();
    await using screen = await render(
      <ProjectExperimentLogView environmentId={environmentId} projectId={base.project.projectId} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Compare runs" }));
    for (const run of [left, right])
      await userEvent.click(
        screen.getByRole("button", { name: `Compare run ${run.number} · ${run.change}` }),
      );
    const panel = screen.getByRole("region", { name: "Run comparison" });
    await expect.element(panel.getByText("Incompatible")).toBeVisible();
    expect(mockState.compareRuns).toHaveBeenCalledExactlyOnceWith(
      { researchProjectId: base.project.id, baseRunId: left.id, targetRunId: right.id },
      environmentId,
    );
    await expect
      .element(panel.getByRole("status"))
      .toMatchTextContent(/The locked evaluation file or its commit differs/);
    await expect.element(panel.getByRole("status")).toMatchTextContent(/do not support/);
    await expect.element(panel.getByText("Failed", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("rejected", { exact: true })).toBeVisible();
    // A lower loss is an improvement; a metric no plan ranks is neither better nor worse.
    await expect.element(panel.getByText("-0.5000")).toHaveClass(/text-success-foreground/);
    await expect.element(panel.getByText("+300.0")).toHaveClass(/text-muted-foreground/);
    await expect.element(panel.getByText('{"warmup":2}')).toBeVisible();
    await expect.element(panel.getByText("Truncated")).toBeVisible();
    await expect.element(panel.getByText("---x")).toHaveClass(/text-diff-deletion-foreground/);

    await userEvent.click(panel.getByRole("button", { name: "Swap base and target runs" }));
    expect(mockState.compareRuns.mock.lastCall?.[0]).toMatchObject({
      baseRunId: right.id,
      targetRunId: left.id,
    });
  });

  it("offers a refresh only when the project is known to be newer than its report", async () => {
    const base = createInitialSeedSnapshots()[0]!;
    setup({ ...base, revision: 8 });
    mockState.reportRevision = 7;
    const environmentId = EnvironmentId.make("remote");
    const view = () => (
      <ReportView environmentId={environmentId} projectId={base.project.projectId} />
    );
    await using screen = await render(view());
    const notice = screen.getByRole("status");
    await expect.element(notice).toMatchTextContent(/Newer project activity has landed/);
    await userEvent.click(notice.getByRole("button", { name: "Refresh report" }));
    expect(mockState.refreshReport).toHaveBeenCalledExactlyOnceWith(environmentId, base.project.id);
    for (const revision of [8, undefined]) {
      mockState.reportRevision = revision;
      await screen.rerender(view());
      await expect.element(notice).not.toBeInTheDocument();
    }
  });
});
