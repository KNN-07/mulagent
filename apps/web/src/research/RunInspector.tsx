import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  findResearchRunJob,
  isActiveResearchRun,
  isIncompleteResearchCollection,
  latestResearchMetricsBySplit,
  researchMetricDelta,
  researchRunBaseline,
} from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  IntegrityCheck,
  JobStatus,
  ResearchJobLogs,
  ResearchRunDetail,
  Run,
  RunMetric,
} from "@t3tools/contracts/research";
import { selectMetricForRun } from "@t3tools/research-report/placeholders";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { isWebUrl } from "@t3tools/shared/url";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  ExternalLinkIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useNowSecond } from "~/hooks/useNowSecond";
import type { MessageResolver } from "~/i18n/messages";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import type { ResearchWorkspaceSnapshot } from "./client";
import { HashValue } from "./HashValue";
import { RecordedValue } from "./RecordedValue";
import {
  formatMetricCompact,
  formatMetricDelta,
  formatRunDuration,
  INTEGRITY_VERDICT_LABELS,
  runDurationMs,
  runVerdictBadgeVariant,
  runVerdictLabel,
  SPLIT_LABELS,
} from "./researchPresentation";
import { getResearchClient, reportMutationError } from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";
import { RunArtifacts } from "./RunArtifacts";
import { useLoaded } from "./useLoaded";

type InspectorSection = "metrics" | "logs" | "artifacts";

const CHECK_LABELS: Record<IntegrityCheck["name"], string | Msg> = {
  "spec-diff": msg({ context: "experiment integrity check" })`Spec diff`,
  leakage: msg({ context: "experiment integrity check" })`Leakage`,
  sanity: msg({ context: "experiment integrity check" })`Sanity`,
  stats: msg({ context: "experiment integrity check" })`Statistics`,
};

/** The server records the statistics check as JSON; every other check's detail is a sentence. */
function describeCheck(check: IntegrityCheck, resolve: MessageResolver): string {
  if (check.name !== "stats" || !check.detail.startsWith("{")) return check.detail;
  let stats: { readonly seeds?: unknown; readonly ci95?: unknown };
  try {
    stats = JSON.parse(check.detail) as typeof stats;
  } catch {
    return check.detail;
  }
  if (typeof stats.seeds !== "number") return check.detail;
  const [lower, upper] = Array.isArray(stats.ci95) ? (stats.ci95 as unknown[]) : [];
  return typeof lower === "number" && typeof upper === "number"
    ? resolve(
        msg`Seeds: ${{ seeds: stats.seeds }} · 95% CI ${{ lower: formatMetricCompact(lower) }} to ${{ upper: formatMetricCompact(upper) }}`,
      )
    : resolve(msg`Seeds: ${{ seeds: stats.seeds }}`);
}

function Fact({
  label,
  children,
  className,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-xs text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function SectionTitle({ children }: { readonly children: ReactNode }) {
  return <h4 className="mb-1.5 text-xs font-medium text-foreground">{children}</h4>;
}

function EmptyNote({ children }: { readonly children: ReactNode }) {
  return <p className="py-2 text-muted-foreground">{children}</p>;
}

function LoadError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-destructive">
      <span className="min-w-0 wrap-anywhere">{message}</span>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Try again</T>
      </Button>
    </div>
  );
}

