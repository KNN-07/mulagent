import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResearchSnapshot, ResearchBranch, Run } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { part, plural, T, Var, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { JOB_STATE_LABELS, formatMetricCompact } from "./researchPresentation";

export function LiveRunMonitor({
  environmentId,
  snapshot,
  branch,
  runs,
  inline = false,
}: {
  readonly inline?: boolean;
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchSnapshot;
  readonly branch: ResearchBranch;
  readonly runs: readonly Run[];
}) {
  const gt = useGT();
  const m = useMessages();
  const now = toServerClock(environmentId, Date.parse(`${useNowMinute()}:00.000Z`));
  const running = runs.filter((run) => run.status === "running");
  const active = running.length
    ? running
    : runs.filter((run) => run.status === "queued").slice(0, 1);
  const spec = branch.spec;
  return active.map((run) => {
    const job = snapshot.jobs.find(
      (job) =>
        job.runId === run.id && (run.jobId ? job.id === run.jobId : job.state === run.status),
    );
    const live = job?.live;
    const step = job?.step ?? live?.step;
    const total = job?.totalSteps;
    const pct =
      step !== undefined && total ? Math.min(100, Math.round((step * 100) / total)) : null;
    const quiet = job?.liveAt && now - Date.parse(job.liveAt) >= 10 * 60_000;
    const state = job?.state ?? (run.status === "queued" ? "queued" : "running");
    const reported =
      !live && run.status === "running"
        ? snapshot.metrics.filter((metric) => metric.runId === run.id)
        : [];
    const loss =
      live?.trainLoss ??
      reported.findLast((row) => row.split === "train" && row.name === "loss")?.value;
    const score =
      live?.holdout ??
      reported.findLast((row) => row.split === "holdout" && row.name === spec?.metric)?.value;
    const baseline =
      live?.baseline ??
      reported.findLast((row) => row.split === "holdout" && row.name === "baseline")?.value ??
      spec?.baseline;
    const worse =
      spec &&
      baseline !== undefined &&
      score !== undefined &&
      (spec.higherIsBetter ? score < baseline : score > baseline);
    const warning = quiet || worse || live?.nonFinite;
    return (
      <section
        key={run.id}
        className={cn(
          "flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3.5 text-xs",
          warning ? "border-warning/60" : "border-info/30",
        )}
      >
        {!inline ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 font-medium wrap-anywhere">
              <T>
                Run <Var>{run.number}</Var> · <Var>{run.change}</Var>
              </T>
            </span>
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/research/env/$environmentId/projects/$projectId/experiments"
                  params={{ environmentId, projectId: snapshot.project.projectId }}
                  hash={`run-${run.id}`}
                />
              }
            >
              <T>Inspect run</T>
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
          <span>{m(JOB_STATE_LABELS[state])}</span>
          {run.seed !== undefined ? (
            <span>
              <T>Seed</T> {run.seed}
            </span>
          ) : null}
          {step !== undefined ? (
            <span>
              <T>Step</T> {step}
              {total ? `/${total}` : ""}
            </span>
          ) : null}
          {job?.gpus !== undefined ? (
            <span>
              {gt`${plural({ count: job.gpus }, { one: part`${{ count: job.gpus }} GPU`, other: part`${{ count: job.gpus }} GPUs` })}`}
            </span>
          ) : null}
          {job?.etaMinutes !== undefined ? (
            <span>
              <T>
                eta <Var>{job.etaMinutes}</Var>m
              </T>
            </span>
          ) : null}
        </div>
        {pct !== null ? (
          <div
            role="progressbar"
            aria-label={gt`Active run progress`}
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 overflow-hidden rounded-full bg-secondary"
          >
            <div className="h-full rounded-full bg-info" style={{ width: `${pct}%` }} />
          </div>
        ) : null}
        {loss !== undefined || score !== undefined ? (
          <dl className="flex flex-wrap gap-x-6 gap-y-1.5 border-t border-border pt-2">
            {loss !== undefined ? (
              <div>
                <dt className="text-muted-foreground">
                  <T>Training loss</T>
                </dt>
                <dd className="font-mono tabular-nums">{formatMetricCompact(loss)}</dd>
              </div>
            ) : null}
            {score !== undefined ? (
              <div>
                <dt className="wrap-anywhere text-muted-foreground">
                  <T>Holdout</T> · {spec?.metric}
                </dt>
                <dd className="font-mono tabular-nums">
                  {formatMetricCompact(score, spec?.metric)}
                </dd>
              </div>
            ) : null}
            {score !== undefined && baseline !== undefined ? (
              <div>
                <dt className="text-muted-foreground">
                  <T>Baseline</T>
                </dt>
                <dd className="font-mono tabular-nums">
                  {formatMetricCompact(baseline, spec?.metric)}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {warning ? (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md bg-warning-surface/50 px-2 py-1.5 text-warning-foreground"
          >
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <div>
              {live?.nonFinite ? (
                <p>
                  <T>Non-finite metric</T>
                </p>
              ) : null}
              {quiet ? (
                <p>
                  <T>No new metrics for 10 minutes</T>
                </p>
              ) : null}
              {worse ? (
                <p>
                  <T>Worse than baseline</T>
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>
    );
  });
}
