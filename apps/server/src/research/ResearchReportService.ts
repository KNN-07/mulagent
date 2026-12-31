import type { Finding, ResearchProjectId, ResearchSnapshot } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import {
  auditReportProvenance,
  listApprovedClaims as approvedClaims,
  renderReport,
  mapRunsToWandbPayloads,
  mapRunsToMlflowPayloads,
} from "@t3tools/research-report";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeOverleafSync } from "./overleafSync.ts";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";

export function findingReviewState(findings: readonly Finding[]) {
  const approved = approvedClaims(findings);
  const rejected = findings.filter((finding) => finding.status === "rejected");
  const pending = findings.filter(
    (finding) => finding.status !== "approved" && finding.status !== "rejected",
  );
  return { approved, rejected, pending, publishable: pending.length === 0 };
}

function reportNarrative(snapshot: ResearchSnapshot, narrative?: string) {
  if (!findingReviewState(snapshot.findings).publishable) return undefined;
  if (narrative !== undefined) return narrative;
  const writer = snapshot.nodes.findLast((node) => node.agent === "writer");
  if (writer?.status !== "done") return undefined;
  const output = snapshot.stageArtifacts?.find(
    (artifact) => artifact.nodeId === writer.id && artifact.kind === "report",
  )?.output;
  if (output && typeof output === "object" && "narrative" in output) {
    if (typeof output.narrative === "string") return output.narrative;
  }
  return writer.summary;
}

const make = Effect.gen(function* () {
  const store = yield* ResearchLedgerService.ResearchLedgerService;
  const syncOverleaf = yield* makeOverleafSync(store);
  const read = Effect.fn("ResearchReportService.read")(function* (id: ResearchProjectId) {
    return yield* Effect.try({
      try: () => store.snapshot(id),
      catch: () => new ResearchOperationError({ operation: "read report" }),
    });
  });
  const getFindingReviewState = Effect.fn("ResearchReportService.getFindingReviewState")(function* (
    id: ResearchProjectId,
  ) {
    const { findings } = yield* read(id);
    return findingReviewState(findings);
  });
  const listApprovedClaims = Effect.fn("ResearchReportService.listApprovedClaims")(function* (
    id: ResearchProjectId,
  ) {
    return (yield* getFindingReviewState(id)).approved;
  });
  const isPublishable = Effect.fn("ResearchReportService.isPublishable")(function* (
    id: ResearchProjectId,
  ) {
    return (yield* getFindingReviewState(id)).publishable;
  });
  const getReport = Effect.fn("ResearchReportService.getReport")(function* (
    id: ResearchProjectId,
    narrative?: string,
  ) {
    const s = yield* read(id);
    const runSpecHashes = yield* Effect.try({
      try: () =>
        new Map(
          store.db
            .prepare("SELECT run,hash FROM run_specs WHERE project=?")
            .all(id)
            .map((row) => [String(row.run), String(row.hash)]),
        ),
      catch: () => new ResearchOperationError({ operation: "read run specifications" }),
    });
    const html = renderReport(s, s.metrics, {
      runSpecHashes,
      template: reportNarrative(s, narrative),
      sweeps: s.sweeps,
      branchSpecs: Object.fromEntries(s.branches.flatMap((b) => (b.spec ? [[b.id, b.spec]] : []))),
    });
    return {
      html,
      snapshotRevision: s.revision,
      generatedAt: DateTime.formatIso(yield* DateTime.now),
    };
  });
  const html = Effect.fn("ResearchReportService.html")(function* (
    id: ResearchProjectId,
    narrative?: string,
  ) {
    return (yield* getReport(id, narrative)).html;
  });
  const auditProvenance = Effect.fn("ResearchReportService.auditProvenance")(function* (
    id: ResearchProjectId,
    draft?: string,
  ) {
    const snapshot = yield* read(id);
    return auditReportProvenance(snapshot, snapshot.metrics, {
      draft,
      narrative: draft === undefined ? reportNarrative(snapshot) : undefined,
    });
  });
  const trackerExport = Effect.fn("ResearchReportService.trackerExport")(function* (
    id: ResearchProjectId,
    sink: "wandb" | "mlflow",
  ) {
    const s = yield* read(id);
    return sink === "wandb"
      ? mapRunsToWandbPayloads(s, s.metrics)
      : mapRunsToMlflowPayloads(s, s.metrics);
  });
  return {
    html,
    getReport,
    syncOverleaf,
    auditProvenance,
    trackerExport,
    getFindingReviewState,
    listApprovedClaims,
    isPublishable,
  };
});
export class ResearchReportService extends Context.Service<
  ResearchReportService,
  Effect.Success<typeof make>
>()("t3/research/ResearchReportService") {}
export const layer = Layer.effect(ResearchReportService, make);
