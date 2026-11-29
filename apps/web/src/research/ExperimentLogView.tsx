import type {
  EnvironmentId,
  ProjectId,
  ResearchProjectId,
  Run,
  RunVerdict,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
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
import {
  formatMetricCompact,
  formatShortRelativeAge,
  INTEGRITY_VERDICT_LABELS,
  RUN_VERDICT_LABELS,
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
  const referenceMs = runs[0] ? Date.parse(runs[0].createdAt) : Date.parse(`${nowMinute}:00.000Z`);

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
                  placeholder={gt("Filter by change, run ID, or project…")}
                  aria-label={gt("Filter experiment runs")}
                />
              </div>

              <ToggleGroup
                aria-label={gt("Filter by run verdict")}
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
              </ToggleGroup>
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
                      <TableHead>
                        <T>Run</T>
                      </TableHead>
                      <TableHead>
                        <T>Project</T>
                      </TableHead>
                      <TableHead>
                        <T>Change</T>
                      </TableHead>
                      <TableHead>
                        <T>Verdict</T>
                      </TableHead>
                      <TableHead className="text-right">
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
                          <TableCell>
                            <span className="font-mono text-xs tabular-nums">#{run.number}</span>
                          </TableCell>
                          <TableCell>
                            <span className="text-xs font-medium text-foreground">
                              {project?.title ?? run.researchProjectId}
                            </span>
                          </TableCell>
                          <TableCell className="max-w-md whitespace-normal">
                            <span className="text-xs text-foreground">{run.change}</span>
                          </TableCell>
                          <TableCell>
                            <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                              {m(RUN_VERDICT_LABELS[run.verdict])}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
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

function ProjectExperimentLogBody({ snapshot }: { readonly snapshot: ResearchWorkspaceSnapshot }) {
  const gt = useGT();
  const m = useMessages();
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");
  const [expandedRunId, setExpandedRunId] = useState<Run["id"] | null>(null);

  const branchById = new Map(snapshot.branches.map((branch) => [branch.id, branch] as const));
  const backendById = new Map(snapshot.backends.map((backend) => [backend.id, backend] as const));

  const orderedRuns = [...snapshot.runs].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number,
  );
  const filteredRuns = orderedRuns.filter((run) =>
    verdictFilter === "all" ? true : run.verdict === verdictFilter,
  );
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(snapshot.project.updatedAt) || Date.parse(`${nowMinute}:00.000Z`);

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

          <ToggleGroup
            aria-label={gt("Filter project runs by verdict")}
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
          </ToggleGroup>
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
                  <TableHead>
                    <T>Run</T>
                  </TableHead>
                  <TableHead>
                    <T>Branch</T>
                  </TableHead>
                  <TableHead>
                    <T>Change</T>
                  </TableHead>
                  <TableHead>
                    <T>Verdict</T>
                  </TableHead>
                  <TableHead>
                    <T>Integrity</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>GPU-h</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Age</T>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRuns.map((run) => {
                  const branch = branchById.get(run.branchId);
                  const backend = run.backendId ? backendById.get(run.backendId) : undefined;
                  const isExpanded = expandedRunId === run.id;
                  const runMetrics = snapshot.metrics.filter((metric) => metric.runId === run.id);

                  return (
                    <Fragment key={run.id}>
                      <TableRow
                        className="cursor-pointer"
                        onClick={() =>
                          setExpandedRunId((current) => (current === run.id ? null : run.id))
                        }
                      >
                        <TableCell>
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
                        </TableCell>
                        <TableCell>
                          <span className="font-mono text-xs tabular-nums">#{run.number}</span>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {branch ? `${branch.label} · ${branch.title}` : run.branchId}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-md whitespace-normal">
                          <span className="text-xs font-medium text-foreground">{run.change}</span>
                        </TableCell>
                        <TableCell>
                          <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                            {m(RUN_VERDICT_LABELS[run.verdict])}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {m(INTEGRITY_VERDICT_LABELS[run.integrity])}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono text-xs tabular-nums">
                            {run.gpuHours.toFixed(2)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            {formatShortRelativeAge(run.createdAt, referenceMs) || "-"}
                          </span>
                        </TableCell>
                      </TableRow>

                      {isExpanded ? (
                        <TableRow>
                          <TableCell colSpan={8} className="whitespace-normal">
                            <div className="flex flex-col gap-3 rounded-lg bg-background/70 p-3 text-xs">
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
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
                                        key={`${metric.name}:${metric.step ?? idx}:${metric.split ?? ""}`}
                                        className="rounded-md border border-border bg-card px-2 py-1 font-mono text-foreground tabular-nums"
                                      >
                                        {metric.name}
                                        {metric.split ? ` (${metric.split})` : ""}:{" "}
                                        {formatMetricCompact(metric.value, metric.name)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>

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
                                        <span className="font-mono text-foreground">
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
      <ProjectExperimentLogBody snapshot={snapshotResource.data} />
    </div>
  );
}
