import {
  validateCritiqueEvidence,
  validateFindingEvidence,
} from "@t3tools/research-agents/roleValidation";
import { mergePapers, type Paper } from "@t3tools/research-agents/papers";
import {
  createLiteratureSearch,
  literatureProviders,
  type LiteratureProvider,
  type LiteratureSource,
} from "@t3tools/research-agents/literature";
import { listApprovedClaims } from "@t3tools/research-report";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type BranchId,
  type LiteratureSearchInput,
  ExperimentSpec,
  Finding,
  FindingId,
  gainMetricRefs,
  Gate,
  GateId,
  ResearchProjectId,
  ResearchArtifactsBody,
  ResearchJobLogs,
  Run,
  RunMetric,
  WorkflowNode,
  type ResearchRunId,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";
import * as ResearchComputeService from "./ResearchComputeService.ts";
import { findingReviewState } from "./ResearchReportService.ts";

export const FindingDraft = Schema.Struct({
  preliminary: Schema.optional(Schema.Boolean),
  label: Finding.fields.label,
  claim: Finding.fields.claim,
  evidenceRunIds: Finding.fields.evidenceRunIds,
  scope: Finding.fields.scope,
  caveats: Finding.fields.caveats,
  ciMetricRefs: Finding.fields.ciMetricRefs,
});
export const DecisionQuestion = Schema.Struct({
  title: Gate.fields.title,
  body: Gate.fields.body,
  options: Gate.fields.options,
  multiSelect: Gate.fields.multiSelect,
});
export const JobRequest = Schema.Struct({
  spec: ExperimentSpec,
  seed: Schema.Int,
  additionalSeeds: Schema.optional(Schema.Array(Schema.Int).check(Schema.isMaxLength(31))),
  change: Schema.String,
});
export const FindingEvidence = Schema.Struct({
  finding: Finding,
  runs: Schema.Array(
    Schema.Struct({
      run: Run,
      spec: Schema.optional(ExperimentSpec),
      metrics: Schema.Array(RunMetric),
      logs: Schema.optional(ResearchJobLogs),
      artifacts: Schema.Array(ResearchArtifactsBody.fields.artifact),
      predictionRows: Schema.optional(ResearchComputeService.PredictionRows),
    }),
  ),
});
export const LiteratureQuery = Schema.Struct({
  query: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  source: Schema.optional(Schema.Literals(literatureProviders)),
});
const decodeFamily = Schema.decodeUnknownEffect(Schema.Literals(["openai", "anthropic", "google"]));
const decodeNode = Schema.decodeUnknownSync(Schema.fromJsonString(WorkflowNode));
const decodeFinding = Schema.decodeUnknownSync(Schema.fromJsonString(Finding));
const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(Run));
const decodeArtifacts = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(ResearchArtifactsBody.fields.artifact)),
);

