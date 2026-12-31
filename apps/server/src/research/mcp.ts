import { Paper } from "@t3tools/research-agents/papers";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  BackendConfig,
  BackendDescription,
  BackendTestResult,
  Finding,
  FindingId,
  BranchId,
  Gate,
  GateId,
  ResearchRunDetail,
  ResearchRunComparison,
  ResearchCompareRunsInput,
  ResearchRevisePlanInput,
  ResearchJobLogs,
  ResearchRunInput,
  ResearchRunId,
  ResearchProjectId,
  ResearchProject,
  ResearchBranch,
  Run,
  WorkflowNode,
  RunMetric,
  ResearchSnapshot,
  ResearchSpendSettings,
  ResearchComputeControl,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpSchema from "effect/ai/McpSchema";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Access from "../mcp/McpToolAccess.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { assertBroadestAccess, assertFullAccess, readCaller } from "../mcp/threadAccess.ts";
import { assertNotLinked } from "../mcp/linkOrigin.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Agent from "./ResearchAgentService.ts";
import * as Compute from "./ResearchComputeService.ts";
import { ResearchReportService } from "./ResearchReportService.ts";
import { ResearchWorkflowService } from "./ResearchWorkflowService.ts";
const decodeRevision = Schema.decodeUnknownEffect(ResearchRevisePlanInput);
const isResearchOperationError = Schema.is(ResearchOperationError);
const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Invocation.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Agent.ResearchAgentService,
  ],
};
export const toolkit = Toolkit.make(
  Tool.make("research_list_backends", {
    ...base,
    description: "List research backends, health and config errors.",
    parameters: Schema.Record(Schema.String, Schema.Never),
    success: Schema.Struct({
      backends: Schema.Array(BackendDescription),
      configError: Schema.optional(Schema.String),
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_test_backend", {
    ...base,
    description: "Check backend access, workspace and capacity without saving.",
    parameters: Schema.Struct({ config: BackendConfig }),
    success: BackendTestResult,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_activate_project", {
    ...base,
    description: "Start research here at the user's request. The project question becomes fixed.",
    parameters: Schema.Struct({ goal: Schema.NonEmptyString }),
    success: Schema.Struct({ researchProjectId: ResearchProjectId, projectId: ProjectId }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_generate_workflow", {
    ...base,
    description: "Draft complete workflow YAML for review without applying it.",
    parameters: Schema.Struct({ prompt: Schema.NonEmptyString }),
    success: Schema.Struct({ source: Schema.String }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_update_workflow", {
    ...base,
    description:
      "Apply workflow YAML here and start ready steps. Keep started keys, agents and dependencies.",
    parameters: Schema.Struct({ source: Schema.String }),
    success: ResearchProject,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_set_loop_paused", {
    ...base,
    description: "Pause or resume a hillclimb here. Submitted jobs continue.",
    parameters: Schema.Struct({ branchId: BranchId, paused: Schema.Boolean }),
    success: Schema.Struct({ branchId: BranchId, paused: Schema.Boolean }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_snapshot", {
    ...base,
    description: "Read this thread's ledger. Critics use research_finding_evidence.",
    parameters: Schema.Record(Schema.String, Schema.Never),
    success: ResearchSnapshot,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_metrics", {
    ...base,
    description: "Read job-reported metric values for one run in this research project.",
    parameters: Schema.Struct({ runId: ResearchRunId, name: Schema.optional(Schema.String) }),
    success: Schema.Array(RunMetric),
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_log_finding", {
    ...base,
    description:
      "Record a draft finding citing checked runs. In the claim, scope and caveats use {{metric:<runId>:<name>}} for every number. Omit literal digits.",
    parameters: Agent.FindingDraft,
    success: Finding,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_open_question", {
    ...base,
    description: "Ask for a decision on this step.",
    parameters: Agent.DecisionQuestion,
    success: Gate,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_critique", {
    ...base,
    description:
      "Record an independent critic's attacks on a finding. In attacks and responses use {{metric:<runId>:<name>}} from cited evidence for every number. Omit literal digits.",
    parameters: Schema.Struct({ findingId: FindingId, critic: Finding.fields.critic }),
    success: Finding,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_list_findings_to_critique", {
    ...base,
    description: "List findings this critic can review.",
    parameters: Schema.Record(Schema.String, Schema.Never),
    success: Schema.Array(FindingId),
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_finding_evidence", {
    ...base,
    description:
      "Read a finding, frozen specs, metrics, checks, logs and artifacts. Small verified predictions.json may include predictionRows for recounts.",
    parameters: Schema.Struct({ findingId: FindingId }),
    success: Agent.FindingEvidence,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_record_papers", {
    ...base,
    description: "Store papers and BibTeX.",
    parameters: Schema.Struct({ papers: Schema.Array(Paper) }),
    success: Schema.Void,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_submit_job", {
    ...base,
    description:
      "Queue the frozen command on this experiment branch. For multiple seeds of the same experiment variant, submit once with seed and additionalSeeds (up to 31 more). All use one source checkpoint and each retains its own budget checks and gates. Single submissions return a run ID. Batches return submitted seed/run pairs. If stopped, retry only remainingSeeds after fixing the error. Log results with the Python SDK.",
    parameters: Agent.JobRequest,
    success: Schema.Union([
      ResearchRunId,
      Schema.Struct({
        submitted: Schema.Array(Schema.Struct({ seed: Schema.Int, runId: ResearchRunId })),
        remainingSeeds: Schema.Array(Schema.Int),
        error: Schema.optional(Schema.String),
      }),
    ]),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_set_spend_settings", {
    ...base,
    dependencies: [...base.dependencies, Compute.ResearchComputeService],
    description:
      "At user request, set project caps or risk threshold. uncappedCompute bypasses branch and project compute caps. False restores them.",
    parameters: ResearchSpendSettings,
    success: ResearchProject,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_set_compute_stopped", {
    ...base,
    dependencies: [...base.dependencies, Compute.ResearchComputeService],
    description:
      "At user request, stop or resume environment compute. Stopping cancels queued and running jobs.",
    parameters: ResearchComputeControl,
    success: ResearchComputeControl,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
const caller = Effect.gen(function* () {
  const scope = yield* Invocation.McpInvocationContext;
  return (yield* Invocation.requireThreadScope(scope, "Research")).thread.threadId;
});
const failure = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Research operation unavailable for the requested scope or record.",
  });
const workflowFailure = (error: unknown) =>
  isResearchOperationError(error)
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
    : failure();
const callerProject = readCaller().pipe(
  Effect.tap((caller) => assertNotLinked(caller, "control research for this project")),
  Effect.tap((caller) => assertBroadestAccess(caller, "control research for this project")),
  Effect.flatMap(({ caller }) =>
    caller?.projectId ? Effect.succeed(caller.projectId) : Effect.fail(failure()),
  ),
);
export const handlers = Access.toLayer(
  toolkit,
  Effect.gen(function* () {
    const agent = yield* Agent.ResearchAgentService;
    const compute = yield* Compute.ResearchComputeService;
    const workflow = yield* ResearchWorkflowService;
    return {
      research_list_backends: Access.readsAsCaller(() => compute.listBackendHealth()),
      research_test_backend: Access.actsAsCaller(({ config }) =>
        readCaller().pipe(
          Effect.tap((caller) =>
            assertNotLinked(caller, "test this environment's compute backends"),
          ),
          Effect.tap((caller) =>
            assertFullAccess(caller, "Testing compute backends requires a full-access thread."),
          ),
          Effect.andThen(compute.test(config)),
        ),
      ),
      research_activate_project: Access.actsAsCaller(({ goal }) =>
        callerProject.pipe(
          Effect.flatMap((projectId) =>
            workflow.activateCallerProject(projectId, goal).pipe(
              Effect.map((project) => ({
                researchProjectId: project.id,
                projectId: project.projectId,
              })),
              Effect.mapError(failure),
            ),
          ),
        ),
      ),
      research_generate_workflow: Access.actsAsCaller(({ prompt }) =>
        callerProject.pipe(
          Effect.flatMap((id) =>
            workflow.generateCallerWorkflow(id, prompt).pipe(Effect.mapError(workflowFailure)),
          ),
        ),
      ),
      research_update_workflow: Access.actsAsCaller(({ source }) =>
        callerProject.pipe(
          Effect.flatMap((id) =>
            workflow.updateCallerWorkflow(id, source).pipe(Effect.mapError(workflowFailure)),
          ),
        ),
      ),
      research_set_loop_paused: Access.actsAsCaller(({ branchId, paused }) =>
        callerProject.pipe(
          Effect.flatMap((projectId) =>
            workflow.setLoopPaused(branchId, paused, projectId).pipe(
              Effect.map((branch) => ({ branchId: branch.id, paused: Boolean(branch.paused) })),
              Effect.mapError(failure),
            ),
          ),
        ),
      ),
      research_snapshot: Access.readsAsCaller(() =>
        caller.pipe(Effect.flatMap(agent.snapshot), Effect.mapError(failure)),
      ),
      research_metrics: Access.readsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.metrics(t, i.runId, i.name)),
          Effect.mapError(failure),
        ),
      ),
      research_log_finding: Access.actsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.finding(t, i)),
          Effect.mapError(workflowFailure),
        ),
      ),
      research_open_question: Access.actsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.question(t, i)),
          Effect.mapError(failure),
        ),
      ),
      research_critique: Access.actsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.critique(t, i.findingId, i.critic)),
          Effect.mapError(workflowFailure),
        ),
      ),
      research_list_findings_to_critique: Access.readsAsCaller(() =>
        caller.pipe(Effect.flatMap(agent.listFindingsToCritique), Effect.mapError(failure)),
      ),
      research_finding_evidence: Access.readsAsCaller(({ findingId }) =>
        caller.pipe(
          Effect.flatMap((thread) => agent.findingEvidence(thread, findingId)),
          Effect.mapError(failure),
        ),
      ),
      research_record_papers: Access.actsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.papers(t, i.papers)),
          Effect.mapError(failure),
        ),
      ),
      research_submit_job: Access.actsAsCaller((i) =>
        caller.pipe(
          Effect.flatMap((t) => agent.submit(t, i)),
          Effect.mapError((error) =>
            isResearchOperationError(error)
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
              : failure(),
          ),
        ),
      ),
      research_set_spend_settings: Access.actsAsCaller((settings) =>
        callerProject.pipe(
          Effect.flatMap((projectId) =>
            Effect.flatMap(Compute.ResearchComputeService, (compute) =>
              compute.setSpendSettings(projectId, settings).pipe(Effect.mapError(failure)),
            ),
          ),
        ),
      ),
      research_set_compute_stopped: Access.writesEnvironment(({ stopped }) =>
        caller.pipe(
          Effect.andThen(Compute.ResearchComputeService),
          Effect.flatMap((compute) => compute.setStopped(stopped).pipe(Effect.mapError(failure))),
        ),
      ),
    } satisfies Access.Handlers<typeof toolkit.tools>;
  }),
);

