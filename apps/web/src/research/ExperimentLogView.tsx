import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResearchProjectId, Run, RunVerdict } from "@t3tools/contracts/research";
import { groupMetricsByRun, selectMetricForRun } from "@t3tools/research-report/placeholders";
import { Link, useLocation } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileSpreadsheetIcon,
  GitCompareArrowsIcon,
  SquareCheckIcon,
  SquareIcon,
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
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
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
import { RunComparePanel, toggleRunSelection, type RunSelection } from "./RunComparePanel";
import { RunInspector } from "./RunInspector";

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
          {activityResource.data ? (
            <Badge size="sm" variant="secondary">
              {runs.length < 50 ? (
                gt`${plural({ count: runs.length }, { one: part`${{ count: runs.length }} run`, other: part`${{ count: runs.length }} runs` })}`
              ) : (
                <T>Most recent 50</T>
              )}
            </Badge>
          ) : null}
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
        <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="workspace" className="gap-4">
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
                    <T>No verdict</T>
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
                      <TableHead className="@max-[72rem]:hidden">
                        <T>Run ID</T>
                      </TableHead>
                      <TableHead>
                        <T>Verdict</T>
                      </TableHead>
                      <TableHead className="text-right max-sm:hidden">
                        <T>Age</T>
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
                            <span className="text-xs text-muted-foreground">
                              {project?.title ?? run.researchProjectId}
                            </span>
                          </TableCell>
                          <TableCell className="max-w-md wrap-anywhere whitespace-normal sm:min-w-36">
                            <div className="text-2xs text-muted-foreground sm:hidden">
                              #{run.number} · {project?.title ?? run.researchProjectId} ·{" "}
                              {formatShortRelativeAge(run.createdAt, referenceMs)}
                            </div>
                            {project ? (
                              <Link
                                to="/research/env/$environmentId/projects/$projectId/experiments"
                                params={{ environmentId, projectId: project.projectId }}
                                hash={`run-${run.runId}`}
                                className="text-xs font-medium text-foreground hover:underline"
                              >
                                {run.change}
                              </Link>
                            ) : (
                              <Link
                                to="/research/$researchProjectId"
                                params={{ researchProjectId: run.researchProjectId }}
                                className="text-xs font-medium text-foreground hover:underline"
                              >
                                {run.change}
                              </Link>
                            )}
                          </TableCell>
                          <TableCell className="@max-[72rem]:hidden">
                            <span className="font-mono text-xs text-muted-foreground">
                              {run.runId}
                            </span>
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
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </WorkspacePageContainer>
        </div>
      )}
    </div>
  );
}

function revealRun(row: HTMLTableRowElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function ProjectExperimentLogBody({
  environmentId,
  stale,
  snapshot,
  hash,
}: {
  readonly environmentId: EnvironmentId;
  readonly stale: boolean;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly hash: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");
  const [expandedRunId, setExpandedRunId] = useState<Run["id"] | null>(
    () => snapshot.runs.find((run) => `run-${run.id}` === hash)?.id ?? null,
  );
  const [comparing, setComparing] = useState<RunSelection | null>(null);

  const branchById = new Map(snapshot.branches.map((branch) => [branch.id, branch] as const));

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
    <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
      <WorkspacePageContainer width="workspace" className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-sm font-semibold text-foreground">
              <T>Experiment log</T>
            </h1>
            {snapshot.runs.length > 0 ? (
              <p className="text-xs text-muted-foreground tabular-nums">
                {gt`${plural({ count: snapshot.runs.length }, { one: part`${{ count: snapshot.runs.length }} ledger run`, other: part`${{ count: snapshot.runs.length }} ledger runs` })}, including discarded and crashed runs and failed checks.`}
              </p>
            ) : null}
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-2">
            {snapshot.runs.length > 1 ? (
              <Button
                size="sm"
                variant={comparing ? "secondary" : "outline"}
                aria-pressed={comparing !== null}
                onClick={() =>
                  setComparing(comparing ? null : { base: expandedRunId, target: null })
                }
              >
                <GitCompareArrowsIcon aria-hidden="true" />
                <T>Compare runs</T>
              </Button>
            ) : null}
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
                  <T>No verdict</T>
                </Toggle>
              </ToggleGroup>
            </div>
          </div>
        </div>

        {comparing ? (
          <RunComparePanel
            environmentId={environmentId}
            snapshot={snapshot}
            selection={comparing}
            stale={stale}
            onSelectionChange={setComparing}
          />
        ) : null}

        {filteredRuns.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
            {snapshot.runs.length === 0 ? (
              <T>No experiment runs recorded in this project yet.</T>
            ) : (
              <T>No runs match the current filter.</T>
            )}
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
                  const isExpanded = !comparing && expandedRunId === run.id;
                  const compareRole =
                    comparing?.base === run.id
                      ? "base"
                      : comparing?.target === run.id
                        ? "target"
                        : null;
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
                        data-state={compareRole ? "selected" : undefined}
                        onClick={() =>
                          comparing
                            ? setComparing(toggleRunSelection(comparing, run.id))
                            : setExpandedRunId((current) => (current === run.id ? null : run.id))
                        }
                      >
                        <TableCell>
                          {comparing ? (
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-pressed={compareRole !== null}
                              aria-label={gt`Compare run ${{ number: run.number }} · ${{ change: run.change }}`}
                            >
                              {compareRole ? (
                                <SquareCheckIcon aria-hidden="true" />
                              ) : (
                                <SquareIcon aria-hidden="true" />
                              )}
                            </Button>
                          ) : (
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
                          )}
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
                          {compareRole ? (
                            <span className="ms-2 inline-flex align-middle">
                              <Badge size="sm" variant="info">
                                {compareRole === "base" ? (
                                  <T context="the first of two compared runs">Base</T>
                                ) : (
                                  <T context="the second of two compared runs">Target</T>
                                )}
                              </Badge>
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="text-right font-mono text-xs tabular-nums">
                            {metric ? (
                              <>
                                {formatMetricCompact(metric.value, metric.name)}
                                <div className="ml-auto max-w-32 truncate text-2xs text-muted-foreground">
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
                            <div className="flex flex-col gap-4 rounded-lg bg-background/70 p-4">
                              {!stale && branch && run.status === "running" ? (
                                <LiveRunMonitor
                                  environmentId={environmentId}
                                  snapshot={snapshot}
                                  branch={branch}
                                  runs={[run]}
                                  inline
                                />
                              ) : null}
                              <RunInspector
                                environmentId={environmentId}
                                snapshot={snapshot}
                                run={run}
                                stale={stale}
                              />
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
      </WorkspacePageContainer>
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
        key={JSON.stringify([environmentId, resolvedResearchId, hash])}
        environmentId={environmentId}
        stale={snapshotResource.stale}
        snapshot={snapshotResource.data}
        hash={hash}
      />
    </div>
  );
}
