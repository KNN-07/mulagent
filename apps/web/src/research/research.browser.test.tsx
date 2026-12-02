import {
  BranchId,
  ThreadId,
  EnvironmentId,
  ProjectId,
  ResearchProjectId,
  type ResearchProject,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import type { ResearchWorkspaceSnapshot } from "./client";
import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { BranchWorkspaceView } from "./BranchWorkspaceView";
import { GateReviewView } from "./GateReviewView";
import { LineageView } from "./LineageView";
import { ProjectMapView } from "./ProjectMapView";
import { ProjectOverviewView } from "./ProjectOverviewView";

const mockState: {
  snapshot: ResearchWorkspaceSnapshot | null;
  projects: ReadonlyArray<ResearchProject>;
  canOperate: boolean;
  activateProject: ReturnType<typeof vi.fn>;
  answerGate: ReturnType<typeof vi.fn>;
  skipGate: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
  setKillRule: ReturnType<typeof vi.fn>;
  setCodeRelease: ReturnType<typeof vi.fn>;
} = {
  snapshot: null,
  projects: [],
  canOperate: true,
  activateProject: vi.fn(),
  answerGate: vi.fn(),
  skipGate: vi.fn(),
  postMessage: vi.fn(),
  setKillRule: vi.fn(),
  setCodeRelease: vi.fn(),
};

vi.mock("./researchStore", () => ({
  getResearchClient: () => ({
    activateProject: mockState.activateProject,
    answerGate: mockState.answerGate,
    skipGate: mockState.skipGate,
    postMessage: mockState.postMessage,
    setKillRule: mockState.setKillRule,
    setCodeRelease: mockState.setCodeRelease,
  }),
  reportMutationError: vi.fn(),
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
    stale: false,
  }),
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

vi.mock("~/components/files/projectFilesQueryState", () => ({
  useProjectFileQuery: (
    _environmentId: EnvironmentId,
    cwd: string,
    relativePath: string | null,
    enabled: boolean,
  ) => ({
    data: enabled ? { contents: `${cwd}/${relativePath}` } : null,
  }),
}));

function setup(snapshot: ResearchWorkspaceSnapshot) {
  mockState.snapshot = snapshot;
  mockState.projects = [snapshot.project];
  mockState.canOperate = true;
  mockState.activateProject = vi.fn().mockResolvedValue(snapshot.project);
  mockState.answerGate = vi.fn().mockResolvedValue({});
  mockState.skipGate = vi.fn().mockResolvedValue({});
  mockState.postMessage = vi.fn().mockResolvedValue(undefined);
  mockState.setKillRule = vi.fn().mockResolvedValue(undefined);
  mockState.setCodeRelease = vi.fn().mockResolvedValue(undefined);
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
    );
  });

  it("links the overview to all project threads", async () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    setup(snapshot);
    const environmentId = EnvironmentId.make("remote");
    await using screen = await render(
      <ProjectOverviewView environmentId={environmentId} projectId={snapshot.project.projectId} />,
    );
    await expect
      .element(screen.getByRole("link", { name: "Project threads" }))
      .toHaveAttribute(
        "href",
        `/research/env/remote/projects/${snapshot.project.projectId}/threads`,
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
    const environmentId = EnvironmentId.make("remote");
    await using screen = await render(
      <BranchWorkspaceView
        environmentId={environmentId}
        projectId={base.project.projectId}
        branchId={branch.id}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "/branch-worktree" }));
    await expect.element(screen.getByText("/branch-worktree/src/experiment.py")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Close src/experiment.py" }));
    await expect
      .element(screen.getByText("/branch-worktree/src/experiment.py"))
      .not.toBeInTheDocument();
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
});
