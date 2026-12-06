import { describe, expect, it } from "vite-plus/test";

import { computeWorkflowLineDiff } from "./workflowDiff.logic";

const kinds = (before: string, after: string) =>
  computeWorkflowLineDiff(before, after).lines.map((line) => `${line.kind[0]} ${line.text}`);

describe("computeWorkflowLineDiff", () => {
  it("marks inserted, removed, and changed lines between shared context", () => {
    expect(
      kinds(
        "name: flow\nnodes:\n  plan: { agent: planner }\n  report: { agent: writer }\n",
        "name: flow\nnodes:\n  plan: { agent: planner }\n  review: { agent: critic }\n  report: { agent: writer, needs: [review] }\n",
      ),
    ).toEqual([
      "c name: flow",
      "c nodes:",
      "c   plan: { agent: planner }",
      "r   report: { agent: writer }",
      "a   review: { agent: critic }",
      "a   report: { agent: writer, needs: [review] }",
    ]);
  });

  it("ignores CRLF and trailing newline differences", () => {
    expect(computeWorkflowLineDiff("a\r\nb\r\n", "a\nb")).toMatchObject({ added: 0, removed: 0 });
  });

  it("keeps large documents bounded while still diffing the changed region", () => {
    const body = Array.from({ length: 2000 }, (_, index) => `  step${index}: { agent: scout }`);
    const before = ["name: big", "nodes:", ...body].join("\n");
    const after = [
      "name: big",
      "nodes:",
      ...body.slice(0, 1000),
      "  extra: {}",
      ...body.slice(1000),
    ].join("\n");
    const diff = computeWorkflowLineDiff(before, after);
    expect(diff).toMatchObject({ added: 1, removed: 0 });
    expect(diff.lines).toHaveLength(2003);
  });
});
