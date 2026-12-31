import { useCanOperateResearch } from "./rpcClient";
import { researchFindingInterval } from "@t3tools/contracts/research";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  Finding,
  FindingId,
  ResearchProjectId,
  IntegrityVerdict,
} from "@t3tools/contracts/research";
import { selectMetricForRun } from "@t3tools/research-report/placeholders";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { canApproveResearchFinding } from "@t3tools/client-runtime/state/research";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Separator } from "~/components/ui/separator";
import { Textarea } from "~/components/ui/textarea";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { cn } from "~/lib/utils";

import type { ResearchWorkspaceSnapshot } from "./client";
import { isFindingReadyForReview } from "./overview.logic";
import { venueChecklist } from "./snapshot.logic";
import {
  FINDING_STATUS_LABELS,
  findingStatusBadgeVariant,
  formatMetricValue,
  INTEGRITY_VERDICT_LABELS,
  LEAN_STATUS_LABELS,
  resolveMetricPlaceholders,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  getResearchClient,
  reportMutationError,
  useResearchProjects,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

interface GateReviewViewProps {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly researchProjectId?: ResearchProjectId;
  readonly findingId: FindingId;
}

function GateReviewBody({
  environmentId,
  projectId,
  snapshot,
  finding,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | undefined;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly finding: Finding;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();

  const withMetrics = (text: string) => resolveMetricPlaceholders(text, snapshot.metrics, m);
  const defaultNote =
    finding.caveats[0] !== undefined
      ? gt`Add the critic's caveat: ${{ caveat: withMetrics(finding.caveats[0]) }}`
      : "";
  // Until it is edited, the note follows the snapshot, so it never sends numbers no longer shown.
  const [editedNote, setEditedNote] = useState<string | null>(null);
  const note = editedNote ?? defaultNote;
  const [submitting, setSubmitting] = useState(false);
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const [savingRelease, setSavingRelease] = useState(false);
  const checklist = venueChecklist(snapshot, finding);

  const setCodeRelease = (choice: "release" | "withhold" | null) => {
    setSavingRelease(true);
    void client.setCodeRelease(snapshot.project.id, choice, environmentId).then(
      () => setSavingRelease(false),
      (error) => {
        reportMutationError(error);
        setSavingRelease(false);
      },
    );
  };

  const runsById = new Map(snapshot.runs.map((run) => [run.id, run]));
  const evidenceRuns = finding.evidenceRunIds.map((id) => runsById.get(id));
  const interval = researchFindingInterval(
    finding.ciMetricRefs,
    new Set(finding.evidenceRunIds),
    finding.ciMetricRefs && runsById.get(finding.ciMetricRefs.lower.runId),
  );
  const visibleEvidence = showAllEvidence
    ? finding.evidenceRunIds
    : finding.evidenceRunIds.slice(0, 6);
  const hiddenCount = evidenceRuns.length - visibleEvidence.length;
  const landedCount = finding.critic.filter((attack) => attack.landed).length;
  const canReview = isFindingReadyForReview(finding);
  const checked = canApproveResearchFinding(finding.evidenceRunIds, snapshot.runs);
  const integrity: IntegrityVerdict = evidenceRuns.some((run) => run?.integrity === "rejected")
    ? "rejected"
    : !checked
      ? "unchecked"
      : evidenceRuns.every((run) => run?.integrity === "trusted")
        ? "trusted"
        : "preliminary";
  const canApprove = finding.status === "critic-passed" && checked;
  const handleAction = (action: "approve" | "send-back" | "reject") => {
    if (!canOperate || !canReview || submitting || (action === "approve" && !canApprove)) return;
    setSubmitting(true);
    const trimmed = note.trim() || undefined;
    const op =
      action === "approve"
        ? client.approveFinding(finding.id, trimmed, environmentId)
        : action === "send-back"
          ? client.sendBack(finding.id, trimmed, environmentId)
          : client.reject(finding.id, trimmed, environmentId);
    void op.then(
      () => setSubmitting(false),
      (error) => {
        reportMutationError(error);
        setSubmitting(false);
      },
    );
  };

  return (
    <div className="@container topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <WorkspacePageContainer width="workspace">
        <div className="grid grid-cols-1 items-start gap-x-8 gap-y-6 @[56rem]:grid-cols-[minmax(0,1fr)_18rem] @[80rem]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-5">
            {snapshot.findings.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {snapshot.findings.map((candidate) => (
                  <Button
                    key={candidate.id}
                    size="xs"
                    variant={candidate.id === finding.id ? "outline" : "ghost-muted"}
                    aria-current={candidate.id === finding.id ? "page" : undefined}
                    render={
                      projectId ? (
                        <Link
                          to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                          params={{
                            environmentId,
                            projectId,
                            findingId: candidate.id,
                          }}
                        />
                      ) : (
                        <Link
                          to="/research/$researchProjectId/gates/$findingId"
                          params={{
                            researchProjectId: snapshot.project.id,
                            findingId: candidate.id,
                          }}
                        />
                      )
                    }
                  >
                    <T>
                      Claim <Var>{candidate.label}</Var>
                    </T>
                  </Button>
                ))}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="text-base font-semibold text-foreground">
                <T>
                  Claim <Var>{finding.label}</Var>
                </T>
              </h1>
              <Badge variant={findingStatusBadgeVariant(finding.status)}>
                {m(FINDING_STATUS_LABELS[finding.status])}
              </Badge>
            </div>

            <blockquote className="max-w-[75ch] border-l-2 border-border pl-4 text-base leading-relaxed font-medium text-foreground">
              {withMetrics(finding.claim)}
            </blockquote>
            {interval ? (
              <div className="text-sm font-medium tabular-nums">
                <T>
                  Mean gain <Var>{formatMetricValue(interval.effect)}</Var> · 95% CI{" "}
                  <Var>{formatMetricValue(interval.lower)}</Var> to{" "}
                  <Var>{formatMetricValue(interval.upper)}</Var>
                </T>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                {gt`${plural({ count: finding.evidenceRunIds.length }, { one: part`${{ count: finding.evidenceRunIds.length }} run`, other: part`${{ count: finding.evidenceRunIds.length }} runs` })}`}
              </span>
              <span>
                <T>
                  scope: <Var>{withMetrics(finding.scope)}</Var>
                </T>
              </span>
              <span
                className={
                  integrity === "trusted"
                    ? "text-success-foreground"
                    : integrity === "rejected"
                      ? "text-destructive-foreground"
                      : "text-warning-foreground"
                }
              >
                <T>
                  integrity: <Var>{m(INTEGRITY_VERDICT_LABELS[integrity])}</Var>
                </T>
              </span>
            </div>

            <section aria-labelledby="critic-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-xs text-muted-foreground">
                <h2 id="critic-heading" className="text-sm font-semibold text-foreground">
                  {finding.criticModel ? (
                    <T>
                      Critic · fresh context (<Var>{finding.criticModel}</Var>)
                    </T>
                  ) : (
                    <T>Critic · fresh context, different model family</T>
                  )}
                </h2>
                <span className="tabular-nums">
                  {gt`${plural({ count: finding.critic.length }, { one: part`${{ count: finding.critic.length }} attack`, other: part`${{ count: finding.critic.length }} attacks` })} · ${{ landed: landedCount }} landed`}
                </span>
              </div>

              {finding.critic.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No attacks recorded.</T>
                </p>
              ) : null}
              <ol className="flex list-none flex-col gap-2.5 p-0 text-sm">
                {finding.critic.map((entry, idx) => (
                  <li key={entry.attack} className="flex items-baseline gap-3">
                    <span className="w-4 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">
                        {withMetrics(entry.attack)}
                      </span>{" "}
                      <span className="text-muted-foreground">{withMetrics(entry.response)}</span>
                    </div>
                    <Badge size="sm" variant={entry.landed ? "error" : "secondary"}>
                      {entry.landed ? <T>landed</T> : <T>held</T>}
                    </Badge>
                  </li>
                ))}
              </ol>

              {finding.caveats.map((caveat) => (
                <p key={caveat} className="max-w-[75ch] text-sm text-warning-foreground">
                  <T>
                    Caveat from the critic: <Var>{withMetrics(caveat)}</Var>
                  </T>
                </p>
              ))}
            </section>

            {canReview ? (
              <div className="flex max-w-[75ch] flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="gate-writer-note">
                    <T>Note to the writer</T>
                  </Label>
                  <Textarea
                    id="gate-writer-note"
                    rows={3}
                    value={note}
                    disabled={!canOperate || submitting}
                    onChange={(event) => setEditedNote(event.target.value)}
                    placeholder={gt`Add caveats, scope limits, or follow-up instructions for the writer`}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!canOperate || submitting || !canApprove}
                    onClick={() => void handleAction("approve")}
                  >
                    <T>Approve with note</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canOperate || submitting}
                    onClick={() => void handleAction("send-back")}
                  >
                    <T>Send back for more runs</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive-outline"
                    disabled={!canOperate || submitting}
                    onClick={() => void handleAction("reject")}
                  >
                    <T>Reject</T>
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <aside
            aria-label={gt`Evidence and venue checklist`}
            className="flex min-w-0 flex-col gap-4 @[56rem]:sticky @[56rem]:top-6"
          >
            {snapshot.leanClaims.length > 0 ? (
              <section
                aria-labelledby="lean-heading"
                className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
              >
                <h2 id="lean-heading" className="text-sm font-semibold text-foreground">
                  <T>Lean · formal verification</T>
                </h2>
                <div className="flex flex-col gap-2 text-sm">
                  {snapshot.leanClaims.map((claim) => (
                    <div key={claim.name} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <code className="w-44 shrink-0 font-mono text-xs text-foreground">
                        {claim.name}
                      </code>
                      <span
                        className={cn(
                          "text-xs font-medium",
                          claim.status === "proven"
                            ? "text-success-foreground"
                            : claim.status === "disproved" || claim.status === "rejected"
                              ? "text-destructive-foreground"
                              : "text-muted-foreground",
                        )}
                      >
                        {m(LEAN_STATUS_LABELS[claim.status])}
                      </span>
                      {claim.status === "open" && claim.informal ? (
                        <span className="text-xs text-muted-foreground">{claim.informal}</span>
                      ) : claim.axioms.length > 0 ? (
                        <span className="font-mono text-2xs text-muted-foreground">
                          {claim.axioms.join(", ")}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-2 text-sm">
              <div className="flex items-center justify-between px-2.5 py-2 text-xs text-muted-foreground">
                <span>
                  {gt`Evidence · ${plural({ count: finding.evidenceRunIds.length }, { one: part`${{ count: finding.evidenceRunIds.length }} run`, other: part`${{ count: finding.evidenceRunIds.length }} runs` })}`}
                </span>
                <span>
                  <T>ledger</T>
                </span>
              </div>

              <div className="grid grid-cols-1 gap-0.5 @[80rem]:grid-cols-2 @[80rem]:gap-x-4">
                {visibleEvidence.map((id) => {
                  const run = runsById.get(id);
                  const branch = snapshot.branches.find(
                    (candidate) => candidate.id === run?.branchId,
                  );
                  const metric =
                    branch?.spec && selectMetricForRun(snapshot.metrics, id, branch.spec.metric);
                  const content = (
                    <>
                      <span className="flex items-center justify-between gap-2">
                        <code className="wrap-anywhere font-mono text-2xs">{id}</code>
                        <span className="shrink-0 text-muted-foreground">
                          {m(INTEGRITY_VERDICT_LABELS[run?.integrity ?? "unchecked"])}
                        </span>
                      </span>
                      {metric ? (
                        <span className="flex justify-between gap-2 text-muted-foreground">
                          <span className="truncate">
                            {metric.name}
                            {metric.split ? ` · ${metric.split}` : ""}
                          </span>
                          <span className="font-mono text-foreground tabular-nums">
                            {formatMetricValue(metric.value)}
                          </span>
                        </span>
                      ) : null}
                    </>
                  );
                  if (!branch) {
                    return (
                      <div key={id} className="px-2.5 py-2 text-xs text-muted-foreground">
                        {content}
                      </div>
                    );
                  }
                  return (
                    <Link
                      key={id}
                      to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                      params={{
                        environmentId,
                        projectId: snapshot.project.projectId,
                        branchId: branch.id,
                      }}
                      className="flex min-w-0 flex-col gap-1 rounded-lg px-2.5 py-2 text-xs hover:bg-accent/50"
                    >
                      {content}
                    </Link>
                  );
                })}
              </div>

              {hiddenCount > 0 || showAllEvidence ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="self-start"
                  onClick={() => setShowAllEvidence((prev) => !prev)}
                >
                  {showAllEvidence ? (
                    <T>Show fewer</T>
                  ) : (
                    <T>
                      + <Var>{hiddenCount}</Var> more
                    </T>
                  )}
                </Button>
              ) : null}

              <Separator className="my-1.5" />

              <div className="flex items-center justify-between px-2.5 py-1.5 text-xs text-muted-foreground">
                <span>
                  <T>Venue checklist</T>
                </span>
                <span>
                  <T>from ledger</T>
                </span>
              </div>

              <div className="flex flex-col gap-1 px-2.5 pb-1 text-xs">
                {checklist.map((item) => (
                  <div key={item.id} className="flex items-center justify-between py-1">
                    <span className="text-foreground">
                      {item.id === "error-bars" ? (
                        <T>Error bars</T>
                      ) : item.id === "compute" ? (
                        <T>Compute cost</T>
                      ) : (
                        <T>Limitations</T>
                      )}
                    </span>
                    <span
                      className={cn(
                        "font-medium",
                        item.present ? "text-success-foreground" : "text-destructive-foreground",
                      )}
                    >
                      {item.present ? <T>included</T> : <T>missing</T>}
                    </span>
                  </div>
                ))}
                <div className="flex flex-wrap items-center justify-between gap-2 py-1">
                  <T>Code release</T>
                  <Select
                    value={snapshot.project.codeRelease ?? "undecided"}
                    disabled={!canOperate || savingRelease}
                    onValueChange={(choice) =>
                      setCodeRelease(choice === "release" || choice === "withhold" ? choice : null)
                    }
                  >
                    <SelectTrigger size="xs" variant="ghost" aria-label={gt`Code release`}>
                      <SelectValue>
                        {snapshot.project.codeRelease === "release" ? (
                          <T>Release</T>
                        ) : snapshot.project.codeRelease === "withhold" ? (
                          <T>Withhold</T>
                        ) : (
                          <T>Undecided</T>
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="undecided">
                        <T>Undecided</T>
                      </SelectItem>
                      <SelectItem value="release">
                        <T>Release</T>
                      </SelectItem>
                      <SelectItem value="withhold">
                        <T>Withhold</T>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </WorkspacePageContainer>
    </div>
  );
}

export function GateReviewView({
  environmentId: explicitEnvId,
  projectId,
  researchProjectId,
  findingId,
}: GateReviewViewProps) {
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvId);
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    researchProjectId ??
    (projectId ? projectsResource.byT3ProjectId.get(projectId)?.id : null) ??
    null;
  const resource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!environmentId) {
    return <ResearchStatePanel status="disconnected" subject="claim review" />;
  }

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="claim review"
      />
    );
  }

  if (!resource.data) {
    return (
      <ResearchStatePanel
        status={resource.status === "ready" ? "missing" : resource.status}
        error={resource.error}
        subject="claim review"
      />
    );
  }

  const finding = resource.data.findings.find((candidate) => candidate.id === findingId);

  if (!finding) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
        <p>
          <T>Claim not found in this project.</T>
        </p>
        <Button
          size="sm"
          variant="outline"
          render={
            projectId ? (
              <Link
                to="/research/env/$environmentId/projects/$projectId"
                params={{ environmentId, projectId }}
              />
            ) : (
              <Link
                to="/research/$researchProjectId"
                params={{ researchProjectId: resource.data.project.id }}
              />
            )
          }
        >
          <T>Return to project overview</T>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {resource.stale ? <ResearchStaleBanner status={resource.status} /> : null}
      <GateReviewBody
        key={JSON.stringify([environmentId, resource.data.project.id, finding.id])}
        environmentId={environmentId}
        projectId={projectId}
        snapshot={resource.data}
        finding={finding}
      />
    </div>
  );
}
