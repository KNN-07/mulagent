import { EnvironmentId, ResearchProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { MockResearchClient } from "./mockClient";
import { classifyResearchError, normalizeActivityQuery } from "./researchStore";

describe("mockClient & researchStore logic", () => {
  it("links the seeded report's primary metric to the ledger run", async () => {
    const html = await new MockResearchClient().getReportHtml(WORLD_MODEL_PROJECT_ID);
    expect(html).toContain('data-run-id="run-a-15" data-metric-name="success_h32">0.776</a>');
    expect(html).toContain('id="run-run-a-15"');
  });

  it("activates a dormant project once and rejects conflicting re-activation", async () => {
    const seeds = createInitialSeedSnapshots();
    const base = seeds[0]!;
    const dormantId = ResearchProjectId.make("dormant-proj");
    const client = new MockResearchClient([
      {
        ...base,
        project: { ...base.project, id: dormantId, goal: "" },
        nodes: [],
        branches: [],
        runs: [],
      },
    ]);
    const envId = EnvironmentId.make("env-a");

    await expect(client.activateProject(envId, dormantId, "   ")).rejects.toThrow();
    const activated = await client.activateProject(envId, dormantId, "Does memory scale?");
    expect(activated.goal).toBe("Does memory scale?");
    // Idempotent retry with the same goal succeeds.
    const retried = await client.activateProject(envId, dormantId, "Does memory scale?");
    expect(retried.goal).toBe("Does memory scale?");
    // Conflicting activation rejects clearly.
    await expect(client.activateProject(envId, dormantId, "Different question")).rejects.toThrow(
      /already started/i,
    );
  });

  it("returns bounded activity payloads for agents, loops, compute, and log views", async () => {
    const client = new MockResearchClient();
    const envId = EnvironmentId.make("env-a");
    const agentsView = await client.getActivity({ threadIds: [], view: "agents" }, envId);
    expect(agentsView.hourlyRuns?.length).toBe(24);
    expect(Array.isArray(agentsView.agents)).toBe(true);

    const loopsView = await client.getActivity({ threadIds: [], view: "loops" }, envId);
    expect(Array.isArray(loopsView.loops)).toBe(true);

    const computeView = await client.getActivity({ threadIds: [], view: "compute" }, envId);
    expect(Array.isArray(computeView.jobs)).toBe(true);

    const logView = await client.getActivity({ threadIds: [], view: "log" }, envId);
    expect(logView.recentRuns?.length ?? 0).toBeGreaterThan(0);
    expect(logView.recentRuns?.length ?? 0).toBeLessThanOrEqual(50);
  });

  it("normalizes activity queries to sorted deduplicated max-100 thread IDs and classifies errors", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      ThreadId.make(`thread-${String(120 - i).padStart(3, "0")}`),
    );
    const normalized = normalizeActivityQuery({ threadIds: [...many, many[0]!] });
    expect(normalized.threadIds.length).toBe(100);
    expect(normalized.threadIds[0]).toBe("thread-001");

    expect(classifyResearchError(new Error("Method not implemented"))).toBe("unsupported");
    expect(classifyResearchError(new Error("Forbidden: missing scope"))).toBe("denied");
    expect(classifyResearchError(new Error("Unknown research project: p1"))).toBe("missing");
    expect(classifyResearchError(new Error("Environment unavailable"))).toBe("disconnected");
  });

  it("supports mock spend settings, workflow generation, and guarded workflow updates", async () => {
    const client = new MockResearchClient();
    const envId = EnvironmentId.make("env-a");
    const initial = await client.getSnapshot(WORLD_MODEL_PROJECT_ID, envId);
    const savedGpuHours = initial.project.budget.gpuHours;

    const uncapped = await client.setSpendSettings(
      initial.project.projectId,
      { uncappedCompute: true },
      envId,
    );
    expect(uncapped.uncappedCompute).toBe(true);
    expect(uncapped.budget.gpuHours).toBe(savedGpuHours);

    const recapped = await client.setSpendSettings(
      initial.project.projectId,
      { uncappedCompute: false, gpuHours: 60, usd: 240 },
      envId,
    );
    expect(recapped.uncappedCompute).toBe(false);
    expect(recapped.budget.gpuHours).toBe(60);
    expect(recapped.budget.usd).toBe(240);

    const generated = await client.generateWorkflow({ prompt: "run lean proofs" }, envId);
    expect(generated.source).toContain("formalize:");

    const revised = await client.generateWorkflow(
      { prompt: "add an ablation audit step", currentSource: generated.source },
      envId,
    );
    expect(revised.source).not.toBe(generated.source);
    expect(revised.source).toContain("ablation:");

    await expect(client.updateWorkflow(WORLD_MODEL_PROJECT_ID, "not valid yaml")).rejects.toThrow(
      /name and nodes/i,
    );

    const revisedLive = await client.generateWorkflow(
      { prompt: "add a critic check", currentSource: initial.workflowYaml },
      envId,
    );
    await client.updateWorkflow(WORLD_MODEL_PROJECT_ID, revisedLive.source, envId);
    const afterUpdate = await client.getSnapshot(WORLD_MODEL_PROJECT_ID, envId);
    expect(afterUpdate.workflowYaml).toBe(revisedLive.source);
  });
});
