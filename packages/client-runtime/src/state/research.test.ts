import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BranchId,
  GateId,
  ResearchProjectId,
  ResearchRunId,
  type ResearchActivity,
} from "@t3tools/contracts/research";
import {
  RESEARCH_ARTIFACT_MAX_BYTES,
  batchResearchThreads,
  canApproveResearchFinding,
  computeHoldOptions,
  researchThreadState,
  latestResearchMetricsBySplit,
  researchArtifactPreview,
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
});
