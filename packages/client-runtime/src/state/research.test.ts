import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BranchId,
  GateId,
  ResearchProjectId,
  ResearchRunId,
  type Gate,
  type ResearchActivity,
  type ResearchBranch,
  type Run,
} from "@t3tools/contracts/research";
import {
  RESEARCH_ARTIFACT_MAX_BYTES,
  batchResearchThreads,
  canApproveResearchFinding,
  computeHoldOptions,
  researchThreadState,
  latestResearchMetricsBySplit,
  researchArtifactPreview,
  researchBudgetRequest,
  researchMetricDelta,
  researchRunBaseline,
  toggleResearchOption,
} from "./research.ts";

const activity = {
  researchProjectId: ResearchProjectId.make("research/project"),
  threadId: ThreadId.make("thread"),
  branchId: BranchId.make("branch"),
  status: "done",
} satisfies ResearchActivity["threads"][number];

describe("mobile research decisions", () => {
  it("projects open gates before node or branch status", () => {
    const gateId = GateId.make("gate");
    expect(researchThreadState({ ...activity, status: "running" })).toBe("running");
    expect(researchThreadState({ ...activity, status: "failed" })).toBe("failed");
    expect(researchThreadState({ ...activity, status: "pruned" })).toBe("stopped");
    expect(researchThreadState({ ...activity, status: "failed", gateId })).toBe("question");
    expect(researchThreadState({ ...activity, gateId, gateKind: "budget" })).toBe("question");
    expect(researchThreadState({ ...activity, status: "waiting-question" })).toBe("question");
    expect(researchThreadState({ ...activity, gateKind: "claims" })).toBe("ready-review");
  });

  it("replaces a single choice and toggles a multi-select ballot", () => {
    const ballot = { multiSelect: true, selectionLimit: 2 };
    expect(toggleResearchOption(["one"], "two", { multiSelect: false })).toEqual(["two"]);
    expect(toggleResearchOption(["one"], "two", ballot)).toEqual(["one", "two"]);
    expect(toggleResearchOption(["one", "two"], "three", ballot)).toEqual(["one", "two"]);
    expect(toggleResearchOption(["one", "two"], "one", ballot)).toEqual(["two"]);
  });

  it("maps compute hold actions to the existing gate answer IDs", () => {
    const options = [
      { id: "proceed", label: "Run", recommended: true },
      { id: "stop", label: "Cancel", recommended: false },
    ];
    expect(computeHoldOptions({ options })).toEqual({ approve: options[0], cancel: options[1] });
  });

  it("reads what it can of a budget request and never returns its JSON as a note", () => {
    const researchProjectId = ResearchProjectId.make("project");
    const branch: ResearchBranch = {
      id: BranchId.make("branch"),
      researchProjectId,
      label: "B",
      title: "Search",
      kind: "experiment",
      status: "running",
      rung: "toy",
      budgetGpuHours: 4,
      spentGpuHours: 0,
    };
    const run: Run = {
      id: ResearchRunId.make("run"),
      researchProjectId,
      branchId: branch.id,
      number: 1,
      change: "Deeper search",
      status: "queued",
      verdict: "pending",
      integrity: "unchecked",
      checks: [],
      trackerUrls: [],
      gpuHours: 0,
      llmUsd: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const snapshot = { nodes: [], branches: [branch], runs: [run] };
    const request = (body: string, gate: Partial<Gate> = {}) =>
      researchBudgetRequest(
        {
          id: GateId.make("gate"),
          researchProjectId,
          kind: "budget",
          title: "Approve experiment",
          body,
          options: [],
          multiSelect: false,
          status: "open",
          createdAt: "2026-01-01T00:00:00.000Z",
          ...gate,
        },
        snapshot,
      );
    const budgetRequest = { seed: 7, gpuHours: 2, maximumUsd: 4 };

    // Only the run says which branch this is.
    expect(request('{"seed":null,"change":5,"spec":[]}', { budgetRequest, runId: run.id })).toEqual(
      { ...budgetRequest, branch, change: run.change, note: undefined },
    );
    expect(request('{"seed":"7","change":"Wider","maximumUsd":null,"gpuHours":3}')).toEqual({
      branch: undefined,
      seed: undefined,
      change: "Wider",
      gpuHours: 3,
      maximumUsd: undefined,
      note: undefined,
    });
    const unreadable = { gpuHours: undefined, maximumUsd: undefined, note: undefined };
    expect(request('{"seed":7,"gpuHours":null,"maximumUsd":"unknown"}')).toEqual({
      ...unreadable,
      branch: undefined,
      seed: 7,
      change: undefined,
    });
    expect(request('{"gpuHours":null}', { runId: run.id })).toEqual({
      ...unreadable,
      branch,
      seed: undefined,
      change: run.change,
    });
    expect(request("Two more seeds", { budgetRequest })?.note).toBe("Two more seeds");
    expect(request("Approve four GPU-hours?")).toBeUndefined();
  });

  it("requires terminal checked evidence before a claim can be approved", () => {
    const id = ResearchRunId.make("run");
    const evidence = { id, status: "finished", integrity: "preliminary" } as const;
    expect(canApproveResearchFinding([id], [evidence])).toBe(true);
    expect(canApproveResearchFinding([id], [])).toBe(false);
    expect(canApproveResearchFinding([id], [{ ...evidence, status: "failed" }])).toBe(false);
  });

  it("batches activity by environment within the wire limit", () => {
    const environmentId = EnvironmentId.make("main");
    const other = EnvironmentId.make("remote");
    const threads = Array.from({ length: 101 }, (_, i) => ({
      environmentId,
      id: ThreadId.make(String(i)),
    }));
    const batches = batchResearchThreads([
      ...threads,
      { environmentId, id: ThreadId.make("0") },
      { environmentId: other, id: ThreadId.make("0") },
    ]);
    expect(batches.map((batch) => [batch.environmentId, batch.input.threadIds.length])).toEqual([
      [environmentId, 100],
      [environmentId, 1],
      [other, 1],
    ]);
  });
});

describe("research run evidence", () => {
  it("offers a preview only for artifacts the server will read", () => {
    const artifact = (filename: string, contentType: string, sizeBytes = 1) =>
      researchArtifactPreview({ filename, contentType, sizeBytes });
    const limit = RESEARCH_ARTIFACT_MAX_BYTES;
    expect(artifact("loss.png", "image/png", limit)).toBe("image");
    expect(artifact("loss.png", "image/png", limit + 1)).toBe("too-large");
    expect(artifact("model.pt", "application/octet-stream", limit + 1)).toBe("too-large");
    expect(artifact("scores.json", "application/json")).toBe("text");
    expect(artifact("sweep.ipynb", "application/octet-stream")).toBe("file");
    // Never inline: the server refuses to label markup with a type a browser would render.
    expect(artifact("page.html", "application/octet-stream")).toBe("none");
    expect(artifact("page.html", "text/html; charset=utf-8")).toBe("none");
    expect(artifact("plot.svg", "image/svg+xml")).toBe("none");
  });

  it("keeps the latest step of each metric and split, held-out splits first", () => {
    const runId = ResearchRunId.make("run");
    const row = (split: "train" | "holdout", step: number, value: number) => ({
      runId,
      name: "loss",
      split,
      step,
      value,
    });
    expect(
      latestResearchMetricsBySplit([
        row("train", 2, 0.4),
        row("train", 1, 0.9),
        row("holdout", 2, 0.5),
      ]),
    ).toEqual([
      { split: "holdout", metrics: [row("holdout", 2, 0.5)] },
      { split: "train", metrics: [row("train", 2, 0.4)] },
    ]);
  });

  it("pairs a run with its last baseline step, whatever order the rows arrived in", () => {
    const runId = ResearchRunId.make("run");
    const row = (
      step: number | undefined,
      value: number,
      split: "train" | "holdout" = "holdout",
    ) => ({
      runId,
      name: "baseline",
      split,
      value,
      ...(step === undefined ? {} : { step }),
    });
    const spec = { baseline: 0.5 };
    expect(
      researchRunBaseline(
        [row(300, 0.7), row(100, 0.6), row(undefined, 0.1), row(900, 0.9, "train")],
        spec,
      ),
    ).toEqual({ value: 0.7, source: "measured" });
    expect(researchRunBaseline([row(900, 0.9, "train")], spec)).toEqual({
      value: 0.5,
      source: "planned",
    });
    expect(researchRunBaseline([], {})).toBeUndefined();
  });

  it("reports no difference against a value that is not finite", () => {
    expect(researchMetricDelta(3, 1)).toBe(2);
    expect(researchMetricDelta(Infinity, 1)).toBeUndefined();
    expect(researchMetricDelta(1, NaN)).toBeUndefined();
    expect(researchMetricDelta(undefined, 1)).toBeUndefined();
  });
});
