import { DirectorControls } from "./DirectorControls";
import { researchBudgetRequest } from "@t3tools/client-runtime/state/research";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BranchId, Gate, ResearchProjectId } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { part, plural, msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { ArrowRightIcon, FlaskConicalIcon, LibraryIcon, PlayIcon, SearchIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { BestSoFarChart } from "./BestSoFarChart";
import { BudgetRequestSummary } from "./BudgetRequestSummary";
import type { ResearchWorkspaceSnapshot } from "./client";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import { LiteraturePanel } from "./LiteraturePanel";
import {
  deriveBranchBestResult,
  deriveNeedsYouItems,
  deriveProjectAgentNodes,
  deriveProjectComputeBreakdown,
  deriveProjectOverviewStats,
  deriveRecentActivityFeed,
  isDormantResearchProject,
  listSpecBranches,
  resolveProjectStatus,
  type ProjectStatusKind,
} from "./overview.logic";
import {
  APPROVAL_MODE_LABELS,
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  formatMetricDelta,
  formatShortRelativeAge,
  LEAN_STATUS_LABELS,
  LINEAGE_LANE_BG,
  NODE_STATUS_LABELS,
  nodeStatusBadgeVariant,
  resolveMetricPlaceholders,
  type ResearchBadgeVariant,
} from "./researchPresentation";
import { PlanView } from "./PlanView";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  errorMessage as describeError,
  getResearchClient,
  reportMutationError,
  useResearchBackends,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

interface ProjectOverviewViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly explicitResearchProjectId?: ResearchProjectId;
}

const PROJECT_STATUS_META: Record<
  ProjectStatusKind,
  { readonly label: string | Msg; readonly variant: ResearchBadgeVariant }
> = {
  dormant: {
    label: msg({ context: "research project status" })`Ready to start`,
    variant: "outline",
  },
  "review-gate": {
    label: msg({ context: "research project status" })`At review gate`,
    variant: "warning",
  },
  "waiting-question": {
    label: msg({ context: "research project status" })`Waiting on you`,
    variant: "warning",
  },
  running: {
    label: msg({ context: "research project status" })`Running`,
    variant: "info",
  },
  failed: { label: NODE_STATUS_LABELS.failed, variant: "error" },
  pending: { label: NODE_STATUS_LABELS.pending, variant: "outline" },
  done: {
    label: msg({ context: "research project status" })`Done`,
    variant: "success",
  },
};

function LiteratureSection({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const gt = useGT();
  const papers = snapshot.literature ?? [];
  return (
    <section
      aria-labelledby="overview-literature-heading"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex min-w-0 items-center gap-3">
        <LibraryIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <h2 id="overview-literature-heading" className="text-sm font-semibold text-foreground">
            <T>Literature</T>
          </h2>
          <p className="text-xs text-muted-foreground">
            {papers.length
              ? gt`${plural({ count: papers.length }, { one: part`${{ count: papers.length }} paper`, other: part`${{ count: papers.length }} papers` })} saved in this project`
              : gt`Find related work, or a paper worth reproducing.`}
          </p>
        </div>
      </div>
      <LiteraturePanel
        environmentId={environmentId}
        savedPapers={papers}
        trigger={
          <Button size="sm" variant="outline">
            <SearchIcon aria-hidden="true" />
            <T>Browse papers</T>
          </Button>
        }
      />
    </section>
  );
}

function DormantActivationCard({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();

  const [question, setQuestion] = useState("");
  const [uncappedCompute, setUncappedCompute] = useState(snapshot.project.uncappedCompute ?? false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!canOperate || !trimmed || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    void client.activateProject(environmentId, snapshot.project.id, trimmed, uncappedCompute).then(
      () => {
        setSubmitting(false);
      },
      (error) => {
        const msgText = error instanceof Error ? error.message : String(error);
        setErrorMessage(msgText);
        reportMutationError(error);
        setSubmitting(false);
      },
    );
  };

  return (
    <section
      aria-labelledby="dormant-research-heading"
      className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FlaskConicalIcon aria-hidden="true" className="size-4 text-info-foreground" />
          <span className="text-xs font-medium text-muted-foreground">
            <T>Research project</T>
          </span>
          <Badge size="sm" variant="outline">
            {m(APPROVAL_MODE_LABELS[snapshot.project.approvalMode])}
          </Badge>
        </div>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {uncappedCompute ? (
            <T>Uncapped compute</T>
          ) : (
            <T>
              Cap: <Var>{snapshot.project.budget.gpuHours}</Var> GPU-h · $
              <Var>{snapshot.project.budget.usd}</Var>
            </T>
          )}
        </span>
      </div>

      <div>
        <h1 id="dormant-research-heading" className="text-xl font-semibold text-foreground">
          <T>Set your research question</T>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <T>
            Define what you want to investigate in <Var>{snapshot.project.title}</Var>. MulAgent
            will plan hypotheses, lock evaluation specs, and log every experiment run to the ledger.
          </T>
        </p>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <Label htmlFor="research-question-input" className="sr-only">
          <T>Research question</T>
        </Label>
        <div className="rounded-xl border border-border bg-background p-3 text-sm text-foreground focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
          <Textarea
            id="research-question-input"
            unstyled
            rows={3}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder={gt`e.g. Does latent planning hold beyond the training horizon?`}
            disabled={!canOperate || submitting}
          />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
          <div className="min-w-0 flex-1">
            <Label htmlFor="dormant-research-uncapped">
              <T>No compute cap</T>
            </Label>
            {uncappedCompute ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                <T>
                  Jobs won't be blocked by GPU-hour or dollar limits. The weekly LLM cap still
                  applies.
                </T>
              </p>
            ) : null}
          </div>
          <Switch
            id="dormant-research-uncapped"
            size="sm"
            checked={uncappedCompute}
            onCheckedChange={setUncappedCompute}
            disabled={!canOperate || submitting}
          />
        </div>

        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {errorMessage}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            {!canOperate ? (
              <T>Read-only session. Operator permission is required to start research.</T>
            ) : (
              <T>
                Workflow: <Var>{snapshot.project.workflow}</Var>
              </T>
            )}
          </span>
          <Button
            type="submit"
            size="sm"
            variant="default"
            disabled={!canOperate || submitting || question.trim().length === 0}
          >
            <PlayIcon aria-hidden="true" />
            {submitting ? <T>Starting research…</T> : <T>Start research</T>}
          </Button>
        </div>
      </form>
    </section>
  );
}

function ProjectComputeCapControls({
  environmentId,
  project,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: ResearchWorkspaceSnapshot["project"];
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const client = getResearchClient();
  const isUncapped = project.uncappedCompute === true;

  const [savingSpend, setSavingSpend] = useState(false);
  const [editingCap, setEditingCap] = useState<{ gpuHours: string; usd: string } | null>(null);
  const [spendError, setSpendError] = useState<string | null>(null);

  const saveToggle = (
    setting:
      | { uncappedCompute: boolean }
      | { stopOnNonFinite: boolean }
      | { directorWorkers: number },
  ) => {
    if (!canOperate || savingSpend) return;
    setSavingSpend(true);
    setSpendError(null);
    if ("uncappedCompute" in setting && setting.uncappedCompute) setEditingCap(null);
    void client.setSpendSettings(project.projectId, setting, environmentId).then(
      () => setSavingSpend(false),
      (error) => {
        setSpendError(describeError(error));
        setSavingSpend(false);
      },
    );
  };

  const handleSaveCap = (event: FormEvent) => {
    event.preventDefault();
    if (!canOperate || savingSpend || !editingCap) return;
    const gpuHours = Number(editingCap.gpuHours);
    const usd = Number(editingCap.usd);
    if (!Number.isFinite(gpuHours) || gpuHours < 0 || !Number.isFinite(usd) || usd < 0) {
      setSpendError(gt`Enter non-negative numbers for GPU-hours and USD caps.`);
      return;
    }
    setSavingSpend(true);
    setSpendError(null);
    void client.setSpendSettings(project.projectId, { gpuHours, usd }, environmentId).then(
      () => {
        setEditingCap(null);
        setSavingSpend(false);
      },
      (error) => {
        setSpendError(describeError(error));
        setSavingSpend(false);
      },
    );
  };

  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="overview-uncapped-compute">
          <T>No compute cap</T>
        </Label>
        <Switch
          id="overview-uncapped-compute"
          size="sm"
          checked={isUncapped}
          disabled={!canOperate || savingSpend}
          onCheckedChange={(uncappedCompute) => saveToggle({ uncappedCompute })}
        />
      </div>

      {isUncapped ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Jobs won't be blocked by GPU-hour or dollar limits. The weekly LLM cap still applies.
          </T>
        </p>
      ) : editingCap ? (
        <form onSubmit={handleSaveCap} className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="overview-cap-gpu-hours">
                <T>GPU-hours cap</T>
              </Label>
              <Input
                id="overview-cap-gpu-hours"
                type="number"
                required
                min={0}
                step="any"
                size="sm"
                font="mono"
                disabled={savingSpend}
                value={editingCap.gpuHours}
                onChange={(event) => setEditingCap({ ...editingCap, gpuHours: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="overview-cap-usd">
                <T>Compute USD cap</T>
              </Label>
              <Input
                id="overview-cap-usd"
                type="number"
                required
                min={0}
                step="any"
                size="sm"
                font="mono"
                disabled={savingSpend}
                value={editingCap.usd}
                onChange={(event) => setEditingCap({ ...editingCap, usd: event.target.value })}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={savingSpend}
              onClick={() => {
                setEditingCap(null);
                setSpendError(null);
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="xs" disabled={!canOperate || savingSpend}>
              <T>Save cap</T>
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-mono text-muted-foreground tabular-nums">
            <T>
              Cap: <Var>{project.budget.gpuHours}</Var> GPU-h · $<Var>{project.budget.usd}</Var>
            </T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={!canOperate || savingSpend}
            onClick={() => {
              setSpendError(null);
              setEditingCap({
                gpuHours: String(project.budget.gpuHours),
                usd: String(project.budget.usd),
              });
            }}
          >
            <T>Edit cap</T>
          </Button>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="overview-stop-nonfinite">
          <T>Stop runs on NaN or infinity</T>
        </Label>
        <Switch
          id="overview-stop-nonfinite"
          size="sm"
          checked={project.stopOnNonFinite ?? false}
          disabled={!canOperate || savingSpend}
          onCheckedChange={(stopOnNonFinite) => saveToggle({ stopOnNonFinite })}
        />
      </div>
      <DirectorControls
        workers={project.directorWorkers ?? 0}
        disabled={!canOperate || savingSpend}
        onChange={(directorWorkers) => saveToggle({ directorWorkers })}
      />
      {spendError ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {spendError}
        </p>
      ) : null}
    </div>
  );
}

function ActiveProjectOverviewBody({
  environmentId,
  projectId,
  snapshot,
  stale,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly stale: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();
  const backendsResource = useResearchBackends(environmentId);

  const specBranches = listSpecBranches(snapshot);
  const [selectedBranchId, setSelectedBranchId] = useState<BranchId | null>(
    specBranches[0]?.id ?? null,
  );
  const [activeGateId, setActiveGateId] = useState<Gate["id"] | null>(null);
  const statusKind = resolveProjectStatus(snapshot);
  const statusMeta = PROJECT_STATUS_META[statusKind];
  const needsYouItems = deriveNeedsYouItems(snapshot);
  const stats = deriveProjectOverviewStats(snapshot);
  const bestSummary = deriveBranchBestResult(snapshot, selectedBranchId);
  const computeRows = deriveProjectComputeBreakdown(snapshot, backendsResource.data ?? []);
  const agentNodes = deriveProjectAgentNodes(snapshot).slice(0, 8);
  const activityFeed = deriveRecentActivityFeed(snapshot, 6, m);

  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);
  const startedAge = formatShortRelativeAge(snapshot.project.createdAt, referenceMs);
  const activeGate = activeGateId
    ? (snapshot.gates.find((gate) => gate.id === activeGateId && gate.status === "open") ?? null)
    : null;

  const isUncapped = snapshot.project.uncappedCompute === true;
  const budgetPct =
    stats.budgetGpuHours > 0
      ? Math.min(100, Math.round((stats.spentGpuHours / stats.budgetGpuHours) * 100))
      : 0;
  const maxBackendGpuHours = isUncapped
    ? Math.max(computeRows[0]?.gpuHours ?? 1, 0.1)
    : Math.max(stats.budgetGpuHours, computeRows[0]?.gpuHours ?? 1);

  const selectedBranchRuns = bestSummary
    ? snapshot.runs.filter((run) => run.branchId === bestSummary.branch.id)
    : [];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 @[48rem]:grid-cols-2">
        <section
          aria-labelledby="overview-question-heading"
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <span>
                  <T>Research question</T>
                </span>
                <Badge size="sm" variant={statusMeta.variant}>
                  {m(statusMeta.label)}
                </Badge>
              </div>
              {snapshot.project.createdAt ? (
                <span className="tabular-nums">
                  {startedAge === "now" ? (
                    <T>started just now</T>
                  ) : (
                    <T>
                      started <Var>{startedAge}</Var> ago
                    </T>
                  )}
                </span>
              ) : null}
            </div>

            <h1
              id="overview-question-heading"
              className="text-lg leading-snug font-semibold wrap-anywhere text-foreground"
            >
              {snapshot.project.goal}
            </h1>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>{m(APPROVAL_MODE_LABELS[snapshot.project.approvalMode])}</span>
              <span>·</span>
              <span>{snapshot.project.workflow}</span>
              {isUncapped ? (
                <>
                  <span>·</span>
                  <span>
                    <T>Uncapped compute</T>
                  </span>
                </>
              ) : null}
            </div>
          </div>

          {snapshot.nodes.length > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                <span className="font-medium text-foreground">
                  <T>Workflow</T>
                </span>
                <span className="ml-2 tabular-nums">
                  {snapshot.workflowStepCompleted} / {snapshot.workflowStepTotal}
                </span>
                <span
                  aria-hidden="true"
                  className="mt-2 flex h-1.5 gap-px overflow-hidden rounded-full bg-secondary"
                >
                  {snapshot.nodes.map((node) => (
                    <span
                      key={node.id}
                      className={cn(
                        "flex-1",
                        node.status === "done"
                          ? "bg-success"
                          : node.status === "running"
                            ? "bg-info"
                            : node.status.startsWith("waiting")
                              ? "bg-warning"
                              : node.status === "failed"
                                ? "bg-destructive"
                                : node.status === "pending"
                                  ? "bg-secondary"
                                  : "bg-muted-foreground/50",
                      )}
                    />
                  ))}
                </span>
              </summary>
              <ol className="mt-2 divide-y divide-border">
                {snapshot.nodes.map((node) => (
                  <li key={node.id} className="flex items-start justify-between gap-2 py-2">
                    <div className="min-w-0 wrap-anywhere">
                      {node.title}
                      {node.summary ? (
                        <p className="mt-1 text-muted-foreground">{node.summary}</p>
                      ) : null}
                    </div>
                    <Badge size="sm" variant={nodeStatusBadgeVariant(node.status)}>
                      {m(NODE_STATUS_LABELS[node.status])}
                    </Badge>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </section>

        <section
          aria-labelledby="overview-needs-you-heading"
          className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <h2
              id="overview-needs-you-heading"
              className="inline-flex items-center gap-2 font-medium text-foreground"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-full",
                  needsYouItems.length > 0 ? "bg-warning" : "bg-muted-foreground/40",
                )}
              />
              <T>Needs you</T>
            </h2>
            <span className="text-muted-foreground tabular-nums">
              {gt`${plural({ count: needsYouItems.length }, { one: part`${{ count: needsYouItems.length }} item`, other: part`${{ count: needsYouItems.length }} items` })}`}
            </span>
          </div>

          {needsYouItems.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/50 px-3 py-4 text-xs text-muted-foreground">
              <T>Nothing waiting for approval or input right now.</T>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {needsYouItems.map((item) => {
                if (item.kind === "pending-edit") {
                  const { branch, edit } = item;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-surface/40 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="wrap-anywhere font-medium text-foreground">
                          <T>
                            Changes to keep or undo · <Var>{branch.label}</Var>
                          </T>
                        </div>
                        <div className="mt-0.5 wrap-anywhere text-muted-foreground tabular-nums">
                          {gt`${plural({ count: edit.filesChanged }, { one: part`${{ count: edit.filesChanged }} file changed`, other: part`${{ count: edit.filesChanged }} files changed` })}`}{" "}
                          <span dir="ltr" className="font-mono">
                            +{edit.additions} −{edit.deletions}
                          </span>
                        </div>
                      </div>
                      <Button
                        size="xs"
                        variant="default"
                        render={
                          <Link
                            to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                            params={{ environmentId, projectId, branchId: branch.id }}
                          />
                        }
                      >
                        <T>Review</T>
                      </Button>
                    </div>
                  );
                }
                const budgetRequest =
                  item.kind === "gate-question"
                    ? researchBudgetRequest(item.gate, snapshot)
                    : undefined;
                return item.kind === "finding-review" ? (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-surface/40 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="wrap-anywhere text-xs font-medium text-foreground">
                        <T>
                          Review gate · claim <Var>{item.finding.label}</Var>
                        </T>
                      </div>
                      <div className="mt-0.5 line-clamp-2 wrap-anywhere text-xs text-muted-foreground">
                        {resolveMetricPlaceholders(item.finding.claim, snapshot.metrics, m)}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="default"
                      render={
                        <Link
                          to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                          params={{ environmentId, projectId, findingId: item.finding.id }}
                        />
                      }
                    >
                      <T>Review</T>
                    </Button>
                  </div>
                ) : (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning-surface/40 px-3 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="wrap-anywhere text-xs font-medium text-foreground">
                          {item.gate.title}
                        </div>
                        {budgetRequest ? (
                          <BudgetRequestSummary request={budgetRequest} />
                        ) : item.gate.body ? (
                          <div
                            className={cn(
                              "mt-0.5 wrap-anywhere text-xs text-muted-foreground",
                              activeGate?.id === item.gate.id
                                ? "whitespace-pre-wrap"
                                : "line-clamp-2",
                            )}
                          >
                            {item.gate.body}
                          </div>
                        ) : null}
                      </div>
                      <Button
                        size="xs"
                        variant={activeGate?.id === item.gate.id ? "outline" : "default"}
                        aria-expanded={activeGate?.id === item.gate.id}
                        onClick={() =>
                          setActiveGateId((current) =>
                            current === item.gate.id ? null : item.gate.id,
                          )
                        }
                      >
                        {activeGate?.id === item.gate.id ? <T>Close</T> : <T>Answer</T>}
                      </Button>
                    </div>
                    {activeGate?.id === item.gate.id ? (
                      <DecisionQuestionCard
                        gate={activeGate}
                        snapshot={snapshot}
                        environmentId={environmentId}
                        compact
                        embedded
                        onAnswer={async (optionIds, note) => {
                          await client.answerGate(activeGate.id, optionIds, note, environmentId);
                          setActiveGateId(null);
                        }}
                        onSkip={async () => {
                          await client.skipGate(activeGate.id, environmentId);
                          setActiveGateId(null);
                        }}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section
        aria-label={gt`Project metrics summary`}
        className="grid grid-cols-2 gap-4 @[48rem]:grid-cols-4"
      >
        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span>
              <T>Best kept result</T>
            </span>
            {bestSummary?.bestRun ? (
              <Link
                to="/research/env/$environmentId/projects/$projectId/experiments"
                params={{ environmentId, projectId }}
                hash={`run-${bestSummary.bestRun.id}`}
                className="min-w-0 truncate font-mono text-2xs text-muted-foreground hover:text-foreground"
              >
                #{bestSummary.bestRun.number}
              </Link>
            ) : null}
          </div>
          <div className="text-lg font-semibold sm:text-2xl text-foreground tabular-nums">
            {bestSummary && bestSummary.bestValue !== null
              ? formatMetricCompact(bestSummary.bestValue, bestSummary.spec.metric)
              : "-"}
          </div>
          <div className="wrap-anywhere text-xs text-muted-foreground tabular-nums">
            {bestSummary ? (
              bestSummary.deltaVsBaseline !== null ? (
                <span
                  className={
                    (
                      bestSummary.spec.higherIsBetter
                        ? bestSummary.deltaVsBaseline >= 0
                        : bestSummary.deltaVsBaseline <= 0
                    )
                      ? "text-success-foreground"
                      : "text-destructive-foreground"
                  }
                >
                  {bestSummary.spec.metric} ·{" "}
                  {formatMetricDelta(bestSummary.deltaVsBaseline, bestSummary.spec.metric)}
                </span>
              ) : (
                <span>
                  {bestSummary.spec.metric} ·{" "}
                  {gt`${plural({ count: bestSummary.measuredRunsCount }, { one: part`${{ count: bestSummary.measuredRunsCount }} run`, other: part`${{ count: bestSummary.measuredRunsCount }} runs` })}`}
                </span>
              )
            ) : (
              <T>No measured runs yet</T>
            )}
          </div>
        </div>

        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-3 sm:p-4">
          <span className="text-xs text-muted-foreground">
            <T>Claims</T>
          </span>
          <div className="text-lg font-semibold sm:text-2xl text-foreground tabular-nums">
            <T>
              <Var>{stats.claimsApproved}</Var> approved
            </T>
          </div>
          <div className="wrap-anywhere text-xs text-muted-foreground tabular-nums">
            <T>
              <Var>{stats.claimsRejected}</Var> rejected · <Var>{stats.claimsAtGate}</Var> at the
              gate
            </T>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-3 sm:p-4">
          <span className="text-xs text-muted-foreground">
            <T>Branches</T>
          </span>
          <div className="text-lg font-semibold sm:text-2xl text-foreground tabular-nums">
            {stats.branchesTotal}
          </div>
          <div className="wrap-anywhere text-xs text-muted-foreground tabular-nums">
            <T>
              <Var>{stats.branchesWaiting}</Var> waiting · <Var>{stats.branchesPruned}</Var> pruned
            </T>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-3 sm:p-4">
          <span className="text-xs text-muted-foreground">
            <T>Budget</T>
          </span>
          <div className="text-lg font-semibold sm:text-2xl text-foreground tabular-nums">
            <T>
              <Var>{stats.spentGpuHours.toFixed(1)}</Var> GPU-h
            </T>
          </div>
          {isUncapped ? (
            <span className="text-xs text-muted-foreground">
              <T>Uncapped</T>
            </span>
          ) : (
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                <T>
                  of <Var>{stats.budgetGpuHours}</Var> GPU-h
                </T>
              </span>
              <div
                role="progressbar"
                aria-label={gt`GPU-hour budget spent`}
                aria-valuenow={budgetPct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className={cn("h-full rounded-full", budgetPct >= 90 ? "bg-warning" : "bg-info")}
                  style={{ width: `${budgetPct}%` }}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 @[48rem]:grid-cols-2 @[80rem]:grid-cols-4">
        <section
          aria-labelledby="overview-chart-heading"
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 @[80rem]:col-span-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 id="overview-chart-heading" className="text-sm font-semibold text-foreground">
                {bestSummary ? (
                  <T>
                    Best <Var>{bestSummary.spec.metric}</Var>
                  </T>
                ) : (
                  <T>Experiment progress</T>
                )}
              </h2>
              {bestSummary ? (
                <p className="text-xs text-muted-foreground">
                  {bestSummary.branch.label} · {bestSummary.branch.title}
                  {bestSummary.spec.lockedEval
                    ? ` · ${bestSummary.spec.lockedEval.path} @ ${bestSummary.spec.lockedEval.commit.slice(0, 7)}`
                    : ""}
                </p>
              ) : null}
            </div>

            {specBranches.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1">
                {specBranches.map((candidate) => (
                  <Button
                    key={candidate.id}
                    size="xs"
                    variant={bestSummary?.branch.id === candidate.id ? "secondary" : "ghost-muted"}
                    onClick={() => setSelectedBranchId(candidate.id)}
                  >
                    {candidate.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          {bestSummary ? (
            <BestSoFarChart
              key={bestSummary.branch.id}
              runs={selectedBranchRuns}
              metrics={snapshot.metrics}
              spec={bestSummary.spec}
              scopeLabel={bestSummary.spec.splitId}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-8 text-xs text-muted-foreground">
              <T>Charts appear once a branch freezes an evaluation spec and logs runs.</T>
            </div>
          )}
        </section>

        <section
          aria-labelledby="overview-compute-heading"
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id="overview-compute-heading" className="text-sm font-semibold text-foreground">
              <T>Compute</T>
            </h2>
            <Link
              to="/research/env/$environmentId/compute"
              params={{ environmentId }}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <T>Manage</T>
            </Link>
          </div>

          {computeRows.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No compute usage recorded for runs yet.</T>
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {computeRows.map((row) => {
                const pct =
                  maxBackendGpuHours > 0
                    ? Math.min(100, Math.round((row.gpuHours / maxBackendGpuHours) * 100))
                    : 0;
                return (
                  <div key={row.backendId} className="flex flex-col gap-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-foreground">{row.label}</span>
                      <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                        <T>
                          <Var>{row.gpuHours.toFixed(1)}</Var> GPU-h
                        </T>
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                      <div className="h-full rounded-full bg-info" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <ProjectComputeCapControls
            key={snapshot.project.id}
            environmentId={environmentId}
            project={snapshot.project}
            canOperate={canOperate}
          />
        </section>

        <section
          aria-labelledby="overview-activity-heading"
          className="order-1 flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-4 @[80rem]:order-none"
        >
          <div className="flex items-center justify-between gap-2 pb-1">
            <h2 id="overview-activity-heading" className="text-sm font-semibold text-foreground">
              <T>Recent activity</T>
            </h2>
            <Link
              to="/research/env/$environmentId/projects/$projectId/experiments"
              params={{ environmentId, projectId }}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <T>Experiment log</T>
              <ArrowRightIcon aria-hidden="true" className="size-3" />
            </Link>
          </div>

          {activityFeed.length === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">
              <T>No timestamped events recorded yet.</T>
            </p>
          ) : (
            <div className="flex flex-col divide-y divide-border/60">
              {activityFeed.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        item.tone === "success"
                          ? "bg-success"
                          : item.tone === "warning"
                            ? "bg-warning"
                            : item.tone === "error"
                              ? "bg-destructive"
                              : item.tone === "info"
                                ? "bg-info"
                                : "bg-muted-foreground",
                      )}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">{item.title}</div>
                      <div className="mt-0.5 truncate text-muted-foreground">{item.subtitle}</div>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    {formatShortRelativeAge(item.timestamp, referenceMs)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          aria-labelledby="overview-branches-heading"
          className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 @[80rem]:col-span-2"
        >
          <div className="flex items-center justify-between gap-2 pb-1">
            <h2 id="overview-branches-heading" className="text-sm font-semibold text-foreground">
              <T>Hypotheses and branches</T>
            </h2>
            <Link
              to="/research/env/$environmentId/projects/$projectId/lineage"
              params={{ environmentId, projectId }}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <T>Lineage</T>
            </Link>
          </div>

          {snapshot.branches.length === 0 && snapshot.leanClaims.length === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">
              <T>No branches created yet.</T>
            </p>
          ) : (
            <div className="flex flex-col divide-y divide-border/60">
              {snapshot.branches.map((branch, idx) => {
                const tone =
                  branch.kind === "lean"
                    ? "success"
                    : branch.status === "pruned"
                      ? "muted"
                      : idx % 2 === 0
                        ? "info"
                        : "guest";
                return (
                  <Link
                    key={branch.id}
                    to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                    params={{ environmentId, projectId, branchId: branch.id }}
                    className="flex items-center justify-between gap-3 py-2.5 text-xs transition-colors hover:bg-accent/30"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className={cn("h-0.5 w-3 shrink-0 rounded-full", LINEAGE_LANE_BG[tone])}
                      />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">
                          {branch.label} · {branch.title}
                        </div>
                        <div className="mt-0.5 truncate text-muted-foreground">
                          {branch.spec?.hypothesis || branch.killRule || branch.rung}
                        </div>
                      </div>
                    </div>
                    <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
                      {m(BRANCH_STATUS_LABELS[branch.status])}
                    </Badge>
                  </Link>
                );
              })}

              {snapshot.leanClaims.map((claim) => (
                <div
                  key={claim.name}
                  className="flex items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="h-0.5 w-3 shrink-0 rounded-full bg-success"
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">{claim.name}</div>
                      <div className="mt-0.5 truncate text-muted-foreground">{claim.informal}</div>
                    </div>
                  </div>
                  <Badge size="sm" variant={claim.status === "proven" ? "success" : "secondary"}>
                    {m(LEAN_STATUS_LABELS[claim.status])}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          aria-labelledby="overview-nodes-heading"
          className="order-1 flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-4 @[48rem]:col-span-2 @[80rem]:order-none"
        >
          <h2 id="overview-nodes-heading" className="pb-1 text-sm font-semibold text-foreground">
            <T>Workflow nodes on this project</T>
          </h2>
          {agentNodes.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No active workflow nodes.</T>
            </p>
          ) : (
            <div className="flex flex-col divide-y divide-border/60">
              {agentNodes.map((node) => (
                <div
                  key={node.id}
                  className="flex items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{node.title}</div>
                    <div className="mt-0.5 truncate text-muted-foreground">
                      {[node.agent, node.summary].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <Badge size="sm" variant={nodeStatusBadgeVariant(node.status)}>
                    {m(NODE_STATUS_LABELS[node.status])}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className="@[48rem]:col-span-2 @[80rem]:col-span-4">
          <LiteratureSection environmentId={environmentId} snapshot={snapshot} />
        </div>

        {bestSummary ? (
          <div className="min-w-0 rounded-xl border border-border bg-card p-4 @[48rem]:col-span-2 @[80rem]:col-span-4">
            <PlanView
              key={JSON.stringify([environmentId, bestSummary.branch.id])}
              environmentId={environmentId}
              snapshot={snapshot}
              branch={bestSummary.branch}
              stale={stale}
              heading={
                <h2 className="text-sm font-semibold wrap-anywhere text-foreground">
                  <T>
                    Plan for{" "}
                    <Var>
                      <Link
                        to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                        params={{ environmentId, projectId, branchId: bestSummary.branch.id }}
                        className="hover:underline"
                      >
                        <bdi>{bestSummary.branch.label}</bdi> ·{" "}
                        <bdi>{bestSummary.branch.title}</bdi>
                      </Link>
                    </Var>
                  </T>
                </h2>
              }
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ProjectOverviewView({
  environmentId,
  projectId,
  explicitResearchProjectId,
}: ProjectOverviewViewProps) {
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    explicitResearchProjectId ?? projectsResource.byT3ProjectId.get(projectId)?.id ?? null;
  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="research project"
      />
    );
  }

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
        subject="project overview"
      />
    );
  }

  const snapshot = snapshotResource.data;
  const dormant = isDormantResearchProject(snapshot.project);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}
      <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="workspace" className="gap-4">
          {dormant ? (
            <div
              key={JSON.stringify([environmentId, snapshot.project.id])}
              className="mx-auto flex w-full max-w-2xl flex-col gap-4"
            >
              <DormantActivationCard environmentId={environmentId} snapshot={snapshot} />
              <LiteratureSection environmentId={environmentId} snapshot={snapshot} />
            </div>
          ) : (
            <ActiveProjectOverviewBody
              key={JSON.stringify([environmentId, snapshot.project.id])}
              environmentId={environmentId}
              projectId={projectId}
              snapshot={snapshot}
              stale={snapshotResource.stale}
            />
          )}
        </WorkspacePageContainer>
      </div>
    </div>
  );
}
