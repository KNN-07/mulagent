import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResearchActivity } from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import { createSeedBackends } from "./fixtures/mockSeedData";
import { computeFleetMetrics, groupFleetSessions } from "./fleet.logic";

describe("fleet summaries", () => {
  it("groups the bounded activity rows by lifecycle state", () => {
    const projectId = ProjectId.make("project");
    const rows = [
      { id: "one", projectId, title: "Question", group: "waiting-question" },
      { id: "two", projectId, title: "Claim", group: "ready-review" },
      { id: "three", projectId, title: "Experiment", group: "running" },
      { id: "four", projectId, title: "Survey", group: "done" },
    ] as const satisfies NonNullable<ResearchActivity["fleet"]>["sessions"];
    expect(groupFleetSessions(rows)).toEqual({
      "waiting-question": [rows[0]],
      "ready-review": [rows[1]],
      running: [rows[2]],
      done: [rows[3]],
    });
  });

  it("adds recorded and estimated compute spend to LLM spend", () => {
    const backends = createSeedBackends();
    const backend = backends.find((row) => row.kind === "slurm")!;
    const metrics = computeFleetMetrics(
      {
        sessions: [],
        runs: 6,
        gpusInUse: 4,
        firstRunAt: "2026-01-01T00:00:00.000Z",
        computeUsd: 5,
        llmUsd: 4,
        unpricedGpuHours: [{ backendId: backend.id, gpuHours: 2 }],
      },
      backends,
      Date.parse("2026-01-01T02:00:00Z"),
    );
    expect(metrics).toEqual({
      experimentsPerHour: 3,
      totalGpusInUse: 6,
      totalGpusCapacity: 13,
      spendTodayUsd: 9 + 2 * backend.usdPerGpuHour,
    });
  });
});
