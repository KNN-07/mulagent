import { ThreadId, EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  BranchId,
  FindingId,
  GateId,
  ResearchProjectId,
  type ResearchProject,
} from "@t3tools/contracts/research";
import { describe, expect, it, vi, type Mock } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import type { ResearchWorkspaceSnapshot } from "./client";
import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { BranchWorkspaceView } from "./BranchWorkspaceView";
import { ProjectExperimentLogView } from "./ExperimentLogView";
import { GateReviewView } from "./GateReviewView";
import { LineageView } from "./LineageView";
import { MockResearchClient } from "./mockClient";
import { NewResearchProjectDialog } from "./NewResearchProjectDialog";
import { ProjectFilesView } from "./ProjectFilesView";
import { ProjectMapView } from "./ProjectMapView";
import { ProjectOverviewView } from "./ProjectOverviewView";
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
  fetchRunArtifact: Mock<(typeof import("./artifactFiles"))["fetchRunArtifact"]>;
  downloadRunArtifact: Mock<(typeof import("./artifactFiles"))["downloadRunArtifact"]>;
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
  fetchRunArtifact: vi.fn(),
  downloadRunArtifact: vi.fn(),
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

vi.mock("~/state/entities", () => ({
  useProject: () => ({ title: "World models", workspaceRoot: "/project" }),
  useQuietThreadShell: (ref: ScopedThreadRef | null) =>
    ref?.environmentId === "remote" && ref.threadId === "experiment"
      ? { title: "Experiment chat" }
      : null,
  useProjects: () => [],
  useThreadShellsForProjectRefs: () => [],
}));

vi.mock("~/components/files/FileBrowserPanel", () => ({
  default: ({ cwd, onOpenFile }: { cwd: string; onOpenFile: (path: string) => void }) => (
    <button type="button" onClick={() => onOpenFile("src/experiment.py")}>
      {cwd}
    </button>
  ),
}));

vi.mock(import("./artifactFiles"), () => ({
  fetchRunArtifact: (...args) => mockState.fetchRunArtifact(...args),
  downloadRunArtifact: (...args) => mockState.downloadRunArtifact(...args),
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

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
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
  mockState.fetchRunArtifact = vi.fn();
  mockState.downloadRunArtifact = vi.fn().mockResolvedValue(undefined);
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
      await using _viewport = await useDesktopViewport();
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
    await using _viewport = await useDesktopViewport();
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
    await using _viewport = await useDesktopViewport();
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
    await using _viewport = await useDesktopViewport();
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
    mockState.fetchRunArtifact.mockImplementation(
      async ({ artifact }: { artifact: typeof table }) =>
        artifact.id === "f"
          ? { blob: png, truncated: false }
          : artifact.id === "n"
            ? { blob: new Blob(["![x](https://evil.example/x.png)"]), truncated: false }
            : { blob: new Blob(["seed,score\n0,0.77"]), truncated: true },
    );
    using created = vi.spyOn(URL, "createObjectURL");
    using revoked = vi.spyOn(URL, "revokeObjectURL");
    const environmentId = EnvironmentId.make("remote");
    await using _viewport = await useDesktopViewport();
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
    expect(
      mockState.fetchRunArtifact.mock.calls.map(([request]) => request.artifact.filename),
    ).toEqual(["loss.png", "scores.csv"]);
    // An experiment's Markdown must not reach the network, so it shows as source.
    await userEvent.click(inspector.getByRole("button", { name: "Preview notes.md" }));
    await expect.element(inspector.getByText("![x](https://evil.example/x.png)")).toBeVisible();

    await userEvent.click(inspector.getByRole("button", { name: "Metrics and checks" }));
    expect(revoked.mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining(created.mock.results.map((result) => result.value)),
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
    await userEvent.click(dialog.getByRole("combobox", { name: "Workflow preset" }));
    await userEvent.click(page.getByRole("option", { name: /reproduce.yaml/ }));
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
    await userEvent.click(dialog.getByRole("combobox", { name: "Workflow preset" }));
    await userEvent.click(page.getByRole("option", { name: "Describe your own" }));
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
});
