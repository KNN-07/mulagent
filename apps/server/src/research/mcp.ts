import { Paper } from "@t3tools/research-agents/papers";
import {
  BackendConfig,
  BackendDescription,
  BackendTestResult,
  Finding,
  FindingId,
  BranchId,
  Gate,
  ProjectId,
  ResearchRunId,
  ResearchProjectId,
  RunMetric,
  ResearchSnapshot,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { Tool, Toolkit, McpSchema } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Access from "../mcp/McpToolAccess.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { assertBroadestAccess, assertFullAccess, readCaller } from "../mcp/threadAccess.ts";
import { assertNotLinked } from "../mcp/linkOrigin.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Agent from "./ResearchAgentService.ts";
import { ResearchComputeService } from "./ResearchComputeService.ts";
import { ResearchWorkflowService } from "./ResearchWorkflowService.ts";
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
    description:
      "List this environment's research compute backends, their health, and any configuration error.",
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
    description:
      "Check a proposed research compute backend's connection, workspace, and capacity without saving its configuration.",
    parameters: Schema.Struct({ config: BackendConfig }),
    success: BackendTestResult,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_activate_project", {
    ...base,
    description:
      "Begin research in the calling thread's project with a question the user has asked you to investigate. The project's question is fixed once research starts.",
    parameters: Schema.Struct({ goal: Schema.NonEmptyString }),
    success: Schema.Struct({ researchProjectId: ResearchProjectId, projectId: ProjectId }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_set_loop_paused", {
    ...base,
    description:
      "Pause or resume new experiments for a running hillclimb branch in the calling thread's project. Submitted jobs continue.",
    parameters: Schema.Struct({ branchId: BranchId, paused: Schema.Boolean }),
    success: Schema.Struct({ branchId: BranchId, paused: Schema.Boolean }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_snapshot", {
    ...base,
    description: "Read the ledger for the current research thread.",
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
      "Record a draft finding citing checked runs. Reference ledger metrics in the claim.",
    parameters: Agent.FindingDraft,
    success: Finding,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_open_question", {
    ...base,
    description: "Request a human decision about this workflow step.",
    parameters: Agent.DecisionQuestion,
    success: Gate,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_critique", {
    ...base,
    description: "Record an independent critic's attacks on a finding.",
    parameters: Schema.Struct({ findingId: FindingId, critic: Finding.fields.critic }),
    success: Finding,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_record_papers", {
    ...base,
    description: "Save paper metadata and BibTeX entries for this project.",
    parameters: Schema.Struct({ papers: Schema.Array(Paper) }),
    success: Schema.Void,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("research_submit_job", {
    ...base,
    description:
      "Stage this experiment branch's workspace and queue the frozen command. Log results with the Python SDK.",
    parameters: Agent.JobRequest,
    success: ResearchRunId,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
const caller = Effect.gen(function* () {
  const scope = yield* Invocation.McpInvocationContext;
  return (yield* Invocation.requireThreadScope(scope, "Research")).thread.threadId;
});
const failure = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Research operation unavailable for this thread or run.",
  });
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
    const compute = yield* ResearchComputeService;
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
          Effect.mapError(failure),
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
          Effect.mapError(failure),
        ),
      ),
    } satisfies Access.Handlers<typeof toolkit.tools>;
  }),
);
