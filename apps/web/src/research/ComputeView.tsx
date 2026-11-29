import type { BackendDescription, BackendId, EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { CpuIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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

import {
  BACKEND_KIND_LABELS,
  computeGpuCapacitySummary,
  formatShortRelativeAge,
  JOB_STATE_LABELS,
  jobStateBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  refreshResearchBackends,
  useResearchActivity,
  useResearchBackends,
  useResearchProjects,
} from "./researchStore";

function BackendCard({
  backend,
  selected,
  onSelect,
}: {
  readonly backend: BackendDescription;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const knownFree = backend.gpusFree !== undefined;
  const gpusBusy = knownFree
    ? Math.max(0, backend.gpusTotal - Math.min(backend.gpusTotal, backend.gpusFree))
    : null;
  const pct =
    gpusBusy !== null && backend.gpusTotal > 0
      ? Math.min(100, Math.round((gpusBusy / backend.gpusTotal) * 100))
      : null;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "border-info/70 bg-accent/30" : "border-border hover:bg-accent/20",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-2xs font-medium tracking-wider uppercase text-muted-foreground">
            {m(BACKEND_KIND_LABELS[backend.kind])}
          </div>
          <div className="mt-0.5 truncate text-sm font-semibold text-foreground">
            {backend.label}
          </div>
        </div>
        <Badge size="sm" variant={backend.healthy ? "success" : "error"}>
          {backend.healthy ? <T>Healthy</T> : <T>Degraded</T>}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {backend.accelerator ? <span>{backend.accelerator}</span> : null}
        {backend.nodes !== undefined ? (
          <span>
            <T>
              <Var>{backend.nodes}</Var> nodes
            </T>
          </span>
        ) : null}
        <span className="tabular-nums">
          <T>
            $<Var>{backend.usdPerGpuHour.toFixed(2)}</Var>/GPU-h
          </T>
        </span>
      </div>

      <div className="flex flex-col gap-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">
            {backend.gpusTotal === 0 ? (
              <T>CPU only</T>
            ) : knownFree ? (
              <T>GPUs busy</T>
            ) : (
              <T>Free capacity unknown</T>
            )}
          </span>
          <span className="font-mono text-foreground tabular-nums">
            {backend.gpusTotal === 0 ? (
              <T>0 GPUs</T>
            ) : gpusBusy !== null ? (
              `${gpusBusy} / ${backend.gpusTotal}`
            ) : (
              gt("? / {total}", { total: backend.gpusTotal })
            )}
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          {pct !== null ? (
            <div
              className={cn("h-full rounded-full", pct >= 90 ? "bg-warning" : "bg-info")}
              style={{ width: `${pct}%` }}
            />
          ) : null}
        </div>
      </div>

      {backend.queueDepth !== undefined ? (
        <div className="text-xs text-muted-foreground tabular-nums">
          <T>
            Queue depth: <Var>{backend.queueDepth}</Var>
          </T>
        </div>
      ) : null}
    </button>
  );
}

export function ComputeView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const backendsResource = useResearchBackends(environmentId);
  const activityResource = useResearchActivity(environmentId, { threadIds: [], view: "compute" });
  const projectsResource = useResearchProjects(environmentId);
  const [selectedBackendId, setSelectedBackendId] = useState<BackendId | null>(null);

  const backends = backendsResource.data ?? [];
  const jobs = activityResource.data?.jobs ?? [];
  const gpuSummary = computeGpuCapacitySummary(backends);

  const selectedBackend =
    (selectedBackendId
      ? backends.find((candidate) => candidate.id === selectedBackendId)
      : undefined) ??
    backends[0] ??
    null;
  const backendLabelById = new Map(backends.map((backend) => [backend.id, backend.label] as const));
  const selectedBackendJobs = selectedBackend
    ? jobs.filter((job) => job.backendId === selectedBackend.id)
    : [];
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  const isLoading = backendsResource.status === "loading" && activityResource.status === "loading";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <CpuIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <h1 className="text-sm font-semibold text-foreground">
            <T>Compute</T>
          </h1>
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt("{count, plural, one {{count} backend} other {{count} backends}}", {
              count: backends.length,
            })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => refreshResearchBackends(environmentId)}
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Refresh</T>
          </Button>
        </div>
      </WorkspacePageHeader>

      {backendsResource.stale || activityResource.stale ? (
        <ResearchStaleBanner
          status={backendsResource.stale ? backendsResource.status : activityResource.status}
          onRetry={() => refreshResearchBackends(environmentId)}
        />
      ) : null}

      {isLoading ? (
        <ResearchStatePanel status="loading" subject="compute backends" />
      ) : !backendsResource.data && backendsResource.status !== "ready" ? (
        <ResearchStatePanel
          status={backendsResource.status}
          error={backendsResource.error}
          subject="compute backends"
          onRetry={() => refreshResearchBackends(environmentId)}
        />
      ) : (
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pt-4 pb-10 sm:px-6 lg:flex-row lg:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-5">
              <section
                aria-label={gt("Compute totals")}
                className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              >
                <div className="rounded-xl border border-border bg-card p-4">
                  <div className="text-xs text-muted-foreground">
                    <T>Running</T>
                  </div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                    {activityResource.data ? (
                      <T>
                        <Var>{activityResource.data.runningJobs}</Var> jobs
                      </T>
                    ) : (
                      "-"
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-card p-4">
                  <div className="text-xs text-muted-foreground">
                    <T>Queued</T>
                  </div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                    {activityResource.data ? (
                      <T>
                        <Var>{activityResource.data.queuedJobs}</Var> jobs
                      </T>
                    ) : (
                      "-"
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-card p-4">
                  <div className="text-xs text-muted-foreground">
                    <T>GPUs in use</T>
                  </div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                    {gpuSummary.allKnown ? (
                      `${gpuSummary.gpusInUse} / ${gpuSummary.gpusTotal}`
                    ) : gpuSummary.gpusTotal === 0 ? (
                      <T>0 GPUs</T>
                    ) : (
                      <T>
                        <Var>{gpuSummary.gpusInUse}</Var> known
                      </T>
                    )}
                  </div>
                  {!gpuSummary.allKnown && gpuSummary.unknownBackends > 0 ? (
                    <div className="mt-0.5 text-2xs text-muted-foreground">
                      <T>
                        <Var>{gpuSummary.unknownBackends}</Var> backend(s) do not report free GPUs
                      </T>
                    </div>
                  ) : null}
                </div>
              </section>

              <section aria-labelledby="compute-backends-heading" className="flex flex-col gap-3">
                <h2 id="compute-backends-heading" className="text-sm font-semibold text-foreground">
                  <T>Backends</T>
                </h2>

                {backends.length === 0 ? (
                  <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    <T>No compute backends configured on this environment.</T>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {backends.map((backend) => (
                      <BackendCard
                        key={backend.id}
                        backend={backend}
                        selected={selectedBackend?.id === backend.id}
                        onSelect={() => setSelectedBackendId(backend.id)}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section aria-labelledby="compute-jobs-heading" className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 id="compute-jobs-heading" className="text-sm font-semibold text-foreground">
                    <T>Jobs</T>
                  </h2>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {gt("{count} shown (up to 50)", { count: jobs.length })}
                  </span>
                </div>

                {jobs.length === 0 ? (
                  <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    <T>No active or recent jobs reported by this environment.</T>
                  </div>
                ) : (
                  <div className="rounded-xl border border-border bg-card p-2">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>
                            <T>Job / Run</T>
                          </TableHead>
                          <TableHead>
                            <T>Backend</T>
                          </TableHead>
                          <TableHead>
                            <T>GPUs</T>
                          </TableHead>
                          <TableHead>
                            <T>State</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T>Started</T>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {jobs.map((job) => {
                          const project = projectsResource.byResearchId.get(job.researchProjectId);
                          return (
                            <TableRow key={job.jobId}>
                              <TableCell>
                                <div className="text-xs">
                                  {project ? (
                                    <Link
                                      to="/research/env/$environmentId/projects/$projectId/experiments"
                                      params={{ environmentId, projectId: project.projectId }}
                                      className="font-mono font-medium text-foreground hover:underline"
                                    >
                                      {job.runId ?? job.jobId}
                                    </Link>
                                  ) : (
                                    <span className="font-mono text-foreground">
                                      {job.runId ?? job.jobId}
                                    </span>
                                  )}
                                  <div className="text-2xs text-muted-foreground">
                                    {project?.title ?? job.researchProjectId}
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell>
                                <span className="font-mono text-xs text-muted-foreground">
                                  {backendLabelById.get(job.backendId) ?? job.backendId}
                                </span>
                              </TableCell>
                              <TableCell>
                                <span className="font-mono text-xs tabular-nums">
                                  {job.gpus !== undefined ? job.gpus : "-"}
                                </span>
                              </TableCell>
                              <TableCell>
                                <Badge size="sm" variant={jobStateBadgeVariant(job.state)}>
                                  {m(JOB_STATE_LABELS[job.state])}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-right">
                                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                  {formatShortRelativeAge(job.startedAt, referenceMs) || "-"}
                                </span>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>
            </div>

            {selectedBackend ? (
              <aside
                aria-label={gt("Selected backend details")}
                className="w-full shrink-0 lg:sticky lg:top-4 lg:w-80"
              >
                <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-2xs font-medium tracking-wider uppercase text-muted-foreground">
                        {m(BACKEND_KIND_LABELS[selectedBackend.kind])}
                      </div>
                      <h2 className="mt-0.5 truncate text-base font-semibold text-foreground">
                        {selectedBackend.label}
                      </h2>
                    </div>
                    <Badge size="sm" variant={selectedBackend.healthy ? "success" : "error"}>
                      {selectedBackend.healthy ? <T>Healthy</T> : <T>Degraded</T>}
                    </Badge>
                  </div>

                  <dl className="m-0 flex flex-col gap-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2 py-1">
                      <dt className="text-muted-foreground">
                        <T>Accelerator</T>
                      </dt>
                      <dd className="m-0 font-mono text-foreground">
                        {selectedBackend.accelerator ?? "-"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1">
                      <dt className="text-muted-foreground">
                        <T>Capacity</T>
                      </dt>
                      <dd className="m-0 font-mono text-foreground tabular-nums">
                        {selectedBackend.gpusTotal === 0 ? (
                          <T>0 GPUs</T>
                        ) : selectedBackend.gpusFree !== undefined ? (
                          <T>
                            <Var>{selectedBackend.gpusFree}</Var> of{" "}
                            <Var>{selectedBackend.gpusTotal}</Var> free
                          </T>
                        ) : (
                          <T>
                            <Var>{selectedBackend.gpusTotal}</Var> total · free unknown
                          </T>
                        )}
                      </dd>
                    </div>
                    {selectedBackend.nodes !== undefined ? (
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="text-muted-foreground">
                          <T>Nodes</T>
                        </dt>
                        <dd className="m-0 font-mono text-foreground tabular-nums">
                          {selectedBackend.nodes}
                        </dd>
                      </div>
                    ) : null}
                    {selectedBackend.maxWallHours !== undefined ? (
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="text-muted-foreground">
                          <T>Max wall time</T>
                        </dt>
                        <dd className="m-0 font-mono text-foreground tabular-nums">
                          <T>
                            <Var>{selectedBackend.maxWallHours}</Var>h
                          </T>
                        </dd>
                      </div>
                    ) : null}
                    <div className="flex items-center justify-between gap-2 py-1">
                      <dt className="text-muted-foreground">
                        <T>Preemptible</T>
                      </dt>
                      <dd className="m-0 text-foreground">
                        {selectedBackend.preemptible ? <T>Yes</T> : <T>No</T>}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1">
                      <dt className="text-muted-foreground">
                        <T>Configured rate</T>
                      </dt>
                      <dd className="m-0 font-mono text-foreground tabular-nums">
                        ${selectedBackend.usdPerGpuHour.toFixed(2)}/GPU-h
                      </dd>
                    </div>
                    {selectedBackend.queueDepth !== undefined ? (
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="text-muted-foreground">
                          <T>Queue depth</T>
                        </dt>
                        <dd className="m-0 font-mono text-foreground tabular-nums">
                          {selectedBackend.queueDepth}
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <h3 className="text-xs font-medium text-muted-foreground">
                      <T>Jobs on this backend</T>
                    </h3>
                    {selectedBackendJobs.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        <T>No jobs listed on this backend.</T>
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {selectedBackendJobs.map((job) => (
                          <div
                            key={job.jobId}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-mono text-foreground">
                                {job.runId ?? job.jobId}
                              </div>
                              {job.gpus !== undefined ? (
                                <div className="text-2xs text-muted-foreground tabular-nums">
                                  <T>
                                    <Var>{job.gpus}</Var> GPUs
                                  </T>
                                </div>
                              ) : null}
                            </div>
                            <Badge size="sm" variant={jobStateBadgeVariant(job.state)}>
                              {m(JOB_STATE_LABELS[job.state])}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