function MetricsSection({
  run,
  metrics,
  detail,
}: {
  readonly run: Run;
  readonly metrics: readonly RunMetric[];
  readonly detail: ResearchRunDetail | null;
}) {
  const m = useMessages();
  const groups = latestResearchMetricsBySplit(metrics);
  const params = Object.entries(detail?.params ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="grid grid-cols-1 items-start gap-x-8 gap-y-5 @[52rem]:grid-cols-2">
      <div className="min-w-0">
        <SectionTitle>
          <T>Recorded ledger metrics</T>
        </SectionTitle>
        {groups.length === 0 ? (
          <EmptyNote>
            <T>No metrics logged for this run.</T>
          </EmptyNote>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <T>Metric</T>
                </TableHead>
                <TableHead className="text-right">
                  <T>Step</T>
                </TableHead>
                <TableHead className="text-right">
                  <T>Latest value</T>
                </TableHead>
              </TableRow>
            </TableHeader>
            {groups.map((group) => (
              <TableBody key={group.split ?? "none"}>
                <TableRow>
                  <TableCell colSpan={3}>
                    <span className="text-2xs text-muted-foreground">
                      {group.split ? m(SPLIT_LABELS[group.split]) : <T>No split</T>}
                    </span>
                  </TableCell>
                </TableRow>
                {group.metrics.map((metric) => (
                  <TableRow key={metric.name}>
                    <TableCell>
                      <span className="font-mono">{metric.name}</span>
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="font-mono text-muted-foreground tabular-nums">
                        {metric.step ?? "-"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="font-mono tabular-nums">
                        {formatMetricCompact(metric.value, metric.name)}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            ))}
          </Table>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-5">
        <div>
          <SectionTitle>
            <T>Integrity checks</T>
          </SectionTitle>
          {run.checks.length === 0 ? (
            <EmptyNote>
              <T>No integrity checks recorded for this run.</T>
            </EmptyNote>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {run.checks.map((check) => (
                <li key={check.name} className="flex min-w-0 items-start gap-2">
                  <Badge size="sm" variant={check.passed ? "success" : "error"}>
                    {check.passed ? (
                      <ShieldCheckIcon aria-hidden="true" />
                    ) : (
                      <ShieldAlertIcon aria-hidden="true" />
                    )}
                    {m(CHECK_LABELS[check.name])}
                    <span className="sr-only">{check.passed ? <T>passed</T> : <T>failed</T>}</span>
                  </Badge>
                  <span className="min-w-0 pt-px wrap-anywhere text-muted-foreground">
                    {describeCheck(check, m)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {params.length > 0 ? (
          <div>
            <SectionTitle>
              <T>Recorded parameters</T>
            </SectionTitle>
            <dl className="divide-y divide-border">
              {params.map(([name, value]) => (
                <div
                  key={name}
                  className="flex flex-col gap-x-4 gap-y-0.5 py-1.5 @[30rem]:flex-row @[30rem]:items-baseline @[30rem]:justify-between"
                >
                  <dt className="shrink-0 font-mono wrap-anywhere text-muted-foreground @[30rem]:max-w-1/2">
                    {name}
                  </dt>
                  <dd className="min-w-0 @[30rem]:text-end">
                    <RecordedValue value={value} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LogsSection({
  environmentId,
  run,
  job,
  stale,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Run;
  readonly job: JobStatus | undefined;
  readonly stale: boolean;
}) {
  const logs = useLoaded<ResearchJobLogs>(
    JSON.stringify([run.status, job?.collectionStatus, job?.logAvailable]),
    () => getResearchClient().getJobLogs(run.researchProjectId, run.id, environmentId),
    !stale,
  );
  const text = terminalOutputPlainText(logs.data?.text ?? "").trimEnd();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-7 flex-wrap items-center gap-2 text-muted-foreground">
        {logs.data?.live ? (
          <Badge size="sm" variant="info">
            <T context="log output of a job that is still running">Live</T>
          </Badge>
        ) : null}
        {logs.data?.truncated ? (
          <span>
            <T>Only the end of the log is shown.</T>
          </span>
        ) : null}
        <div className="ml-auto">
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={stale || logs.pending}
            onClick={logs.reload}
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Refresh</T>
          </Button>
        </div>
      </div>
      {logs.error ? <LoadError message={logs.error} onRetry={logs.reload} /> : null}
      {text ? (
        <pre
          key={text.length}
          // Open at the newest line, as `tail` does.
          ref={(node) => {
            if (node) node.scrollTop = node.scrollHeight;
          }}
          dir="ltr"
          tabIndex={0}
          className="h-80 overflow-auto rounded-lg bg-code p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground"
        >
          {text}
        </pre>
      ) : logs.error ? null : (
        <div
          role="status"
          className="flex h-80 items-center justify-center rounded-lg bg-code p-3 text-muted-foreground"
        >
          {logs.pending ? (
            <T>Loading log…</T>
          ) : stale ? (
            <T>Reconnect to the environment to load the log.</T>
          ) : (
            <T>This run has no log output.</T>
          )}
        </div>
      )}
    </div>
  );
}

/** Mounted only while a run is running, so nothing ticks for one that has ended. */
function LiveRunDuration({
  environmentId,
  run,
  job,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Run;
  readonly job: JobStatus | undefined;
}) {
  const m = useMessages();
  const elapsedMs = runDurationMs(run, job, toServerClock(environmentId, useNowSecond())) ?? 0;
  return formatRunDuration(Math.floor(elapsedMs / 1_000) * 1_000, m);
}

interface RunInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly run: Run;
  readonly stale: boolean;
  readonly onClose?: (() => void) | undefined;
}

export function RunInspector(props: RunInspectorProps) {
  const { environmentId, run } = props;
  return (
    <RunInspectorBody
      key={JSON.stringify([environmentId, run.researchProjectId, run.id])}
      {...props}
    />
  );
}

function RunInspectorBody({ environmentId, snapshot, run, stale, onClose }: RunInspectorProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const canOperate = useCanOperateResearch(environmentId) && !stale;
  const client = getResearchClient();
  const [section, setSection] = useState<InspectorSection>("metrics");
  const [mutating, setMutating] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  // The snapshot is live, so it decides what is shown now; the detail adds what it leaves out.
  const liveJob = findResearchRunJob(run, snapshot.jobs);
  const detail = useLoaded<ResearchRunDetail>(
    JSON.stringify([
      run.status,
      run.endedAt,
      run.integrity,
      liveJob?.state,
      liveJob?.collectionStatus,
      liveJob?.artifacts?.length,
    ]),
    () => client.getRunDetail(run.researchProjectId, run.id, environmentId),
    !stale,
  );
  const job = liveJob ?? detail.data?.job;
  const spec =
    detail.data?.spec ?? snapshot.branches.find((branch) => branch.id === run.branchId)?.spec;
  const backend = snapshot.backends.find((candidate) => candidate.id === run.backendId);
  const runMetrics = [
    ...(detail.data?.metrics ?? []),
    ...snapshot.metrics.filter((metric) => metric.runId === run.id),
  ];

  // The experiment reports these, so a `javascript:` URL must never become a link.
  const trackers = run.trackerUrls.filter((tracker) => isWebUrl(tracker.url));
  const active = isActiveResearchRun(run);
  const incomplete = isIncompleteResearchCollection(job);
  const value = spec ? selectMetricForRun(runMetrics, run.id, spec.metric)?.value : undefined;
  const baseline = researchRunBaseline(runMetrics, spec);
  const delta = researchMetricDelta(value, baseline?.value);
  const improved =
    delta === undefined || delta === 0 ? null : delta > 0 === (spec?.higherIsBetter ?? true);
  const durationMs = runDurationMs(run, job);
  const computeUsd = run.computeUsd ?? job?.usd;
  const specHash = run.specHash ?? spec?.specHash;

  const mutate = (action: () => Promise<void>) => {
    if (!canOperate || mutating) return;
    setMutating(true);
    void action().then(
      () => {
        setMutating(false);
        setConfirmingCancel(false);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  return (
    <section
      aria-label={gt`Run ${{ number: run.number }} inspector`}
      className="@container flex min-w-0 flex-col gap-4 text-xs whitespace-normal"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-muted-foreground tabular-nums">#{run.number}</span>
            <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
              {runVerdictLabel(run, m)}
            </Badge>
            <span className="text-muted-foreground">
              {m(INTEGRITY_VERDICT_LABELS[run.integrity])}
            </span>
            {run.stopReason === "non-finite" ? (
              <span className="text-warning-foreground">
                <T>Non-finite metric</T>
              </span>
            ) : null}
          </div>
          <h3
            dir={textDirection(run.change)}
            className="text-sm font-medium wrap-anywhere text-foreground"
          >
            {run.change}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {active ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={!canOperate || mutating}
              onClick={() => setConfirmingCancel(true)}
            >
              <SquareIcon aria-hidden="true" />
              <T>Cancel run</T>
            </Button>
          ) : null}
          {onClose ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Close run inspector`}
              onClick={onClose}
            >
              <XIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </header>

      {incomplete ? (
        <Alert variant="warning" size="compact">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>
            {job?.collectionStatus === "failed" ? (
              <T>This run’s evidence was not collected</T>
            ) : (
              <T>Some of this run’s evidence is missing</T>
            )}
          </AlertTitle>
          <AlertDescription>
            <span className="wrap-anywhere">
              {job?.collectionError ?? <T>The backend did not return every file.</T>}
            </span>
          </AlertDescription>
          {run.endedAt ? (
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                disabled={!canOperate || mutating}
                onClick={() =>
                  mutate(() =>
                    client
                      .retryCollection(run.researchProjectId, run.id, environmentId)
                      .then(detail.reload),
                  )
                }
              >
                <RefreshCwIcon aria-hidden="true" />
                <T>Retry collection</T>
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @[34rem]:grid-cols-4">
        <Fact
          label={
            <span className="block truncate">
              {spec?.metric ?? <T context="table column: the measured result">Metric</T>}
            </span>
          }
        >
          <span className="font-mono text-base font-semibold">
            {formatMetricCompact(value, spec?.metric)}
          </span>
        </Fact>
        <Fact
          label={baseline?.source === "planned" ? <T>Planned baseline</T> : <T>Paired baseline</T>}
        >
          <span className="font-mono text-base">
            {formatMetricCompact(baseline?.value, spec?.metric)}
          </span>
        </Fact>
        <Fact label={<T>vs. baseline</T>}>
          <span
            className={cn(
              "font-mono text-base",
              improved === null
                ? "text-muted-foreground"
                : improved
                  ? "text-success-foreground"
                  : "text-destructive-foreground",
            )}
          >
            {delta === undefined ? "-" : formatMetricDelta(delta, spec?.metric)}
          </span>
        </Fact>
        <Fact label={<T>95% CI of the gain</T>}>
          {run.gainInterval ? (
            <span className="font-mono" dir="ltr">
              [{formatMetricDelta(run.gainInterval.lower, spec?.metric)},{" "}
              {formatMetricDelta(run.gainInterval.upper, spec?.metric)}]
            </span>
          ) : (
            <span className="text-muted-foreground">
              <T>Needs more matched seeds</T>
            </span>
          )}
        </Fact>
      </dl>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-3 @[34rem]:grid-cols-4">
        <Fact label={<T>Seed</T>}>
          <span className="font-mono">{run.seed ?? "-"}</span>
        </Fact>
        <Fact label={<T>Duration</T>}>
          {durationMs !== undefined ? (
            formatRunDuration(durationMs, m)
          ) : run.status === "running" ? (
            <LiveRunDuration environmentId={environmentId} run={run} job={job} />
          ) : (
            "-"
          )}
        </Fact>
        <Fact label={<T>GPU-h</T>}>
          <span className="font-mono">{run.gpuHours.toFixed(2)}</span>
        </Fact>
        <Fact label={<T>Spend</T>}>
          {computeUsd === undefined ? (
            <T>
              <Var>{formatUsd(run.llmUsd, locale)}</Var> LLM
            </T>
          ) : (
            <T>
              <Var>{formatUsd(computeUsd, locale)}</Var> compute ·{" "}
              <Var>{formatUsd(run.llmUsd, locale)}</Var> LLM
            </T>
          )}
        </Fact>
        <Fact label={<T>Source commit</T>}>
          {run.sourceCommit ? <HashValue value={run.sourceCommit} /> : "-"}
        </Fact>
        <Fact label={<T>Frozen spec</T>}>{specHash ? <HashValue value={specHash} /> : "-"}</Fact>
        <Fact label={<T>Run ID</T>}>
          <HashValue value={run.id} />
        </Fact>
        <Fact label={<T>Backend</T>}>
          <span className="block truncate">{backend?.label ?? run.backendId ?? "-"}</span>
        </Fact>
        {spec?.command ? (
          <Fact label={<T>Command</T>} className="col-span-full">
            <code dir="ltr" className="block font-mono wrap-anywhere">
              {spec.command}
            </code>
          </Fact>
        ) : null}
        {trackers.length > 0 ? (
          <Fact label={<T>Trackers</T>} className="col-span-full">
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {trackers.map((tracker) => (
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
            </span>
          </Fact>
        ) : null}
      </dl>

      <div className="flex min-h-64 flex-col gap-3">
        <div className="max-w-full overflow-x-auto">
          <ToggleGroup
            aria-label={gt`Run evidence`}
            value={[section]}
            onValueChange={(next) => {
              const first = next[0] as InspectorSection | undefined;
              if (first) setSection(first);
            }}
          >
            <Toggle value="metrics">
              <T>Metrics and checks</T>
            </Toggle>
            <Toggle value="logs">
              <T>Logs</T>
            </Toggle>
            <Toggle value="artifacts">
              <T>Artifacts</T>
              {detail.data?.artifacts.length ? (
                <span className="text-muted-foreground tabular-nums">
                  {detail.data.artifacts.length}
                </span>
              ) : null}
            </Toggle>
          </ToggleGroup>
        </div>
        {detail.error && section !== "logs" ? (
          <LoadError message={detail.error} onRetry={detail.reload} />
        ) : null}
        {section === "metrics" ? (
          <MetricsSection run={run} metrics={runMetrics} detail={detail.data} />
        ) : section === "logs" ? (
          <LogsSection environmentId={environmentId} run={run} job={job} stale={stale} />
        ) : detail.data?.artifacts.length ? (
          <RunArtifacts
            environmentId={environmentId}
            run={run}
            artifacts={detail.data.artifacts}
            stale={stale}
          />
        ) : detail.error ? null : (
          <EmptyNote>
            {detail.pending ? (
              <T>Loading artifacts…</T>
            ) : stale && !detail.data ? (
              <T>Reconnect to the environment to load artifacts.</T>
            ) : active || job?.collectionStatus === "pending" ? (
              <T>Artifacts appear here once this run’s evidence is collected.</T>
            ) : (
              <T>This run saved no artifacts.</T>
            )}
          </EmptyNote>
        )}
      </div>

      <AlertDialog open={active && confirmingCancel} onOpenChange={setConfirmingCancel}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Cancel run <Var>{run.number}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This stops the run’s job and records the run as cancelled. If no other run passes
                this step, the workflow may prune the branch.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button size="sm" variant="outline" />}>
              <T>Let it run</T>
            </AlertDialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={!canOperate || mutating}
              onClick={() =>
                mutate(() => client.cancelJob(run.researchProjectId, run.id, environmentId))
              }
            >
              <T>Cancel run</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
