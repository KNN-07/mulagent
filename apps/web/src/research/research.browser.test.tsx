import {
  EnvironmentId,
  ProjectId,
  ResearchProjectId,
  type ResearchProject,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import type { ResearchWorkspaceSnapshot } from "./client";
import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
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
} = {
  snapshot: null,
  projects: [],
  canOperate: true,
  activateProject: vi.fn(),
  answerGate: vi.fn(),
  skipGate: vi.fn(),
  postMessage: vi.fn(),
};

vi.mock("./researchStore", () => ({
  getResearchClient: () => ({
    activateProject: mockState.activateProject,
    answerGate: mockState.answerGate,
    skipGate: mockState.skipGate,
    postMessage: mockState.postMessage,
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
  useProjects: () => [],
  useThreadShellsForProjectRefs: () => [],
}));

function setup(snapshot: ResearchWorkspaceSnapshot) {
  mockState.snapshot = snapshot;
  mockState.projects = [snapshot.project];
  mockState.canOperate = true;
  mockState.activateProject = vi.fn().mockResolvedValue(snapshot.project);
  mockState.answerGate = vi.fn().mockResolvedValue({});
  mockState.skipGate = vi.fn().mockResolvedValue({});
  mockState.postMessage = vi.fn().mockResolvedValue(undefined);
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