const branchReview = Schema.Struct({
  branch: ResearchBranch,
  runs: Schema.Array(Run),
  nodes: Schema.Array(WorkflowNode),
});
const claimReview = Schema.Struct({
  approved: Schema.Array(Finding),
  rejected: Schema.Array(Finding),
  pending: Schema.Array(Finding),
  publishable: Schema.Boolean,
});

export const projectToolkit = Toolkit.make(
  Tool.make("research_list_projects", {
    ...base,
    description: "List active research projects and IDs.",
    parameters: Schema.Record(Schema.String, Schema.Never),
    success: Schema.Array(ResearchProject),
  }).annotate(Tool.Readonly, true),
  Tool.make("research_search_literature", {
    ...base,
    description:
      "Search arxiv (default), semanticScholar, openAlex, alphaxiv (recent full text and page snippets), biorxiv (OpenAlex preprints) or pubmed (biomedical). Save hits via research_record_papers.",
    parameters: Agent.LiteratureQuery,
    success: Schema.Array(Paper),
  }).annotate(Tool.Readonly, true),
  Tool.make("research_branch_review", {
    ...base,
    description: "Read branch steps and runs. Omit branchId for all.",
    parameters: Schema.Struct({
      researchProjectId: ResearchProjectId,
      branchId: Schema.optional(BranchId),
    }),
    success: Schema.Array(branchReview),
  }).annotate(Tool.Readonly, true),
  Tool.make("research_gate_review", {
    ...base,
    description: "Read gates, decisions and claim reviews. Omit gateId for all.",
    parameters: Schema.Struct({
      researchProjectId: ResearchProjectId,
      gateId: Schema.optional(GateId),
    }),
    success: Schema.Struct({
      gates: Schema.Array(Gate),
      claimReview: Schema.optional(claimReview),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("research_compare_runs", {
    ...base,
    description: "Check protocol compatibility, deltas and untrusted checkpoint diff.",
    parameters: ResearchCompareRunsInput,
    success: ResearchRunComparison,
  }).annotate(Tool.Readonly, true),
  Tool.make("research_revise_experiment", {
    ...base,
    description: "Start a child experiment with the edited spec from research_branch_review.",
    parameters: Schema.Struct({
      ...ResearchRevisePlanInput.fields,
      spec: Schema.Record(Schema.String, Schema.Unknown),
    }),
    success: ResearchBranch,
  }),
  Tool.make("research_job_status", {
    ...base,
    description: "Read job, collection, spec, metrics, checks and untrusted artifact names.",
    parameters: ResearchRunInput,
    success: ResearchRunDetail,
  }).annotate(Tool.Readonly, true),
  Tool.make("research_job_logs", {
    ...base,
    description: "Read untrusted backend log tail.",
    parameters: ResearchRunInput,
    success: ResearchJobLogs,
  }).annotate(Tool.Readonly, true),
  Tool.make("research_retry_collection", {
    ...base,
    description: "Retry collection without rerunning.",
    parameters: ResearchRunInput,
    success: Schema.Void,
  }),
  Tool.make("research_cancel_job", {
    ...base,
    description: "Cancel a queued or running job.",
    parameters: ResearchRunInput,
    success: Schema.Void,
  }),
  Tool.make("research_audit_provenance", {
    ...base,
    description: "Trace report or draft numbers to runs. Return coverage and untraced items.",
    parameters: Schema.Struct({
      researchProjectId: ResearchProjectId,
      draft: Schema.optional(Schema.String),
    }),
    success: Schema.Struct({
      totalNumbers: Schema.Number,
      tracedNumbers: Schema.Number,
      tracedPercentage: Schema.Number,
      untracedNumbers: Schema.Array(
        Schema.Struct({ text: Schema.String, offset: Schema.Number, source: Schema.String }),
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("research_tracker_export", {
    ...base,
    description: "Export runs and metrics for W&B or MLflow.",
    parameters: Schema.Struct({
      researchProjectId: ResearchProjectId,
      sink: Schema.Literals(["wandb", "mlflow"]),
    }),
    success: Schema.Array(Schema.Unknown),
  }).annotate(Tool.Readonly, true),
);

export const projectHandlers = Access.toLayer(
  projectToolkit,
  Effect.gen(function* () {
    const agent = yield* Agent.ResearchAgentService;
    const report = yield* ResearchReportService;
    const workflow = yield* ResearchWorkflowService;
    return {
      research_list_projects: Access.reads(() => agent.listProjects.pipe(Effect.mapError(failure))),
      research_search_literature: Access.reads((query) =>
        agent.literatureSearch(query).pipe(Effect.mapError(failure)),
      ),
      research_branch_review: Access.reads(({ researchProjectId, branchId }) =>
        agent.branchReview(researchProjectId, branchId).pipe(Effect.mapError(failure)),
      ),
      research_gate_review: Access.reads(({ researchProjectId, gateId }) =>
        agent.gateReview(researchProjectId, gateId).pipe(Effect.mapError(failure)),
      ),
      research_compare_runs: Access.reads((input) =>
        workflow.compareRuns(input).pipe(Effect.mapError(failure)),
      ),
      research_revise_experiment: Access.writesOwnerWork("revise an experiment", (input) =>
        decodeRevision(input).pipe(
          Effect.flatMap(workflow.revisePlan),
          Effect.mapError(workflowFailure),
        ),
      ),
      research_job_status: Access.reads(({ researchProjectId, runId }) =>
        agent.jobStatus(researchProjectId, runId).pipe(Effect.mapError(failure)),
      ),
      research_job_logs: Access.reads(({ researchProjectId, runId }) =>
        agent.jobLogs(researchProjectId, runId).pipe(Effect.mapError(failure)),
      ),
      research_retry_collection: Access.writesOwnerWork(
        "retry research evidence collection",
        ({ researchProjectId, runId }) =>
          agent.retryCollection(researchProjectId, runId).pipe(Effect.mapError(failure)),
      ),
      research_cancel_job: Access.writesOwnerWork(
        "cancel a research job",
        ({ researchProjectId, runId }) =>
          agent.cancelJob(researchProjectId, runId).pipe(Effect.mapError(failure)),
      ),
      research_audit_provenance: Access.reads(({ researchProjectId, draft }) =>
        report.auditProvenance(researchProjectId, draft).pipe(Effect.mapError(failure)),
      ),
      research_tracker_export: Access.reads(({ researchProjectId, sink }) =>
        report.trackerExport(researchProjectId, sink).pipe(Effect.mapError(failure)),
      ),
    } satisfies Access.Handlers<typeof projectToolkit.tools>;
  }),
);