const make = Effect.gen(function* () {
  const store = yield* ResearchLedgerService.ResearchLedgerService;
  const threads = yield* ThreadManagementService;
  const compute = yield* ResearchComputeService.ResearchComputeService;
  const literatureSources = new Map<LiteratureProvider, LiteratureSource>();
  const context = Effect.fn("ResearchAgentService.context")(function* (thread: ThreadId) {
    const row = store.db
      .prepare(
        `SELECT s.project,s.workspace,r.model,r.family,n.payload FROM research_sessions s
         JOIN research_routes r USING(thread) JOIN workflow_nodes n ON n.id=s.node AND n.project=s.project
         WHERE s.thread=? AND s.launched=1`,
      )
      .get(thread);
    if (!row) return yield* new ResearchOperationError({ operation: "identify research thread" });
    const project = ResearchProjectId.make(String(row.project));
    const node = decodeNode(row.payload);
    if (node.status !== "running")
      return yield* new ResearchOperationError({ operation: "resolve active research node" });
    const family = yield* decodeFamily(row.family).pipe(
      Effect.mapError(
        (cause) => new ResearchOperationError({ operation: "read model route", cause }),
      ),
    );
    return { node, workspace: row.workspace, project, family, model: String(row.model) };
  });

  const read = Effect.fn("ResearchAgentService.read")(function* (id: ResearchProjectId) {
    return yield* Effect.try({
      try: () => store.snapshot(id),
      catch: () => new ResearchOperationError({ operation: "read research project" }),
    });
  });

  const contextWithSnapshot = Effect.fn("ResearchAgentService.contextWithSnapshot")(function* (
    thread: ThreadId,
  ) {
    const ctx = yield* context(thread);
    if (ctx.node.agent === "critic")
      return yield* new ResearchOperationError({ operation: "use finding evidence for critique" });
    return { ...ctx, snapshot: yield* read(ctx.project) };
  });

  const snapshot = Effect.fn("ResearchAgentService.snapshot")(function* (thread: ThreadId) {
    const ctx = yield* contextWithSnapshot(thread);
    const data = ctx.snapshot;
    if (ctx.node.agent !== "writer") return { ...data, backends: compute.descriptions() };
    if (!findingReviewState(data.findings).publishable)
      return yield* new ResearchOperationError({ operation: "wait for all claim reviews" });
    return {
      project: data.project,
      findings: listApprovedClaims(data.findings),
      runs: data.runs,
      metrics: data.metrics,
      literature: data.literature,
      branches: [],
      nodes: [],
      gates: [],
      leanClaims: [],
      jobs: [],
      backends: [],
      workflowStepTotal: data.workflowStepTotal,
      workflowStepCompleted: data.workflowStepCompleted,
    };
  });
  const metrics = Effect.fn("ResearchAgentService.metrics")(function* (
    thread: ThreadId,
    id: ResearchRunId,
    name?: string,
  ) {
    const ctx = yield* contextWithSnapshot(thread);
    if (!ctx.snapshot.runs.some((r) => r.id === id))
      return yield* new ResearchOperationError({ operation: "read run metrics" });
    return store.ledger.metricSeries(id, name);
  });
  const finding = Effect.fn("ResearchAgentService.finding")(function* (
    thread: ThreadId,
    draft: typeof FindingDraft.Type,
  ) {
    const ctx = yield* contextWithSnapshot(thread),
      id = FindingId.make(yield* randomUuidV4);
    return yield* store.write("log finding", ctx.project, () => {
      if (
        !draft.evidenceRunIds.length ||
        !draft.evidenceRunIds.every((id) =>
          ctx.snapshot.runs.some(
            (r) =>
              r.id === id &&
              r.status === "finished" &&
              ["preliminary", "trusted"].includes(r.integrity),
          ),
        )
      )
        throw new ResearchOperationError({
          operation: "Cite at least one finished, checked run from this project",
        });
      // Every peer displays the interval, but only the completing run owns its metric rows.
      const candidates = ctx.snapshot.runs.filter(
        (run) =>
          run.gainInterval?.runIds.every((runId) => draft.evidenceRunIds.includes(runId)) &&
          Object.values(gainMetricRefs(run.id)).every((ref) =>
            ctx.snapshot.metrics.some(
              (metric) => metric.runId === run.id && metric.name === ref.name,
            ),
          ),
      );
      const ciMetricRefs =
        draft.ciMetricRefs ??
        (draft.preliminary === false && candidates.length === 1
          ? gainMetricRefs(candidates[0]!.id)
          : undefined);
      validateFindingEvidence(
        {
          ...draft,
          preliminary: draft.preliminary ?? true,
          confidenceInterval: ciMetricRefs,
        },
        ctx.snapshot.runs,
        ctx.snapshot.metrics,
      );
      const record: Finding = {
        ...draft,
        ciMetricRefs,
        id,
        researchProjectId: ctx.project,
        preliminary: draft.preliminary ?? true,
        authorModelFamily: ctx.family,
        status: "draft",
        critic: [],
      };
      store.ledger.putFinding(record);
      return record;
    });
  });
  const question = Effect.fn("ResearchAgentService.question")(function* (
    thread: ThreadId,
    draft: typeof DecisionQuestion.Type,
  ) {
    const ctx = yield* context(thread),
      id = GateId.make(yield* randomUuidV4),
      createdAt = DateTime.formatIso(yield* DateTime.now);
    return yield* store.write("open question", ctx.project, () => {
      store.ledger.putNode({ ...ctx.node, status: "waiting-question" });
      return store.ledger.openGate({
        ...draft,
        id,
        researchProjectId: ctx.project,
        nodeId: ctx.node.id,
        kind: "question",
        createdAt,
      });
    });
  });
  const submit = Effect.fn("ResearchAgentService.submit")(function* (
    thread: ThreadId,
    input: typeof JobRequest.Type,
  ) {
    const ctx = yield* contextWithSnapshot(thread);
    const branchId = ctx.node.branchId ?? ctx.snapshot.branches[0]?.id;
    if (ctx.node.agent !== "experimenter" || !branchId)
      return yield* new ResearchOperationError({ operation: "resolve experiment workspace" });
    let workspace = ctx.workspace;
    if (typeof workspace !== "string") {
      const prepared = (yield* threads.getThreadRecords(thread, [])).thread;
      if (!prepared.worktreePath)
        return yield* new ResearchOperationError({ operation: "wait for research worktree" });
      workspace = prepared.worktreePath;
      yield* store.write("record prepared worktree", ctx.project, () => {
        store.db
          .prepare("UPDATE research_sessions SET workspace=? WHERE thread=?")
          .run(prepared.worktreePath, thread);
        const b = store.ledger.snapshot(ctx.project).branches.find((b) => b.id === branchId);
        if (b?.threadId === thread && prepared.branch)
          store.ledger.putBranch({ ...b, gitBranch: prepared.branch });
      });
    }
    if (input.additionalSeeds?.length)
      return yield* compute.submitSeeds(
        ctx.project,
        branchId,
        workspace,
        input.spec,
        [input.seed, ...input.additionalSeeds],
        input.change,
        ctx.node.id,
      );
    return yield* compute.submit(
      ctx.project,
      branchId,
      workspace,
      input.spec,
      input.seed,
      input.change,
      ctx.node.id,
    );
  });
  const criticContext = Effect.fn("ResearchAgentService.criticContext")(function* (
    thread: ThreadId,
  ) {
    const ctx = yield* context(thread);
    if (ctx.node.agent !== "critic")
      return yield* new ResearchOperationError({ operation: "identify independent critic" });
    return ctx;
  });
  const isReviewable = (finding: Finding, family: string) =>
    finding.authorModelFamily !== undefined &&
    finding.authorModelFamily !== family &&
    ["draft", "critic-passed", "critic-broken"].includes(finding.status);
  const findClaim = (project: ResearchProjectId, id: FindingId) => {
    const row = store.db
      .prepare("SELECT payload FROM findings WHERE project=? AND id=?")
      .get(project, id);
    return row && decodeFinding(row.payload);
  };
  const listFindingsToCritique = Effect.fn("ResearchAgentService.listFindingsToCritique")(
    function* (thread: ThreadId) {
      const ctx = yield* criticContext(thread);
      return store.db
        .prepare("SELECT payload FROM findings WHERE project=? ORDER BY rowid")
        .all(ctx.project)
        .map((row) => decodeFinding(row.payload))
        .filter((finding) => finding.status === "draft" && isReviewable(finding, ctx.family))
        .map((finding) => finding.id);
    },
  );
  const findingEvidence = Effect.fn("ResearchAgentService.findingEvidence")(function* (
    thread: ThreadId,
    id: FindingId,
  ) {
    const ctx = yield* criticContext(thread);
    const evidence = yield* Effect.try({
      try: () =>
        store.ledger.transaction(() => {
          const finding = findClaim(ctx.project, id);
          if (!finding || !isReviewable(finding, ctx.family))
            throw Error("Independent critic required");
          const runs = store.db.prepare(`SELECT r.payload,i.artifacts FROM runs r
          LEFT JOIN research_job_inputs i ON i.run=r.id WHERE r.project=? AND r.id=?`);
          return {
            finding,
            runs: [...new Set(finding.evidenceRunIds)].map((runId) => {
              const row = runs.get(ctx.project, runId);
              if (!row) throw Error("Missing evidence run");
              return {
                run: decodeRun(row.payload),
                spec: store.ledger.runSpec(runId),
                metrics: store.ledger.metricSeries(runId),
                artifacts: decodeArtifacts(row.artifacts ?? "[]"),
              };
            }),
          };
        }),
      catch: () => new ResearchOperationError({ operation: "read finding evidence" }),
    });
    const runs = yield* Effect.forEach(
      evidence.runs,
      Effect.fnUntraced(function* (entry, index) {
        const logs = yield* compute
          .jobLogs(ctx.project, entry.run.id)
          .pipe(Effect.orElseSucceed(() => undefined));
        const predictionRows =
          entry.run.jobId && entry.artifacts.length && index < 8
            ? yield* compute.predictionRows(entry.run.jobId, entry.artifacts)
            : undefined;
        return { ...entry, logs, predictionRows };
      }),
      { concurrency: 3 },
    );
    return { finding: evidence.finding, runs };
  });
  const critique = Effect.fn("ResearchAgentService.critique")(function* (
    thread: ThreadId,
    id: FindingId,
    critic: Finding["critic"],
  ) {
    const ctx = yield* criticContext(thread);
    return yield* store.write("review evidence", ctx.project, () => {
      const f = findClaim(ctx.project, id);
      if (!f || !isReviewable(f, ctx.family) || !critic.length)
        throw Error("Independent critic required");
      validateCritiqueEvidence(
        critic,
        f.evidenceRunIds.flatMap((run) => store.ledger.metricSeries(run)),
      );
      const reviewed: Finding = {
        ...f,
        critic,
        criticModel: ctx.model,
        status: critic.some((c) => c.landed) ? "critic-broken" : "critic-passed",
      };
      store.ledger.putFinding(reviewed);
      return reviewed;
    });
  });
  const papers = Effect.fn("ResearchAgentService.papers")(function* (
    thread: ThreadId,
    papers: readonly Paper[],
  ) {
    const ctx = yield* contextWithSnapshot(thread);
    yield* store.write("record literature", ctx.project, () => {
      store.recordPapers(ctx.project, papers);
    });
  });
  const literatureSearch = Effect.fn("ResearchAgentService.literatureSearch")(function* (
    input: typeof LiteratureQuery.Type,
  ) {
    const query = input.query.trim();
    if (!query) return yield* new ResearchOperationError({ operation: "search literature" });
    const source = input.source ?? "arxiv";
    const search = literatureSources.get(source) ?? createLiteratureSearch({ sources: [source] });
    literatureSources.set(source, search);
    return yield* Effect.tryPromise({
      try: async (signal) => mergePapers(await search(query, 0, signal)),
      catch: () => new ResearchOperationError({ operation: "search literature" }),
    });
  });
  const searchLiterature = Effect.fn("ResearchAgentService.searchLiterature")(function* (
    input: typeof LiteratureSearchInput.Type,
  ) {
    const sources = [...new Set(input.sources ?? literatureProviders)];
    const results = yield* Effect.forEach(
      sources,
      (source) =>
        literatureSearch({ query: input.query, source }).pipe(
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: "unbounded" },
    );
    const warnings = sources.flatMap((source, index) =>
      results[index] === undefined ? [{ source, reason: "unavailable" as const }] : [],
    );
    if (warnings.length === sources.length)
      return yield* new ResearchOperationError({ operation: "search literature" });
    // Interleave ranks so one full index cannot crowd every other source off the page.
    const ranked: Paper[] = [];
    const ranks = Math.max(...results.map((papers) => papers?.length ?? 0));
    for (let rank = 0; rank < ranks; rank++) {
      for (const papers of results) {
        const paper = papers?.[rank];
        if (paper) ranked.push(paper);
      }
    }
    return { papers: mergePapers(ranked).slice(0, input.limit ?? 20), warnings };
  });
  const branchReview = Effect.fn("ResearchAgentService.branchReview")(function* (
    project: ResearchProjectId,
    branchId?: BranchId,
  ) {
    const { branches, runs, nodes } = yield* read(project);
    const selected = branchId ? branches.filter((branch) => branch.id === branchId) : branches;
    if (branchId && !selected.length)
      return yield* new ResearchOperationError({ operation: "read branch review" });
    return selected.map((branch) => ({
      branch,
      runs: runs.filter((run) => run.branchId === branch.id),
      nodes: nodes.filter((node) => node.branchId === branch.id),
    }));
  });
  const gateReview = Effect.fn("ResearchAgentService.gateReview")(function* (
    project: ResearchProjectId,
    gateId?: GateId,
  ) {
    const { gates, findings } = yield* read(project);
    const selected = gateId ? gates.filter((gate) => gate.id === gateId) : gates;
    if (gateId && !selected.length)
      return yield* new ResearchOperationError({ operation: "read gate review" });
    return {
      gates: selected,
      claimReview: selected.some((gate) => gate.kind === "claims")
        ? findingReviewState(findings)
        : undefined,
    };
  });
  return {
    snapshot,
    metrics,
    question,
    finding,
    submit,
    critique,
    papers,
    listFindingsToCritique,
    findingEvidence,
    literatureSearch,
    searchLiterature,
    branchReview,
    gateReview,
    jobStatus: compute.getRunDetail,
    retryCollection: compute.retryCollection,
    listProjects: store.listProjects,
    jobLogs: compute.jobLogs,
    cancelJob: compute.cancelJob,
  };
});
export class ResearchAgentService extends Context.Service<
  ResearchAgentService,
  Effect.Success<typeof make>
>()("t3/research/ResearchAgentService") {}
export const layer = Layer.effect(ResearchAgentService, make);
