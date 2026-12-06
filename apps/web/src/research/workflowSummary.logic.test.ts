import { describe, expect, it } from "vite-plus/test";

import { computeWorkflowLineDiff, summarizeWorkflowYaml } from "./workflowSummary.logic";

describe("workflowSummary.logic", () => {
  it("parses mapping-style inline workflow YAML", () => {
    const yaml = [
      "name: research",
      "nodes:",
      "  search: { agent: scout, out: sources }",
      "  survey: { agent: surveyor, needs: [search], out: survey }",
      "  merge: { agent: analyst, needs: [analyze, prove], mode: join }",
    ].join("\n");

    expect(summarizeWorkflowYaml(yaml)).toEqual({
      name: "research",
      nodes: [
        { key: "search", agent: "scout", needs: [] },
        { key: "survey", agent: "surveyor", needs: ["search"] },
        { key: "merge", agent: "analyst", needs: ["analyze", "prove"], mode: "join" },
      ],
    });
  });

  it("parses block-style mapping and list-style fixture YAML", () => {
    const blockYaml = [
      "name: 'custom-flow'",
      "nodes:",
      "  plan:",
      "    agent: planner",
      "  prove:",
      "    agent: prover # Lean prover",
      "    gate: lean-statement",
      "    needs:",
      "      - plan",
    ].join("\n");

    expect(summarizeWorkflowYaml(blockYaml)).toEqual({
      name: "custom-flow",
      nodes: [
        { key: "plan", agent: "planner", needs: [] },
        { key: "prove", agent: "prover", gate: "lean-statement", needs: ["plan"] },
      ],
    });

    const listYaml = [
      "name: legacy",
      "version: 1",
      "nodes:",
      "  - key: survey",
      "    agent: surveyor",
      "  - key: ideas",
      "    agent: ideator",
      "    needs: [survey]",
    ].join("\n");

    expect(summarizeWorkflowYaml(listYaml)).toEqual({
      name: "legacy",
      nodes: [
        { key: "survey", agent: "surveyor", needs: [] },
        { key: "ideas", agent: "ideator", needs: ["survey"] },
      ],
    });
  });

  it("returns null for empty or node-less YAML", () => {
    expect(summarizeWorkflowYaml("")).toBeNull();
    expect(summarizeWorkflowYaml("name: empty\nnodes:\n")).toBeNull();
  });

  it("computes line-level workflow diffs", () => {
    const before = "name: flow\nnodes:\n  plan: { agent: planner }\n";
    const after =
      "name: flow\nnodes:\n  plan: { agent: planner }\n  review: { agent: critic, needs: [plan] }\n";
    const diff = computeWorkflowLineDiff(before, after);
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(0);
    expect(diff.lines.at(-1)).toEqual({
      id: "a:4",
      kind: "added",
      text: "  review: { agent: critic, needs: [plan] }",
    });
  });
});
