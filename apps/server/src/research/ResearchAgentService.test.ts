import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BranchId,
  FindingId,
  GateId,
  gainMetricRefs,
  JobId,
  ResearchProjectId,
  ResearchRunId,
  WorkflowNodeId,
  type Finding,
  type ResearchProject,
  type Run,
} from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Agent from "./ResearchAgentService.ts";
import * as Compute from "./ResearchComputeService.ts";
import * as Ledger from "./ResearchLedgerService.ts";
import * as Report from "./ResearchReportService.ts";
import { directorBrief, directorQueue } from "./swarmDirector.ts";

const project = ResearchProjectId.make("test-project");
const branch = BranchId.make("test-branch");
const cited = ResearchRunId.make("cited-run");
const uncited = ResearchRunId.make("uncited-run");
const now = "2026-01-01T00:00:00.000Z";

const testProject: ResearchProject = {
  id: project,
  projectId: ProjectId.make("test"),
  title: "Test research",
  goal: "Reproduce a result",
  workflow: "research",
  approvalMode: "ask-risky",
  budget: { gpuHours: 0, usd: 0, llmUsdPerWeek: 0 },
  spent: { gpuHours: 0, usd: 0, llmUsd: 0 },
  createdAt: now,
  updatedAt: now,
};
const run: Run = {
  id: cited,
  researchProjectId: project,
  branchId: branch,
  number: 1,
  change: "use new baseline",
  status: "finished",
  integrity: "preliminary",
  verdict: "keep",
  checks: [{ name: "stats", passed: false, detail: "one seed" }],
  gpuHours: 0,
  llmUsd: 0,
  trackerUrls: [],
  createdAt: now,
  endedAt: now,
};
const draft: Finding = {
  id: FindingId.make("first-finding"),
  researchProjectId: project,
  label: "Main finding",
  claim: "Observed {{metric:cited-run:accuracy}}.",
  evidenceRunIds: [cited],
  scope: "toy",
  status: "draft",
  critic: [],
  caveats: [],
  authorModelFamily: "openai",
};

const setup = Effect.gen(function* () {
  const { ledger, db } = yield* Ledger.ResearchLedgerService;
  ledger.putProject(testProject);
  ledger.putBranch({
    id: branch,
    researchProjectId: project,
    label: "Toy evaluation",
    title: "Evaluation",
    kind: "experiment",
    status: "done",
    rung: "toy",
    budgetGpuHours: 0,
    spentGpuHours: 0,
  });
  const spec = ledger.putSpec(
    project,
    branch,
    {
      hypothesis: "Improve baseline accuracy",
      metric: "accuracy",
      higherIsBetter: true,
      command: "python eval.py",
      resources: { hours: 1, gpus: 0 },
      editable: [],
      seeds: [1],
    },
    now,
  );
  ledger.putRun(run, spec.specHash);
  ledger.putRun({ ...run, id: uncited, number: 2 });
  ledger.addMetric({ runId: cited, name: "accuracy", value: 0.8, split: "holdout", step: 1 });
  ledger.addMetric({ runId: cited, name: "accuracy", value: 0.9, split: "holdout", step: 2 });
  ledger.addMetric({ runId: uncited, name: "accuracy", value: 0.99 });
  ledger.putFinding(draft);
  const installRole = (agent: "critic" | "writer" | "analyst", family: "openai" | "anthropic") => {
    const id = WorkflowNodeId.make(`${agent}-${family}`);
    const thread = ThreadId.make(id);
    ledger.putNode({
      id,
      researchProjectId: project,
      key: agent,
      kind: agent === "critic" ? "review" : agent === "analyst" ? "merge" : "report",
      agent,
      parentIds: [],
      status: "running",
      title: agent,
    });
    db.prepare("INSERT INTO research_sessions (node,project,thread,launched) VALUES(?,?,?,1)").run(
      id,
      project,
      thread,
    );
    db.prepare("INSERT INTO research_routes VALUES(?,?,?)").run(thread, family, "test-model");
    return thread;
  };
  return { db, ledger, spec, installRole };
});

