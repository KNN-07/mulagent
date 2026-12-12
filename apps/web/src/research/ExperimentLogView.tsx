import type {
  EnvironmentId,
  ProjectId,
  ResearchProjectId,
  Run,
  RunVerdict,
} from "@t3tools/contracts";
import { groupMetricsByRun, selectMetricForRun } from "@t3tools/research-report/placeholders";
import { Link, useLocation } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  ShieldCheckIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { Fragment, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";

import type { ResearchWorkspaceSnapshot } from "./client";
import { LiveRunMonitor } from "./LiveRunMonitor";
import {
  formatMetricCompact,
  formatShortRelativeAge,
  INTEGRITY_VERDICT_LABELS,
  runVerdictLabel,
  runVerdictBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { useResearchActivity, useResearchProjects, useResearchSnapshot } from "./researchStore";

type VerdictFilter = "all" | RunVerdict;

export function GlobalExperimentLogView({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const activityResource = useResearchActivity(environmentId, { threadIds: [], view: "log" });
  const projectsResource = useResearchProjects(environmentId);

  const [query, setQuery] = useState("");
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");

  const runs = activityResource.data?.recentRuns ?? [];
  const normalizedQuery = query.trim().toLowerCase();
  const filteredRuns = runs.filter((run) => {
    if (verdictFilter !== "all" && run.verdict !== verdictFilter) return false;
    if (!normalizedQuery) return true;
    const projectTitle =
      projectsResource.byResearchId.get(run.researchProjectId)?.title.toLowerCase() ?? "";
    return (
      run.change.toLowerCase().includes(normalizedQuery) ||
      run.runId.toLowerCase().includes(normalizedQuery) ||
      projectTitle.includes(normalizedQuery)
    );
  });
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <FileSpreadsheetIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <h1 className="text-sm font-semibold text-foreground">
            <T>Experiment log</T>
          </h1>
          <Badge size="sm" variant="secondary">
            <T>Most recent 50</T>
          </Badge>
        </div>
      </WorkspacePageHeader>

      {activityResource.stale ? <ResearchStaleBanner status={activityResource.status} /> : null}

      {!activityResource.data ? (
        <ResearchStatePanel
          status={activityResource.status === "ready" ? "error" : activityResource.status}
          error={activityResource.error}
          subject="experiment log"
        />
      ) : (
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pt-4 pb-10 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="w-full max-w-xs">
                <Input
                  size="sm"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={gt`Filter by change, run ID, or project…`}
                  aria-label={gt`Filter experiment runs`}
                />
              </div>

              <div className="max-w-full overflow-x-auto">
                <ToggleGroup
                  aria-label={gt`Filter by run verdict`}
                  value={[verdictFilter]}
                  onValueChange={(next) => {
                    const first = next[0] as VerdictFilter | undefined;
                    if (first) setVerdictFilter(first);
                  }}
                >
                  <Toggle value="all">
                    <T>All</T>
                  </Toggle>
                  <Toggle value="keep">
                    <T>Keep</T>
                  </Toggle>
                  <Toggle value="discard">
                    <T>Discard</T>
                  </Toggle>
                  <Toggle value="crash">
                    <T>Crash</T>
                  </Toggle>
                  <Toggle value="checks-failed">
                    <T>Checks failed</T>
                  </Toggle>
                  <Toggle value="pending">
                    <T>Pending</T>
                  </Toggle>
                </ToggleGroup>
              </div>
            </div>

            {filteredRuns.length === 0 ? (
              <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
                {runs.length === 0 ? (
                  <T>No experiment runs recorded on this environment yet.</T>
                ) : (
                  <T>No runs match the current filter.</T>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-border bg-card p-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="max-sm:hidden">
                        <T>Run</T>
                      </TableHead>
                      <TableHead className="max-sm:hidden">
                        <T>Project</T>
                      </TableHead>
                      <TableHead>
                        <T>Change</T>
                      </TableHead>
                      <TableHead>
                        <T>Verdict</T>
                      </TableHead>
                      <TableHead className="text-right max-sm:hidden">
                        <T>Age</T>
                      </TableHead>
                      <TableHead className="text-right">
                        <T>Full log</T>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRuns.map((run) => {
                      const project = projectsResource.byResearchId.get(run.researchProjectId);
                      return (
                        <TableRow key={run.runId}>
                          <TableCell className="max-sm:hidden">
                            <span className="font-mono text-xs tabular-nums">#{run.number}</span>
                          </TableCell>
                          <TableCell className="max-sm:hidden">
                            <span className="text-xs font-medium text-foreground">
                              {project?.title ?? run.researchProjectId}
                            </span>
                          </TableCell>
                          <TableCell className="max-w-md wrap-anywhere whitespace-normal sm:min-w-36">
                            <div className="text-2xs text-muted-foreground sm:hidden">
                              #{run.number} · {project?.title ?? run.researchProjectId} ·{" "}
                              {formatShortRelativeAge(run.createdAt, referenceMs)}
                            </div>
                            <span className="text-xs text-foreground">{run.change}</span>
                          </TableCell>
                          <TableCell>
                            <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                              {runVerdictLabel(
                                { status: run.status ?? "finished", verdict: run.verdict },
                                m,
                              )}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right max-sm:hidden">
                            <span className="font-mono text-xs text-muted-foreground tabular-nums">
                              {formatShortRelativeAge(run.createdAt, referenceMs) || "-"}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            {project ? (
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                render={
                                  <Link
                                    to="/research/env/$environmentId/projects/$projectId/experiments"
                                    params={{ environmentId, projectId: project.projectId }}
                                    hash={`run-${run.runId}`}
                                  />
                                }
                              >
                                <T>Project log</T>
                              </Button>
                            ) : (
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                render={
                                  <Link
                                    to="/research/$researchProjectId"
                                    params={{ researchProjectId: run.researchProjectId }}
                                  />
                                }
                              >
                                <T>Open</T>
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function revealRun(row: HTMLTableRowElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function ProjectExperimentLogBody({
  liveEnvironmentId,
  snapshot,
  hash,
}: {
  readonly liveEnvironmentId: EnvironmentId | null;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly hash: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");
  const [expandedRunId, setExpandedRunId] = useState<Run["id"] | null>(
    () => snapshot.runs.find((run) => `run-${run.id}` === hash)?.id ?? null,
  );

  const branchById = new Map(snapshot.branches.map((branch) => [branch.id, branch] as const));
  const backendById = new Map(snapshot.backends.map((backend) => [backend.id, backend] as const));

  const metricsByRun = groupMetricsByRun(snapshot.metrics);
  const orderedRuns = [...snapshot.runs].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number,
  );
  const filteredRuns = orderedRuns.filter((run) =>
    verdictFilter === "all" ? true : run.verdict === verdictFilter,
  );
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pt-4 pb-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-foreground">
              <T>Experiment log</T>
            </h1>
            <p className="text-xs text-muted-foreground tabular-nums">
              <T>
                All <Var>{snapshot.runs.length}</Var> ledger runs including discarded, crashed, and
                failed checks.
              </T>
            </p>
          </div>

          <div className="max-w-full overflow-x-auto">
            <ToggleGroup
              aria-label={gt`Filter project runs by verdict`}
              value={[verdictFilter]}
              onValueChange={(next) => {
                const first = next[0] as VerdictFilter | undefined;
                if (first) setVerdictFilter(first);
              }}
            >
              <Toggle value="all">
                <T>All</T>
              </Toggle>
              <Toggle value="keep">
                <T>Keep</T>
              </Toggle>
              <Toggle value="discard">
                <T>Discard</T>
              </Toggle>
              <Toggle value="crash">
                <T>Crash</T>
              </Toggle>
              <Toggle value="checks-failed">
                <T>Checks failed</T>
              </Toggle>
              <Toggle value="pending">
                <T>Pending</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </div>

        {filteredRuns.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
            <T>No experiment runs recorded for this filter.</T>
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-card p-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead className="max-sm:hidden">
                    <T>Run</T>
                  </TableHead>
                  <TableHead className="max-sm:hidden">
                    <T>Branch</T>
                  </TableHead>
                  <TableHead>
                    <T>Change</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Metric</T>
                  </TableHead>
                  <TableHead>
                    <T>Verdict</T>
                  </TableHead>
                  <TableHead className="max-sm:hidden">
                    <T>Integrity</T>
                  </TableHead>
                  <TableHead className="text-right max-sm:hidden">
                    <T>GPU-h</T>
                  </TableHead>
                  <TableHead className="text-right max-sm:hidden">
                    <T>Age</T>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRuns.map((run) => {
                  const branch = branchById.get(run.branchId);
                  const backend = run.backendId ? backendById.get(run.backendId) : undefined;
                  const isExpanded = expandedRunId === run.id;
                  const runMetrics = metricsByRun.get(run.id) ?? [];
                  const metric = branch?.spec
                    ? selectMetricForRun(runMetrics, run.id, branch.spec.metric)
                    : undefined;

                  return (
                    <Fragment key={run.id}>
                      <TableRow
                        id={`run-${run.id}`}
                        ref={hash === `run-${run.id}` ? revealRun : undefined}
                        className="cursor-pointer"
                        onClick={() =>
                          setExpandedRunId((current) => (current === run.id ? null : run.id))
                        }
                      >
                        <TableCell>
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            aria-expanded={isExpanded}
                            aria-label={gt`Run ${{ number: run.number }} · ${{ change: run.change }}`}
                          >
                            {isExpanded ? (
                              <ChevronDownIcon
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                            ) : (
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                            )}
                          </Button>
                        </TableCell>
                        <TableCell className="max-sm:hidden">
                          <span className="font-mono text-xs tabular-nums">#{run.number}</span>
                        </TableCell>
                        <TableCell className="max-sm:hidden">
                          <span className="block min-w-24 max-w-40 text-xs wrap-anywhere whitespace-normal text-muted-foreground">
                            {branch ? `${branch.label} · ${branch.title}` : run.branchId}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-md wrap-anywhere whitespace-normal sm:min-w-36">
                          <div className="text-2xs text-muted-foreground sm:hidden">
                            #{run.number} · {branch?.label ?? run.branchId}
                          </div>
                          <span className="text-xs font-medium text-foreground">{run.change}</span>
                        </TableCell>
                        <TableCell>
                          <div className="text-right font-mono text-xs tabular-nums">
                            {metric ? (
                              <>
                                {formatMetricCompact(metric.value, metric.name)}
                                <div className="max-w-24 truncate text-2xs text-muted-foreground">
                                  {metric.name}
                                </div>
                              </>
                            ) : (
                              "-"
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                            {runVerdictLabel(run, m)}
                          </Badge>
                          {run.stopReason === "non-finite" ? (
                            <p className="mt-1 text-2xs text-warning-foreground">
                              <T>Non-finite metric</T>
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="max-sm:hidden">
                          <span className="text-xs text-muted-foreground">
                            {m(INTEGRITY_VERDICT_LABELS[run.integrity])}
                          </span>
                        </TableCell>
                        <TableCell className="text-right max-sm:hidden">
                          <span className="font-mono text-xs tabular-nums">
                            {run.gpuHours.toFixed(2)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right max-sm:hidden">
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            {formatShortRelativeAge(run.createdAt, referenceMs) || "-"}
                          </span>
                        </TableCell>
                      </TableRow>

                      {isExpanded ? (
                        <TableRow>
                          <TableCell colSpan={9} className="wrap-anywhere whitespace-normal">
                            <div className="flex flex-col gap-3 rounded-lg bg-background/70 p-3 text-xs">
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                                <span className="sm:hidden">
                                  {branch?.title} · {m(INTEGRITY_VERDICT_LABELS[run.integrity])} ·{" "}
                                  {run.gpuHours.toFixed(2)} <T>GPU-h</T> ·{" "}
                                  {formatShortRelativeAge(run.createdAt, referenceMs)}
                                </span>
                                <span className="font-mono">
                                  <T>
                                    Run ID: <Var>{run.id}</Var>
                                  </T>
                                </span>
                                {run.seed !== undefined ? (
                                  <span className="font-mono">
                                    <T>
                                      Seed: <Var>{run.seed}</Var>
                                    </T>
                                  </span>
                                ) : null}
                                {backend ? (
                                  <span className="font-mono">
                                    <T>
                                      Backend: <Var>{backend.label}</Var>
                                    </T>
                                  </span>
                                ) : null}
                                {run.sourceCommit ? (
                                  <code className="select-all break-all">
                                    <T>
                                      Source commit: <Var>{run.sourceCommit}</Var>
                                    </T>
                                  </code>
                                ) : null}
                                {run.codeHash ? (
                                  <span className="font-mono">
                                    <T>
                                      Code: <Var>{run.codeHash.slice(0, 10)}</Var>
                                    </T>
                                  </span>
                                ) : null}
                                {run.trackerUrls.map((tracker) => (
                                  <a
                                    key={`${tracker.sink}:${tracker.url}`}
                                    href={tracker.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-info-foreground hover:underline"
                                  >
                                    {tracker.sink}
                                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                                  </a>
                                ))}
                              </div>

                              {liveEnvironmentId && branch && run.status === "running" ? (
                                <LiveRunMonitor
                                  environmentId={liveEnvironmentId}
                                  snapshot={snapshot}
                                  branch={branch}
                                  runs={[run]}
                                  inline
                                />
                              ) : null}

                              {runMetrics.length > 0 || run.status !== "running" ? (
                                <div>
                                  <h3 className="mb-1.5 font-medium text-foreground">
                                    <T>Recorded ledger metrics</T>
                                  </h3>
                                  {runMetrics.length === 0 ? (
                                    <p className="text-muted-foreground">
                                      <T>No metrics logged for this run.</T>
                                    </p>
                                  ) : (
                                    <div className="flex flex-wrap gap-2">
                                      {runMetrics.map((metric, idx) => (
                                        <span
                                          key={`${metric.name}:${metric.step ?? idx}:${metric.split ?? ""}:${metric.value}`}
                                          className="rounded-md border border-border bg-card px-2 py-1 font-mono text-foreground tabular-nums"
                                        >
                                          {metric.name}
                                          {metric.split ? ` (${metric.split})` : ""}
                                          {metric.step !== undefined
                                            ? ` #${metric.step}`
                                            : ""}:{" "}
                                          {formatMetricCompact(metric.value, metric.name)}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ) : null}

                              {run.checks.length > 0 ? (
                                <div>
                                  <h3 className="mb-1.5 font-medium text-foreground">
                                    <T>Integrity checks</T>
                                  </h3>
                                  <div className="flex flex-wrap gap-2">
                                    {run.checks.map((check) => (
                                      <span
                                        key={check.name}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1"
                                      >
                                        {check.passed ? (
                                          <ShieldCheckIcon
                                            aria-hidden="true"
                                            className="size-3.5 text-success"
                                          />
                                        ) : (
                                          <ShieldAlertIcon
                                            aria-hidden="true"
                                            className="size-3.5 text-destructive"
                                          />
                                        )}
                                        <span className="shrink-0 font-mono text-foreground">
                                          {check.name}
                                        </span>
                                        <span className="text-muted-foreground">
                                          {check.detail}
                                        </span>
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}

export function ProjectExperimentLogView({
  environmentId,
  projectId,
  explicitResearchProjectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly explicitResearchProjectId?: ResearchProjectId;
}) {
  const hash = useLocation({ select: (location) => location.hash });
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    explicitResearchProjectId ?? projectsResource.byT3ProjectId.get(projectId)?.id ?? null;
  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="experiment log"
      />
    );
  }

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
        subject="experiment log"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}
      <ProjectExperimentLogBody
        key={`${resolvedResearchId}:${hash}`}
        liveEnvironmentId={snapshotResource.stale ? null : environmentId}
        snapshot={snapshotResource.data}
        hash={hash}
      />
    </div>
  );
}
