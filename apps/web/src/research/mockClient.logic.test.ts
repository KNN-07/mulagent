import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ResearchProjectId, ResearchRunId } from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots, WORLD_MODEL_PROJECT_ID } from "./fixtures/mockSeedData";
import { normalizeResearchSnapshot } from "./rpcClient";
import { MockResearchClient } from "./mockClient";
import { classifyResearchError, normalizeActivityQuery } from "./researchStore";

describe("mockClient & researchStore logic", () => {
  it("maps a running trial to its frozen trial limit and keeps unbounded experiments unnumbered", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const run = snapshot.runs.find((r) => r.jobId === "job-a-16")!;
    const job = snapshot.jobs.find((j) => j.id === run.jobId)!;
    const branch = snapshot.branches.find((b) => b.id === run.branchId)!;
    const telemetry = (trialLimit?: number, kind = branch.kind) =>
      normalizeResearchSnapshot({
        ...snapshot,
        jobs: [{ ...job, step: 42 }],
        branches: [{ ...branch, kind, spec: { ...branch.spec!, trialLimit } }],
      }).branchLiveTelemetry[run.branchId];
    expect(telemetry(24)).toMatchObject({ runIndex: 16, totalBudgetRuns: 24 });
    expect(telemetry()?.totalBudgetRuns).toBeUndefined();
    expect(telemetry(undefined, "hillclimb")?.totalBudgetRuns).toBe(12);
  });

  it("links the seeded report's primary metric to the ledger run", async () => {
    const html = await new MockResearchClient().getReportHtml(WORLD_MODEL_PROJECT_ID);
    expect(html).toContain('data-run-id="run-a-15" data-metric-name="success_h32">77.6%</a>');
    expect(html).toContain('id="run-run-a-15"');
  });

  it("scopes artifact bytes to the run that owns the manifest", async () => {
    const client = new MockResearchClient();
    const researchProjectId = WORLD_MODEL_PROJECT_ID;
    const runId = ResearchRunId.make("run-a-15");
    const { artifacts } = await client.getRunDetail(researchProjectId, runId);
    const request = { researchProjectId, runId, artifactId: artifacts[0]!.id, preview: true };
    const preview = await client.fetchArtifact(request);
    expect(new TextDecoder().decode(preview.bytes)).toContain("success_h32");
    expect(
      await client.fetchArtifact({ ...request, runId: ResearchRunId.make("run-a-16") }),
    ).toMatchObject({
      status: 404,
      bytes: new Uint8Array(),
    });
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
});