const computeWithTestLogs = Layer.effect(
  Compute.ResearchComputeService,
  Effect.gen(function* () {
    const compute = yield* Compute.ResearchComputeService;
    return {
      ...compute,
      jobLogs: (_project: ResearchProjectId, id: ResearchRunId) =>
        Effect.succeed({ text: `raw output from ${id}`, truncated: false, live: false }),
    };
  }),
).pipe(Layer.provide(Compute.layer));

const layer = Layer.merge(Agent.layer, Report.layer).pipe(
  Layer.provide(computeWithTestLogs),
  Layer.provideMerge(Ledger.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.mock(ThreadManagementService)({}),
      ServerConfig.layerTest(".", { prefix: "research-review-test-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("limits draft tool defaults to the active role on an ask-risky project", () =>
  Effect.gen(function* () {
    const { ledger, installRole } = yield* setup;
    const { evidenceTool } = yield* Ledger.ResearchLedgerService;
    const analyst = installRole("analyst", "openai");
    const critic = installRole("critic", "anthropic");
    expect(evidenceTool(analyst)).toBe("research_log_finding");
    expect(evidenceTool(critic)).toBe("research_critique");
    expect(evidenceTool(installRole("writer", "openai"))).toBeUndefined();
    const node = ledger.snapshot(project).nodes.find((n) => n.agent === "analyst")!;
    ledger.putNode({ ...node, status: "done" });
    expect(evidenceTool(analyst)).toBeUndefined();
    ledger.putProject({ ...testProject, approvalMode: "ask-always" });
    expect(evidenceTool(critic)).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "distinguishes incomplete seed statistics from failed checks in director assignments",
  () =>
    Effect.gen(function* () {
      const { ledger } = yield* setup;
      ledger.putRun({
        ...run,
        id: uncited,
        number: 2,
        integrity: "rejected",
        checks: [{ name: "leakage", passed: false, detail: "overlap" }],
      });
      const snapshot = ledger.snapshot(project);
      const brief = directorBrief(snapshot, directorQueue(snapshot, new Set()));
      expect(JSON.parse(brief.split("\n").at(-1)!).results).toMatchObject([
        { id: cited, integrity: "preliminary", failedChecks: [] },
        { id: uncited, integrity: "rejected", failedChecks: ["leakage"] },
      ]);
    }).pipe(Effect.provide(layer)),
);

it.effect("binds a confirmed finding to the computed interval and renders it from the ledger", () =>
  Effect.gen(function* () {
    const { ledger, installRole } = yield* setup;
    const agent = yield* Agent.ResearchAgentService;
    const report = yield* Report.ResearchReportService;
    const analyst = installRole("analyst", "openai");
    const runIds = [cited, uncited, ResearchRunId.make("third-run")];
    const gainInterval = { lower: 0.11, upper: 0.13, effect: 0.12, seeds: [1, 2, 3], runIds };
    for (const [index, id] of runIds.entries()) {
      ledger.putRun({
        ...run,
        id,
        number: index + 1,
        seed: index + 1,
        integrity: "trusted",
        codeHash: "same-code",
        dataHash: "same-data",
        gainInterval,
      });
    }
    const refs = gainMetricRefs(cited);
    ledger.addMetric({ ...refs.lower, value: gainInterval.lower });
    ledger.addMetric({ ...refs.upper, value: gainInterval.upper });
    ledger.addMetric({ ...gainMetricRefs(uncited).lower, value: gainInterval.lower });
    const proposal = {
      label: "Accuracy",
      claim: "The treatment improves accuracy.",
      scope: "toy",
      caveats: [],
      preliminary: false,
      evidenceRunIds: runIds,
    };
    const raw = { runId: cited, name: "accuracy" };
    yield* Effect.flip(
      agent.finding(analyst, { ...proposal, ciMetricRefs: { lower: raw, upper: raw } }),
    );
    expect(
      yield* Effect.flip(agent.finding(analyst, { ...proposal, caveats: ["Only 3 seeds"] })),
    ).toMatchObject({ operation: expect.stringContaining("caveat") });
    const finding = yield* agent.finding(analyst, proposal);
    expect(finding.ciMetricRefs).toEqual(refs);
    ledger.putFinding({ ...finding, status: "approved" });
    expect(yield* report.html(project)).toContain("Mean gain 0.120 · 95% CI [0.110, 0.130]");
  }).pipe(Effect.provide(layer)),
);

it.effect("gives an independent critic only the cited finding's evidence", () =>
  Effect.gen(function* () {
    const { db, ledger, spec, installRole } = yield* setup;
    const agent = yield* Agent.ResearchAgentService;
    const critic = installRole("critic", "anthropic");
    const sameFamily = installRole("critic", "openai");
    const otherFinding = FindingId.make("other-finding");
    ledger.putFinding({
      ...draft,
      id: otherFinding,
      evidenceRunIds: [uncited],
      authorModelFamily: "anthropic",
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig;
    const jobId = JobId.make("checked-job");
    ledger.putRun({ ...run, jobId }, spec.specHash);
    const contents = '{"truth":[1,0],"predictions":[1,1],"baseline":[0,1],"other":"private"}';
    const artifact = {
      name: "predictions.json",
      path: "artifacts/" + "a".repeat(32) + "/predictions.json",
      type: "file",
      sizeBytes: contents.length,
      sha256: "ef603f03fee9195e8e0a131a86acb2fc615db04ff4d932a524cad76b34c48bcd",
    };
    const file = path.join(
      config.stateDir,
      "research-artifacts",
      jobId,
      ".mulagent-output",
      artifact.path,
    );
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, contents);
    db.prepare("INSERT INTO research_job_inputs (run,digest,artifacts) VALUES(?,?,?)").run(
      cited,
      "unused",
      JSON.stringify([artifact]),
    );

    expect(yield* agent.listFindingsToCritique(critic)).toEqual([draft.id]);
    const evidence = yield* agent.findingEvidence(critic, draft.id);
    expect(evidence).toMatchObject({
      finding: { id: draft.id },
      runs: [
        {
          run: { id: cited, integrity: "preliminary", checks: run.checks },
          spec,
          metrics: [
            { runId: cited, value: 0.8, step: 1 },
            { runId: cited, value: 0.9, step: 2 },
          ],
          logs: { text: `raw output from ${cited}`, truncated: false, live: false },
          artifacts: [artifact],
        },
      ],
    });
    expect(evidence.runs[0]?.predictionRows).toEqual({
      truth: [1, 0],
      predictions: [1, 1],
      baseline: [0, 1],
    });
    yield* fs.writeFileString(file, contents.replace("[1,1]", "[1,0]"));
    expect(
      (yield* agent.findingEvidence(critic, draft.id)).runs[0]?.predictionRows,
    ).toBeUndefined();
    expect((yield* Effect.result(agent.findingEvidence(sameFamily, draft.id)))._tag).toBe(
      "Failure",
    );
    expect((yield* Effect.result(agent.snapshot(critic)))._tag).toBe("Failure");
    const attacks = [
      {
        attack: "Missing seed",
        response: "Only one seed supports {{metric:cited-run:accuracy}}.",
        landed: true,
      },
    ];
    expect((yield* Effect.result(agent.critique(sameFamily, draft.id, attacks)))._tag).toBe(
      "Failure",
    );
    for (const response of ["Accuracy was 0.9", "Accuracy was {{metric:uncited-run:accuracy}}"]) {
      expect(
        yield* Effect.flip(
          agent.critique(critic, draft.id, [{ attack: "Leakage", response, landed: false }]),
        ),
      ).toMatchObject({ operation: expect.stringContaining("response") });
    }
    expect(ledger.snapshot(project).findings.find((f) => f.id === draft.id)?.status).toBe("draft");
    expect(yield* agent.critique(critic, draft.id, attacks)).toMatchObject({
      status: "critic-broken",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("passes the writer only approved findings and renders the narrative after review", () =>
  Effect.gen(function* () {
    const { db, ledger, installRole } = yield* setup;
    const report = yield* Report.ResearchReportService;
    const agent = yield* Agent.ResearchAgentService;
    const writer = installRole("writer", "openai");
    const rejected = { ...draft, id: FindingId.make("rejected"), claim: "Rejected claim" };
    ledger.putFinding({ ...rejected, status: "sent-back" });
    const gateId = GateId.make("review-gate");
    ledger.openGate({
      id: gateId,
      researchProjectId: project,
      kind: "claims",
      title: "Review",
      body: "Review claims",
      options: [],
      multiSelect: false,
      createdAt: now,
    });
    const narrative =
      "Writer observed {{metric:cited-run:accuracy}}. " +
      "See the ledger for details. ".repeat(160) +
      "Uncited result: 8.5.";
    expect(yield* report.isPublishable(project)).toBe(false);
    expect((yield* Effect.result(agent.snapshot(writer)))._tag).toBe("Failure");
    expect(yield* report.html(project, narrative)).not.toContain("Writer observed");
    expect(yield* agent.gateReview(project, gateId)).toMatchObject({
      claimReview: { pending: [draft, { id: rejected.id }], publishable: false },
    });

    ledger.putFinding({ ...draft, status: "approved" });
    ledger.putFinding({ ...rejected, status: "rejected" });
    expect(yield* report.isPublishable(project)).toBe(true);
    expect(yield* report.listApprovedClaims(project)).toEqual([{ ...draft, status: "approved" }]);
    expect(yield* agent.snapshot(writer)).toMatchObject({
      findings: [{ id: draft.id }],
      gates: [],
    });
    const node = ledger.snapshot(project).nodes.find((node) => node.agent === "writer")!;
    ledger.putNode({ ...node, status: "done", summary: narrative.slice(0, 4096) });
    db.prepare("INSERT INTO research_stage_artifacts VALUES(?,?,?,?)").run(
      project,
      node.id,
      "report",
      JSON.stringify({ narrative }),
    );
    const html = yield* report.html(project);
    expect(html).toMatch(/Writer observed <a [^>]*data-run-id="cited-run"[^>]*>90.0%<\/a>/);
    expect(html).not.toContain("Rejected claim");
    expect(html).toContain('role="alert">8.5 [untraced]</span>');
    expect(yield* report.auditProvenance(project)).toEqual({
      totalNumbers: 3,
      tracedNumbers: 2,
      tracedPercentage: (2 / 3) * 100,
      untracedNumbers: [{ text: "8.5", offset: narrative.indexOf("8.5"), source: "narrative" }],
    });
    const draftText =
      "0.9 [run:cited-run] vs 0.99 [run:cited-run], {{metric:other-project:accuracy}}, and −2e-3% [@paper2026].";
    expect(yield* report.auditProvenance(project, draftText)).toEqual({
      totalNumbers: 4,
      tracedNumbers: 1,
      tracedPercentage: 25,
      untracedNumbers: [
        { text: "0.99 [run:cited-run]", offset: draftText.indexOf("0.99"), source: "draft" },
        {
          text: "{{metric:other-project:accuracy}}",
          offset: draftText.indexOf("{{"),
          source: "draft",
        },
        { text: "−2e-3%", offset: draftText.indexOf("−"), source: "draft" },
      ],
    });
    expect(
      (yield* report.auditProvenance(project, "{{metric:cited-run:accuracy:holdout}}"))
        .tracedPercentage,
    ).toBe(100);
    expect(yield* agent.branchReview(project, branch)).toMatchObject([
      { branch: { id: branch }, runs: [{ id: cited }, { id: uncited }] },
    ]);
    expect(yield* agent.jobStatus(project, cited)).toMatchObject({ run: { id: cited } });
    expect(yield* report.trackerExport(project, "wandb")).toMatchObject([
      { runId: cited },
      { runId: uncited },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("searches the selected index and returns decoded papers", () =>
  Effect.gen(function* () {
    using fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ total: 1, data: [{ paperId: "paper-id", title: "Test paper" }] }),
      );
    const agent = yield* Agent.ResearchAgentService;
    const papers = yield* agent.literatureSearch({
      query: "world models",
      source: "semanticScholar",
    });
    expect(papers).toMatchObject([{ title: "Test paper" }]);
    expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get("query")).toBe(
      "world models",
    );
  }).pipe(Effect.provide(layer)),
);
