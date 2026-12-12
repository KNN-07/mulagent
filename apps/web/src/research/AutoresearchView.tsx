import { BranchRecipient } from "./ResearchThreadLinks";
import type {
  BranchId,
  EnvironmentId,
  ResearchBranch,
  ResearchProjectId,
  Run,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  GitForkIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { BestSoFarChart } from "./BestSoFarChart";
import { computeBestSoFarChart } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import {
  APPROVAL_MODE_LABELS,
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  formatShortRelativeAge,
  JOB_STATE_LABELS,
  jobStateBadgeVariant,
  projectMonogram,
  runVerdictLabel,
  runVerdictBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  getResearchClient,
  reportMutationError,
  useResearchActivity,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

function RunOutcome({ run }: { readonly run: Run }) {
  const m = useMessages();
  const state = run.status === "queued" || run.status === "cancelled" ? run.status : null;
  return (
    <Badge
      size="sm"
      variant={state ? jobStateBadgeVariant(state) : runVerdictBadgeVariant(run.verdict)}
    >
      {runVerdictLabel(run, m)}
    </Badge>
  );
}

function ActiveLoopWorkspace({
  environmentId,
  snapshot,
  branch,
  stale,
  onFork,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly stale: boolean;
  readonly onFork: (branch: ResearchBranch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId) && !stale;
  const client = getResearchClient();

  const [expandedRunId, setExpandedRunId] = useState<Run["id"] | null>(null);
  const [constraint, setConstraint] = useState("");
  const [mutating, setMutating] = useState(false);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);

  const spec = branch.spec;
  const paused = branch.paused ?? false;
  const branchRuns = snapshot.runs
    .filter((run) => run.branchId === branch.id)
    .sort((a, b) => b.number - a.number);
  const completedRuns = branchRuns.filter(
    (run) => run.status === "finished" || run.status === "failed" || run.status === "cancelled",
  );
  const runningRun = branchRuns.find((run) => run.status === "running" || run.status === "queued");
  const runningJob = runningRun
    ? (snapshot.jobs.find((job) => job.runId === runningRun.id && job.state === "running") ?? null)
    : null;
  const chart = spec ? computeBestSoFarChart(branchRuns, snapshot.metrics, spec) : null;
  const metricValues = new Map(chart?.points.map((point) => [point.runId, point.value]));
  const bestValue = chart?.bestValue ?? null;
  const keptCount = chart?.counts.kept ?? 0;
  const baselineValue = chart?.baselineValue ?? null;
  const deltaVsBaseline =
    bestValue !== null && baselineValue !== null ? bestValue - baselineValue : null;
  const deltaIsGood =
    deltaVsBaseline !== null &&
    ((spec?.higherIsBetter ?? true) ? deltaVsBaseline >= 0 : deltaVsBaseline <= 0);
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  const handleTogglePause = () => {
    if (!canOperate || mutating || branch.status !== "running") return;
    setMutating(true);
    void client.setLoopPaused(environmentId, branch.id, !paused).then(
      () => setMutating(false),
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const handleConfirmStop = () => {
    if (!canOperate || mutating) return;
    setMutating(true);
    void client.pruneBranch(branch.id, "Stopped from Autoresearch", environmentId).then(
      () => {
        setStopDialogOpen(false);
        setMutating(false);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const handleFork = () => {
    if (!canOperate || mutating) return;
    setMutating(true);
    void client.forkBranch(branch.id, undefined, environmentId).then(
      (fork) => {
        setMutating(false);
        onFork(fork);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const handleSendConstraint = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = constraint.trim();
    if (!branch.threadId || !canOperate || !trimmed || mutating) return;
    setMutating(true);
    void client.postMessage(snapshot.project.id, trimmed, branch.id, environmentId).then(
      () => {
        setConstraint("");
        setMutating(false);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const jobProgressPct =
    runningJob?.step !== undefined &&
    runningJob.totalSteps !== undefined &&
    runningJob.totalSteps > 0
      ? Math.min(100, Math.round((runningJob.step / runningJob.totalSteps) * 100))
      : null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card/40 px-4 py-2.5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="flex size-5 items-center justify-center rounded-sm bg-secondary font-mono text-2xs font-semibold text-secondary-foreground">
            {projectMonogram(snapshot.project.title)}
          </span>
          <Link
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId: snapshot.project.projectId }}
            className="font-medium text-muted-foreground hover:text-foreground"
          >
            {snapshot.project.title}
          </Link>
          <span className="text-muted-foreground">/</span>
          <span className="font-semibold text-foreground">{branch.title}</span>
          <Badge size="sm" variant={paused ? "warning" : branchStatusBadgeVariant(branch.status)}>
            {paused ? (
              <T>Paused</T>
            ) : branch.status !== "running" ? (
              m(BRANCH_STATUS_LABELS[branch.status])
            ) : branchRuns[0] ? (
              <T>
                <Var>{m(APPROVAL_MODE_LABELS[snapshot.project.approvalMode])}</Var> · Run{" "}
                <Var>{branchRuns[0].number}</Var>
              </T>
            ) : (
              m(APPROVAL_MODE_LABELS[snapshot.project.approvalMode])
            )}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {branch.status === "running" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate || mutating}
              onClick={handleTogglePause}
            >
              {paused ? <PlayIcon aria-hidden="true" /> : <PauseIcon aria-hidden="true" />}
              {paused ? <T>Resume loop</T> : <T>Pause loop</T>}
            </Button>
          ) : null}

          {branch.status === "running" ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={!canOperate || mutating}
              onClick={() => setStopDialogOpen(true)}
            >
              <SquareIcon aria-hidden="true" />
              <T>Stop</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate || mutating || !spec?.frozenAt}
              onClick={handleFork}
            >
              <GitForkIcon aria-hidden="true" />
              <T>Fork loop</T>
            </Button>
          )}
        </div>
      </div>

      <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-7xl grid-cols-1 gap-5 px-4 pt-4 pb-10 sm:px-6 @[58rem]:grid-cols-[1.35fr_1fr]">
          <div className="flex min-w-0 flex-col gap-4">
            {paused ? (
              <div className="rounded-xl border border-warning/30 bg-warning-surface/40 px-4 py-2.5 text-xs text-warning-foreground">
                <T>
                  Loop is paused: no new runs will be queued. Any already-submitted jobs will finish
                  and log to the ledger.
                </T>
              </div>
            ) : null}

            {spec ? (
              <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4">
                <p className="text-sm text-foreground">
                  {spec.hypothesis || snapshot.project.goal}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {spec.lockedEval ? (
                    <Badge size="sm" variant="outline">
                      <LockIcon aria-hidden="true" />
                      {spec.lockedEval.path} @ {spec.lockedEval.commit.slice(0, 7)}
                    </Badge>
                  ) : null}
                  {spec.stopRule ? (
                    <Badge size="sm" variant="outline">
                      <ClockIcon aria-hidden="true" />
                      {spec.stopRule}
                    </Badge>
                  ) : null}
                  {baselineValue !== null ? (
                    <Badge size="sm" variant="outline">
                      <T>
                        baseline <Var>{formatMetricCompact(baselineValue, spec.metric)}</Var>
                      </T>
                    </Badge>
                  ) : null}
                </div>
              </div>
            ) : null}

            {runningRun ? (
              <div className="flex flex-col gap-2 rounded-xl border border-info/30 bg-card p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    <T>
                      Run <Var>{runningRun.number}</Var> · <Var>{runningRun.change}</Var>
                    </T>
                  </span>
                  {runningJob?.etaMinutes !== undefined ? (
                    <span className="font-mono text-muted-foreground tabular-nums">
                      <T>
                        eta <Var>{runningJob.etaMinutes}</Var>m
                      </T>
                    </span>
                  ) : null}
                </div>
                {jobProgressPct !== null && runningJob ? (
                  <>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-muted-foreground tabular-nums">
                      <span>
                        <T>
                          step <Var>{runningJob.step ?? 0}</Var>/
                          <Var>{runningJob.totalSteps ?? 0}</Var>
                        </T>
                      </span>
                      {runningJob.gpus !== undefined ? (
                        <span>
                          <T>
                            <Var>{runningJob.gpus}</Var> GPUs
                          </T>
                        </span>
                      ) : null}
                    </div>
                    <div
                      role="progressbar"
                      aria-label={gt`Active run progress`}
                      aria-valuenow={jobProgressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
                    >
                      <div
                        className="h-full rounded-full bg-info"
                        style={{ width: `${jobProgressPct}%` }}
                      />
                    </div>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    {runningRun.status === "queued" ? (
                      m(JOB_STATE_LABELS.queued)
                    ) : (
                      <T>Job running. Step telemetry not yet reported.</T>
                    )}
                  </span>
                )}
              </div>
            ) : null}

            <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
              {branchRuns.length === 0 ? (
                <p className="p-6 text-center text-xs text-muted-foreground">
                  <T>No runs recorded on this loop yet.</T>
                </p>
              ) : (
                branchRuns.slice(0, 20).map((run) => {
                  const isExpanded = expandedRunId === run.id;
                  const val = metricValues.get(run.id);
                  return (
                    <div key={run.id} className="flex flex-col">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedRunId((current) => (current === run.id ? null : run.id))
                        }
                        className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-accent/40"
                      >
                        {isExpanded ? (
                          <ChevronDownIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <ChevronRightIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <span className="w-12 shrink-0 font-mono text-muted-foreground tabular-nums">
                          <T>
                            Run <Var>{run.number}</Var>
                          </T>
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {run.change}
                        </span>
                        <span className="shrink-0 font-mono text-foreground tabular-nums">
                          {val !== undefined ? formatMetricCompact(val, spec?.metric) : "-"}
                        </span>
                        <RunOutcome run={run} />
                      </button>

                      {isExpanded ? (
                        <div className="flex flex-col gap-1.5 wrap-anywhere border-t border-border/60 bg-background/60 px-9 py-2.5 font-mono text-xs text-muted-foreground">
                          {spec?.command ? <div>$ {spec.command}</div> : null}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <span>id: {run.id}</span>
                            <span>
                              <T>
                                <Var>{run.gpuHours.toFixed(2)}</Var> GPU-h
                              </T>
                            </span>
                            <span>{formatShortRelativeAge(run.createdAt, referenceMs)}</span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>

            <BranchRecipient
              environmentId={environmentId}
              projectId={snapshot.project.projectId}
              branch={branch}
            />
            {branch.threadId && branch.status === "running" && (
              <form
                onSubmit={handleSendConstraint}
                className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5"
              >
                <Label htmlFor="autoresearch-constraint-input" className="sr-only">
                  <T>Add a constraint or let the loop continue</T>
                </Label>
                <input
                  id="autoresearch-constraint-input"
                  type="text"
                  value={constraint}
                  onChange={(event) => setConstraint(event.target.value)}
                  disabled={!canOperate || mutating}
                  placeholder={gt`Add a constraint or guidance for the next run…`}
                  className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                />
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {m(BRANCH_STATUS_LABELS[branch.status])}
                    {paused ? ` · ${gt`paused`}` : ""}
                  </span>
                  <Button
                    type="submit"
                    size="icon-sm-pill"
                    variant="default"
                    aria-label={gt`Send constraint`}
                    disabled={!canOperate || mutating || constraint.trim().length === 0}
                  >
                    <ArrowUpIcon aria-hidden="true" />
                  </Button>
                </div>
              </form>
            )}
          </div>

          <aside
            aria-label={gt`Autoresearch metrics and ledger`}
            className="flex min-w-0 flex-col gap-4"
          >
            <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">{branch.title}</h2>
                {spec ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {spec.editable.length > 0 ? spec.editable.join(", ") : spec.metric}
                    {spec.lockedEval ? (
                      <>
                        {" · "}
                        <T>
                          <Var>{spec.lockedEval.path}</Var> locked
                        </T>
                      </>
                    ) : null}
                    {baselineValue !== null ? (
                      <>
                        {" · "}
                        <T>
                          baseline <Var>{formatMetricCompact(baselineValue, spec.metric)}</Var>
                        </T>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-2 wrap-anywhere">
                <div className="rounded-lg border border-border bg-background/70 p-2.5">
                  <div className="text-2xs text-muted-foreground">
                    {spec ? (
                      <T>
                        Best <Var>{spec.metric}</Var>
                      </T>
                    ) : (
                      <T>Best</T>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                    {formatMetricCompact(bestValue, spec?.metric)}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background/70 p-2.5">
                  <div className="text-2xs text-muted-foreground">
                    <T>vs. baseline</T>
                  </div>
                  <div
                    className={cn(
                      "mt-1 font-mono text-base font-semibold tabular-nums",
                      deltaVsBaseline === null
                        ? "text-muted-foreground"
                        : deltaIsGood
                          ? "text-success-foreground"
                          : "text-destructive-foreground",
                    )}
                  >
                    {deltaVsBaseline !== null
                      ? `${deltaVsBaseline >= 0 ? "+" : ""}${deltaVsBaseline.toFixed(4)}`
                      : "-"}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background/70 p-2.5">
                  <div className="text-2xs text-muted-foreground">
                    <T>Kept</T>
                  </div>
                  <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                    <T>
                      <Var>{keptCount}</Var> of <Var>{completedRuns.length}</Var>
                    </T>
                  </div>
                </div>
              </div>

              {spec && chart ? (
                <BestSoFarChart
                  runs={branchRuns}
                  metrics={snapshot.metrics}
                  spec={spec}
                  model={chart}
                />
              ) : null}

              <div className="rounded-lg border border-border bg-background/50 p-1.5">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <T>Run</T>
                      </TableHead>
                      <TableHead>
                        <T>Change</T>
                      </TableHead>
                      <TableHead className="text-right">{spec?.metric ?? gt`Score`}</TableHead>
                      <TableHead className="text-right">
                        <T>Verdict</T>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {branchRuns.slice(0, 8).map((run) => (
                      <TableRow key={run.id}>
                        <TableCell>
                          <span className="font-mono text-xs tabular-nums">{run.number}</span>
                        </TableCell>
                        <TableCell className="max-w-44">
                          <span className="block truncate text-xs text-foreground">
                            {run.change}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono text-xs tabular-nums">
                            {formatMetricCompact(metricValues.get(run.id), spec?.metric)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <RunOutcome run={run} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </aside>
        </div>
      </div>

      <AlertDialog open={stopDialogOpen} onOpenChange={setStopDialogOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Stop and prune this autoresearch loop?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Stopping permanently prunes branch <Var>{branch.title}</Var> so it cannot resume
                directly. All recorded runs stay in the ledger, and you can fork a new loop from
                here later.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button size="sm" variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={!canOperate || mutating}
              onClick={handleConfirmStop}
            >
              <T>Stop loop</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function SelectedLoopLoader({
  environmentId,
  researchProjectId,
  branchId,
  onFork,
}: {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId: ResearchProjectId;
  readonly branchId: BranchId;
  readonly onFork: (branch: ResearchBranch) => void;
}) {
  const snapshotResource = useResearchSnapshot(environmentId, researchProjectId);

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
        subject="autoresearch loop"
      />
    );
  }

  const branch = snapshotResource.data.branches.find((candidate) => candidate.id === branchId);
  if (!branch) {
    return <ResearchStatePanel status="missing" subject="autoresearch branch" />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}
      <ActiveLoopWorkspace
        key={`${environmentId}:${researchProjectId}:${branchId}:${branch.threadId ?? ""}`}
        environmentId={environmentId}
        snapshot={snapshotResource.data}
        branch={branch}
        stale={snapshotResource.stale}
        onFork={onFork}
      />
    </div>
  );
}

export function AutoresearchView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const activityResource = useResearchActivity(environmentId, { threadIds: [], view: "loops" });
  const projects = useResearchProjects(environmentId);
  const loops = activityResource.data?.loops ?? [];
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const activeLoop =
    (selectedKey
      ? loops.find((loop) => `${loop.researchProjectId}:${loop.branchId}` === selectedKey)
      : undefined) ??
    loops.find((loop) => loop.status === "running") ??
    loops[0] ??
    null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto [-webkit-app-region:no-drag]">
          <RefreshCwIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="shrink-0 text-sm font-semibold text-foreground">
            <T>Autoresearch</T>
          </h1>
          {activityResource.data ? (
            <Badge size="sm" variant="secondary">
              <T>
                <Var>{activityResource.data.runningLoops}</Var> running
              </T>
            </Badge>
          ) : null}

          {loops.length > 1 ? (
            <div className="ml-2 flex items-center gap-1">
              {loops.map((loop) => {
                const key = `${loop.researchProjectId}:${loop.branchId}`;
                const isSelected =
                  activeLoop !== null &&
                  `${activeLoop.researchProjectId}:${activeLoop.branchId}` === key;
                return (
                  <Button
                    key={key}
                    size="xs"
                    variant={isSelected ? "secondary" : "ghost-muted"}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedKey(key)}
                  >
                    {loop.paused ? <PauseIcon aria-hidden="true" /> : null}
                    {projects.byResearchId.get(loop.researchProjectId)?.title ??
                      loop.researchProjectId}{" "}
                    / {loop.title}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      </WorkspacePageHeader>

      {activityResource.stale ? <ResearchStaleBanner status={activityResource.status} /> : null}

      {!activityResource.data ? (
        <ResearchStatePanel
          status={activityResource.status === "ready" ? "error" : activityResource.status}
          error={activityResource.error}
          subject="autoresearch loops"
        />
      ) : !activeLoop ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <RefreshCwIcon aria-hidden="true" className="size-6 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">
            <T>No autoresearch loops yet</T>
          </h2>
          <p className="max-w-md text-xs text-muted-foreground">
            <T>
              Start a hillclimb workflow on any project to run autonomous keep-or-discard
              experiments against a locked evaluation script.
            </T>
          </p>
        </div>
      ) : (
        <SelectedLoopLoader
          environmentId={environmentId}
          researchProjectId={activeLoop.researchProjectId}
          branchId={activeLoop.branchId}
          onFork={(branch) => setSelectedKey(`${branch.researchProjectId}:${branch.id}`)}
        />
      )}
    </div>
  );
}
