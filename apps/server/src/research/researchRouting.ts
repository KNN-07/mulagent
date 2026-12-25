import { CommandId, ThreadId, type ProjectId, type RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  ResearchProjectId,
  type ResearchBranch,
  type ResearchSnapshot,
  type WorkflowNode,
} from "@t3tools/contracts/research";
import { isProviderAvailable } from "@t3tools/contracts/server";
import type { ModelRoute, ModelRouter } from "@t3tools/research-agents/modelRouter";
import { roleSchemas, type Role } from "@t3tools/research-agents/roles";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ResearchComputeService } from "./ResearchComputeService.ts";
import { ResearchLedgerService } from "./ResearchLedgerService.ts";

const capacityStop = "Research provider capacity retry timed out";
const capacityGraceMs = 90_000;

function canRetry(run: OrchestrationV2Run, items: readonly OrchestrationV2TurnItem[]) {
  if (run.ordinal !== 1 || run.output) return false;
  let stoppedForCapacity = false;
  for (const item of items) {
    switch (item.type) {
      case "user_message":
        if (item.messageId !== run.userMessageId) return false;
        break;
      case "command_execution":
        if (item.input !== "Preparing workspace") return false;
        break;
      case "run_interrupt_request":
        if (item.message !== capacityStop) return false;
        stoppedForCapacity = true;
        break;
      case "checkpoint":
        if (item.files.length) return false;
        break;
      case "assistant_message":
      case "reasoning":
      case "error":
      case "run_interrupt_result":
      case "system_notice":
        break;
      default:
        return false;
    }
  }
  return run.status === "interrupted"
    ? stoppedForCapacity
    : run.status === "failed" || run.status === "running";
}

