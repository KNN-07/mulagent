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
  batchResearchThreads,
  canApproveResearchFinding,
  computeHoldOptions,
  researchThreadState,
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
