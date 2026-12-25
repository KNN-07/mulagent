import { gainMetricRefs } from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import { createInitialSeedSnapshots } from "./fixtures/mockSeedData";
import { offlineReport, researchEvidence } from "./reportExport";
import { researchManuscript } from "@t3tools/research-report";

describe("research downloads", () => {
  it("preserves evidence and failed runs without exporting private workspace data or drafts", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const branch = snapshot.branches.find((candidate) => candidate.spec)!;
    const run = snapshot.runs[0]!;
    const finding = snapshot.findings[0]!;
    const exported = researchEvidence(
      {
        ...snapshot,
        workflowYaml: "private instructions",
        messages: [{ id: "1", body: "private message", createdAt: run.createdAt }],
        stageArtifacts: [
          { nodeId: snapshot.nodes[0]!.id, kind: "log", output: "private log" },
          {
            nodeId: snapshot.nodes[0]!.id,
            kind: "survey",
            output: {
              taxonomy: [],
              openProblems: [{ claim: "Evidence gap", paperIds: ["paper"] }],
              baselines: [],
              notes: "private working notes",
            },
          },
        ],
        branches: [
          {
            ...branch,
            spec: {
              ...branch.spec!,
              specHash: "frozen",
              command: "train --token=private",
              lockedEval: { path: "/private/eval.py", commit: "pinned" },
            },
          },
        ],
        runs: [
          {
            ...run,
            sourceCommit: "archived",
            specHash: "previous",
            trackerUrls: [{ sink: "mlflow", url: "https://tracker.invalid/?token=private" }],
          },
          ...snapshot.runs.slice(1),
        ],
        findings: [
          { ...finding, status: "draft", claim: "private draft" },
          { ...finding, status: "approved" },
        ],
      },
      run.createdAt,
    );
    expect(exported.branches[0]?.spec).toMatchObject({
      specHash: "frozen",
      evaluationCommit: "pinned",
    });
    expect(exported.runs[0]).toMatchObject({ sourceCommit: "archived", specHash: "previous" });
    expect(exported.runs.map(({ id }) => id)).toEqual(snapshot.runs.map(({ id }) => id));
    expect(exported.runs.some((row) => row.status === "failed")).toBe(true);
    expect(exported.findings.map((row) => row.evidenceRunIds)).toEqual([finding.evidenceRunIds]);
    expect(exported.metrics).toEqual(snapshot.metrics);
    expect(exported.survey?.openProblems[0]?.paperIds).toEqual(["paper"]);
    expect(JSON.stringify(exported)).not.toContain("private");
  });

  it("keeps report markup inside the sandbox even if a remote report contains a frame terminator", () => {
    const report = offlineReport('<head></head><p>&lt;</p>"></iframe><script>bad()</script>');
    expect(report).toContain('sandbox=""');
    expect(report).toContain("about:srcdoc");
    expect(report).toContain("&amp;lt;");
    expect(report).not.toContain("<script>");
    expect(report.match(/<\/iframe>/g)).toHaveLength(1);
  });

  it("links approved measurements to the run table and treats project text and citations as data", () => {
    const snapshot = createInitialSeedSnapshots()[0]!;
    const run = snapshot.runs[0]!;
    const ids = snapshot.runs.slice(0, 3).map((row) => row.id);
    const finding = {
      ...snapshot.findings[0]!,
      evidenceRunIds: ids,
      claim: `Score {{metric:${run.id}:f_1}} against {{metric:${snapshot.runs[4]!.id}:f_1}}`,
      caveats: ["Only 5% of A&B."],
      status: "approved" as const,
      preliminary: false,
      ciMetricRefs: gainMetricRefs(run.id),
    };
    const source = {
      ...snapshot,
      project: { ...snapshot.project, goal: "What about }\\input{local-file}?" },
      runs: [
        {
          ...run,
          integrity: "trusted" as const,
          gainInterval: { lower: 0.11, upper: 0.13, effect: 0.12, seeds: [1, 2, 3], runIds: ids },
        },
        ...snapshot.runs.slice(1),
      ],
      metrics: [
        { runId: run.id, name: "f_1", value: 0.42 },
        { runId: snapshot.runs[4]!.id, name: "f_1", value: 0.99 },
      ],
      findings: [finding, { ...finding, status: "rejected" as const, claim: "Withdrawn finding" }],
      literature: [{ id: "a", title: "Study_a", authors: ["A & B"], bibtex: "raw bibtex" }],
    };
    const content = researchManuscript(source);
    expect(content).toContain("\\hyperlink{run1}{0.42}");
    expect(content).toContain("\\hypertarget{run1}");
    expect(content).toContain("95\\% CI [0.11, 0.13]");
    expect(content).toContain("Only 5\\% of A\\&B.");
    expect(content).toContain("A \\& B. Study\\_a");
    expect(content).toContain("[unverified metric]");
    expect(content).not.toMatch(/Withdrawn finding|0\.99|raw bibtex|\\input\{|Preliminary/);
    const preliminary = researchManuscript({ ...source, runs: snapshot.runs });
    expect(preliminary).toContain("Preliminary");
    expect(preliminary).not.toContain("Mean paired gain");
  });
});
