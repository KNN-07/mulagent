import { type Finding, type ResearchProjectId, ResearchOperationError } from "@t3tools/contracts";
import {
  auditReportProvenance,
  listApprovedClaims as approvedClaims,
  renderReport,
  mapRunsToWandbPayloads,
  mapRunsToMlflowPayloads,
} from "@t3tools/research-report";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";

export function findingReviewState(findings: readonly Finding[]) {
  const approved = approvedClaims(findings);
  const rejected = findings.filter((finding) => finding.status === "rejected");
  const pending = findings.filter(
    (finding) => finding.status !== "approved" && finding.status !== "rejected",
  );
  return { approved, rejected, pending, publishable: pending.length === 0 };
}

const make = Effect.gen(function* () {
  const store = yield* ResearchLedgerService.ResearchLedgerService;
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
  const html = Effect.fn("ResearchReportService.html")(function* (
    id: ResearchProjectId,
    narrative?: string,
  ) {
    const s = yield* read(id);
    const review = findingReviewState(s.findings);
    const writer = s.nodes.findLast((node) => node.agent === "writer");
    const template = review.publishable
      ? (narrative ?? (writer?.status === "done" ? writer.summary : undefined))
      : undefined;
    return renderReport(s, s.metrics, {
      template,
      sweeps: s.sweeps,
      branchSpecs: Object.fromEntries(s.branches.flatMap((b) => (b.spec ? [[b.id, b.spec]] : []))),
    });
  });
  const auditProvenance = Effect.fn("ResearchReportService.auditProvenance")(function* (
    id: ResearchProjectId,
    draft?: string,
  ) {
    const snapshot = yield* read(id);
    return auditReportProvenance(snapshot, snapshot.metrics, draft);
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
