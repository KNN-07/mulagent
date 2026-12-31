import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { BranchId, ResearchProjectId, ResearchRunId } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ResearchMcp from "./mcp.ts";
import { ResearchAgentService } from "./ResearchAgentService.ts";
import { ResearchComputeService } from "./ResearchComputeService.ts";
import { ResearchReportService } from "./ResearchReportService.ts";
import { ResearchWorkflowService } from "./ResearchWorkflowService.ts";

const supervisedThreadId = ThreadId.make("thread:supervised");
const fullAccessThreadId = ThreadId.make("thread:full-access");
const shells = new Map([
  [supervisedThreadId, liveThreadShell(supervisedThreadId, { runtimeMode: "approval-required" })],
  [fullAccessThreadId, liveThreadShell(fullAccessThreadId)],
]);

const threadCaller = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const clientCaller = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "Claude Code", access },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});
const supervisedClient = clientCaller("approval-required");
const fullAccessClient = clientCaller("full-access");
const readOnlyClient = clientCaller("read-only");
const linkedClient: McpInvocationContext.McpInvocationScope = {
  ...supervisedClient,
  client: { ...supervisedClient.client!, linked: true },
};
// An administrator's ceiling narrows every client to it.
const atCeilingClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessClient,
  runtimeModeCeiling: "auto",
  client: {
    ...fullAccessClient.client!,
    narrowedTo: { runtimeMode: "auto", interactionMode: "default" },
  },
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

it.effect(
  "allows activation from an operating chat thread and derives its project from the caller",
  () => {
    const researchServer = McpHttpServer.toolkitRegistration(
      ResearchMcp.toolkit,
      ResearchMcp.handlers,
    ).pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ResearchAgentService)({}),
          Layer.mock(ResearchComputeService)({
            descriptions: () => [],
            canDirect: () => false,
            canServe: () => false,
            requiredGpuHours: () => 0,
            authorize: () => false,
            resolveGate: () => {},
            cancelBranch: () => {},
          }),
          Layer.mock(ResearchWorkflowService)({
            activateCallerProject: (projectId, goal) =>
              Effect.succeed({
                id: ResearchProjectId.make("research"),
                projectId,
                goal,
                title: "Project",
                workflow: "research",
                approvalMode: "ask-risky",
                budget: { gpuHours: 40, usd: 150, llmUsdPerWeek: 45 },
                spent: { gpuHours: 0, usd: 0, llmUsd: 0 },
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              }),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const activate = (scope: McpInvocationContext.McpInvocationScope) =>
        server
          .callTool({ name: "research_activate_project", arguments: { goal: "Question" } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
      const result = yield* activate(threadCaller(fullAccessThreadId));
      expect(result.isError).not.toBe(true);
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining('"projectId":"project:mcp-test"'),
      });
      expect(yield* activate(threadCaller(supervisedThreadId))).toMatchObject({
        content: [{ text: expect.stringContaining('"code":"capability_denied"') }],
      });
      const outside = yield* activate(readOnlyClient).pipe(Effect.result);
      expect(outside._tag === "Failure" || outside.success.isError).toBeTruthy();
    }).pipe(Effect.provide(researchServer));
  },
);

it.effect(
  "exposes research reads to outside clients and checks the owner-work cancellation ceiling",
  () => {
    const researchProjectId = ResearchProjectId.make("research");
    const runId = ResearchRunId.make("run");
    const layer = McpHttpServer.toolkitRegistration(
      ResearchMcp.projectToolkit,
      ResearchMcp.projectHandlers,
    ).pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(ResearchAgentService)({
            jobLogs: () =>
              Effect.succeed({ text: "metric receipt", truncated: false, live: false }),
            cancelJob: () => Effect.void,
            retryCollection: () => Effect.void,
          }),
          Layer.mock(ResearchReportService)({}),
          Layer.mock(ResearchWorkflowService)({
            compareRuns: (input) =>
              Effect.succeed({
                ...input,
                compatibility: { status: "incompatible", reasons: ["different-split"] },
                metricDeltas: [],
                parameterDiffs: [],
                resourceDeltas: { computeUsd: null, gpuHours: null, durationMs: null },
                diffTruncated: false,
                diffUnavailableReason: "missing-commit",
              }),
            revisePlan: (input) =>
              Effect.succeed({
                id: BranchId.make("revision"),
                parentBranchId: input.branchId,
                researchProjectId,
                title: "revision",
                label: "2",
                kind: "experiment",
                status: "running",
                rung: "toy",
                spec: input.spec,
                budgetGpuHours: 1,
                spentGpuHours: 0,
              }),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const invoke = (
        name: string,
        scope: McpInvocationContext.McpInvocationScope,
        args: Record<string, unknown> = { runId },
      ) =>
        server
          .callTool({ name, arguments: { researchProjectId, ...args } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
      expect(yield* invoke("research_job_logs", readOnlyClient)).toMatchObject({
        content: [{ text: expect.stringContaining("metric receipt") }],
      });
      expect(
        yield* invoke("research_compare_runs", readOnlyClient, {
          baseRunId: runId,
          targetRunId: "other",
        }),
      ).toMatchObject({
        content: [{ text: expect.stringContaining("different-split") }],
      });
      const revision = {
        branchId: "parent",
        spec: {
          hypothesis: "test",
          metric: "score",
          higherIsBetter: true,
          seeds: [1],
          editable: [],
          command: "train",
          resources: { gpus: 0, hours: 1 },
          lockedEval: { path: "eval", commit: "123abcd" },
          stopRule: "minGain=1",
          baselineProtocol: "matched",
          splitId: "holdout",
        },
      };
      expect(yield* invoke("research_revise_experiment", fullAccessClient, revision)).toMatchObject(
        {
          content: [{ text: expect.stringContaining('"parentBranchId":"parent"') }],
        },
      );
      expect(
        yield* invoke("research_revise_experiment", fullAccessClient, { ...revision, spec: {} }),
      ).toMatchObject({
        content: [{ text: expect.stringContaining("invalid_request") }],
      });
      for (const scope of [readOnlyClient, supervisedClient, linkedClient]) {
        expect(yield* invoke("research_revise_experiment", scope, revision)).toMatchObject({
          content: [{ text: expect.stringContaining('"code":"capability_denied"') }],
        });
        expect(yield* invoke("research_retry_collection", scope)).toMatchObject({
          content: [{ text: expect.stringContaining('"code":"capability_denied"') }],
        });
        expect(yield* invoke("research_cancel_job", scope)).toMatchObject({
          content: [{ text: expect.stringContaining('"code":"capability_denied"') }],
        });
      }
      expect((yield* invoke("research_retry_collection", fullAccessClient)).isError).not.toBe(true);
      expect((yield* invoke("research_cancel_job", fullAccessClient)).isError).not.toBe(true);
      expect((yield* invoke("research_cancel_job", atCeilingClient)).isError).not.toBe(true);
    }).pipe(Effect.provide(layer));
  },
);