export const makeResearchRouting = Effect.fn("ResearchWorkflowService.routing")(function* (
  router: ModelRouter,
) {
  const { db, ledger } = yield* ResearchLedgerService;
  const providers = yield* ProviderRegistry;
  const compute = yield* ResearchComputeService;
  const threads = yield* ThreadManagementService;
  const clock = yield* Clock.Clock;
  const candidates = (snapshot: ResearchSnapshot, node: WorkflowNode, branch?: ResearchBranch) => {
    const role =
      node.agent === "experimenter" || node.agent === "coder"
        ? (node.direction?.role ??
          (node.key === "preflight"
            ? "debug"
            : branch && branch.rung !== "toy"
              ? "hardCoder"
              : "coder"))
        : node.agent;
    if (
      !role ||
      !(
        role === "coder" ||
        role === "hardCoder" ||
        role === "debug" ||
        Object.hasOwn(roleSchemas, role)
      )
    )
      throw Error("Unknown workflow agent");
    const parent =
      role === "critic" &&
      db
        .prepare(
          "SELECT family FROM research_routes JOIN research_sessions USING(thread) JOIN json_each(?) AS parent ON parent.value=node ORDER BY parent.key DESC LIMIT 1",
        )
        .get(JSON.stringify(node.parentIds))?.family;
    const author =
      snapshot.findings.find((finding) => finding.status === "draft")?.authorModelFamily ??
      (parent === "anthropic" || parent === "google" ? parent : "openai");
    return router.candidates(role as Role | "coder" | "hardCoder" | "debug", author);
  };
  const available = Effect.fn("ResearchWorkflowService.availableRoute")(function* (
    projectId: ProjectId,
    routes: readonly ModelRoute[],
    preferred?: ModelRoute,
  ) {
    const catalog = yield* providers.getProviders;
    for (const route of routes) {
      const provider = catalog.find((p) => p.instanceId === route.instanceId);
      if (
        !provider?.enabled ||
        !provider.installed ||
        !isProviderAvailable(provider) ||
        provider.status === "error" ||
        provider.status === "disabled" ||
        provider.auth.status === "unauthenticated" ||
        exhaustedUsageWindow(provider, clock.currentTimeMillisUnsafe(), route.model) ||
        ((route !== preferred || (provider.models.length > 0 && !provider.modelsIncomplete)) &&
          !provider.models.some(
            (model) => model.slug === route.model || model.aliases?.includes(route.model),
          ))
      )
        continue;
      if (
        yield* threads.isProviderInstanceEnabledForProject({
          projectId,
          instanceId: provider.instanceId,
        })
      )
        return route;
    }
  });

  const select = Effect.fn("ResearchWorkflowService.selectRoute")(function* (
    snapshot: ResearchSnapshot,
    node: WorkflowNode,
    branch: ResearchBranch | undefined,
    thread: ThreadId,
  ) {
    const routes = candidates(snapshot, node, branch);
    const saved = db.prepare("SELECT family,model FROM research_routes WHERE thread=?").get(thread);
    const previous = routes.find((r) => r.family === saved?.family && r.model === saved.model);
    // A launch can have committed its T3 receipt before the research ledger records it.
    if (previous && (yield* threads.hasReceipt(CommandId.make("research-" + thread))))
      return previous;
    if (previous && previous !== routes[0]) {
      if (!compute.canDirect(snapshot.project.id)) return;
      return yield* available(snapshot.project.projectId, [
        previous,
        ...routes.slice(1).filter((r) => r !== previous),
      ]);
    }
    return (yield* available(snapshot.project.projectId, routes, routes[0])) ?? routes[0];
  });

  const fallback = Effect.fn("ResearchWorkflowService.providerFallback")(
    function* (
      snapshot: ResearchSnapshot,
      node: WorkflowNode,
      branch: ResearchBranch | undefined,
      thread: ThreadId,
      runId: RunId,
      staleBefore?: number,
    ) {
      const [primary, ...others] = candidates(snapshot, node, branch);
      if (
        !others.length ||
        !compute.canDirect(snapshot.project.id) ||
        branch?.paused ||
        branch?.status === "pruned" ||
        snapshot.runs.some((run) => run.nodeId === node.id) ||
        db.prepare("SELECT 1 FROM research_resumed_runs WHERE thread=?").get(thread)
      )
        return;
      const {
        runs,
        turnItems,
        thread: record,
      } = yield* threads.getThreadRecords(thread, ["runs", "turnItems"], { turnItemRunId: runId });
      const run = runs[0];
      if (
        runs.length !== 1 ||
        !run ||
        run.id !== runId ||
        record.archivedAt ||
        record.deletedAt ||
        record.settledOverride === "settled" ||
        run.modelSelection.model !== primary.model ||
        run.providerInstanceId !== primary.instanceId ||
        !canRetry(run, turnItems)
      )
        return;
      const error = turnItems.findLast((i) => i.type === "error");
      if (
        !error ||
        error.status === "completed" ||
        (run.status === "running") !== (staleBefore !== undefined)
      )
        return;
      if (
        staleBefore !== undefined &&
        (error.status !== "running" ||
          !error.retry ||
          error.failure.code !== "serverOverloaded" ||
          DateTime.toEpochMillis(error.updatedAt) > staleBefore ||
          turnItems.some((item) => DateTime.isGreaterThan(item.updatedAt, error.updatedAt)))
      )
        return;
      const { failure } = error;
      const unavailable =
        failure.class === "transport_error" ||
        (failure.class === "provider_error" &&
          /^Failed to open .+ provider session/.test(failure.message));
      if (!unavailable && failure.class !== "usage_limit" && failure.code !== "serverOverloaded")
        return;
      const alternate = yield* available(
        snapshot.project.projectId,
        unavailable ? others.filter((route) => route.instanceId !== primary.instanceId) : others,
      );
      if (alternate && failure.class === "usage_limit" && failure.resetAt) {
        // Disarm the old turn before the provider reset worker can resume it alongside its replacement.
        yield* threads.dispatch({
          type: "thread.metadata.update",
          threadId: thread,
          commandId: CommandId.make("research-limit-" + run.id),
          limitRecovery: { runId, resetAt: failure.resetAt, autoResume: false, snooze: false },
        });
      }
      return alternate && { route: alternate, workspace: record.worktreePath };
    },
    Effect.tapError(Effect.logWarning),
    Effect.orElseSucceed(() => undefined),
  );

  const stopStalledRetries = Effect.fn("ResearchWorkflowService.stopStalledRetries")(function* () {
    const cutoff = clock.currentTimeMillisUnsafe() - capacityGraceMs;
    const sessions = db
      .prepare(`SELECT s.thread,s.node,s.project FROM research_sessions s
      JOIN workflow_nodes n ON s.node=n.id AND s.project=n.project
      JOIN research_project_visibility v ON s.project=v.project AND v.archived=0
      WHERE s.launched=1 AND s.started_at<=? AND json_extract(n.payload,'$.status')='running'
      AND NOT EXISTS (SELECT 1 FROM runs WHERE node=s.node)`)
      .all(DateTime.formatIso(DateTime.makeUnsafe(cutoff)));
    for (const row of sessions) {
      const threadId = ThreadId.make(String(row.thread));
      const retry = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["error"],
          turnItemStatuses: ["running"],
        })
        .pipe(
          Effect.map(({ turnItems }) =>
            turnItems.findLast(
              (item) =>
                item.type === "error" &&
                item.retry &&
                item.failure.code === "serverOverloaded" &&
                DateTime.toEpochMillis(item.updatedAt) <= cutoff,
            ),
          ),
          Effect.orElseSucceed(() => undefined),
        );
      if (!retry?.runId) continue;
      const snapshot = ledger.snapshot(ResearchProjectId.make(String(row.project)));
      const node = snapshot.nodes.find((n) => n.id === row.node);
      const branch = snapshot.branches.find((b) => b.id === node?.branchId);
      if (
        node?.status !== "running" ||
        !(yield* fallback(snapshot, node, branch, threadId, retry.runId, cutoff))
      )
        continue;
      if (
        !compute.canDirect(snapshot.project.id) ||
        !db
          .prepare(
            "SELECT 1 FROM research_sessions WHERE thread=? AND launched=1 AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.node=research_sessions.node)",
          )
          .get(threadId)
      )
        continue;
      yield* threads
        .interruptThread({
          projectId: snapshot.project.projectId,
          threadId,
          runId: retry.runId,
          commandId: CommandId.make("research-capacity-" + retry.runId),
          reason: capacityStop,
        })
        .pipe(Effect.tapError(Effect.logWarning), Effect.ignore);
    }
  });
  return { select, fallback, stopStalledRetries };
});
