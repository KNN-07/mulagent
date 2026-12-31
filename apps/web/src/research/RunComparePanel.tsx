import {
  comparisonDiffBlocks,
  comparisonMetricDirection,
  type ComparisonDiffBlock,
} from "@t3tools/client-runtime/state/research-compare";
import { formatGpuHours, isActiveResearchRun } from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResearchBranch, ResearchRunComparison, Run } from "@t3tools/contracts/research";
import { selectMetricForRun } from "@t3tools/research-report/placeholders";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowLeftRightIcon, RefreshCwIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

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
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";

import type { ResearchWorkspaceSnapshot } from "./client";
import {
  formatMetricCompact,
  formatMetricDelta,
  INTEGRITY_VERDICT_LABELS,
  integrityBadgeVariant,
  RUN_STATUS_LABELS,
  runStatusBadgeVariant,
  SPLIT_LABELS,
  type ResearchBadgeVariant,
} from "./researchPresentation";
import { getResearchClient } from "./researchStore";
import { useLoaded } from "./useLoaded";

type Compatibility = ResearchRunComparison["compatibility"];

const COMPATIBILITY_LABELS: Record<
  Compatibility["status"],
  { readonly label: string | Msg; readonly variant: ResearchBadgeVariant }
> = {
  compatible: {
    label: msg({ context: "whether two experiment runs can be compared" })`Compatible`,
    variant: "success",
  },
  caution: {
    label: msg({ context: "whether two experiment runs can be compared" })`Caution`,
    variant: "warning",
  },
  incompatible: {
    label: msg({ context: "whether two experiment runs can be compared" })`Incompatible`,
    variant: "error",
  },
};

const REASON_LABELS: Record<Compatibility["reasons"][number], string> = {
  "different-metric": msg("The plans use different primary metrics."),
  "different-direction": msg("The plans disagree on whether a higher score is better."),
  "different-split": msg("The runs were scored on different evaluation splits."),
  "different-data-hash": msg("The runs used different data."),
  "different-split-hash": msg("The contents of the evaluation split differ."),
  "different-eval-lock": msg("The locked evaluation file or its commit differs."),
  "different-spec": msg("The runs follow different frozen plans."),
  "missing-evidence": msg("Some evidence needed to check the protocol is missing."),
};

const DIFF_UNAVAILABLE: Record<
  NonNullable<ResearchRunComparison["diffUnavailableReason"]>,
  string
> = {
  "identical-commits": msg("Both runs used the same code checkpoint."),
  "missing-commit": msg("At least one run did not record its code checkpoint."),
  "invalid-commit": msg("At least one run recorded a code checkpoint that cannot be read."),
  "git-unavailable": msg("The code checkpoints could not be read from the project’s repository."),
};

const DIFF_BLOCK_CLASSES: Record<ComparisonDiffBlock["kind"], string> = {
  file: "text-muted-foreground",
  hunk: "text-info-foreground",
  added: "bg-diff-addition/10 text-diff-addition-foreground",
  removed: "bg-diff-deletion/10 text-diff-deletion-foreground",
  context: "text-foreground",
};

function PanelSection({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h3 className="mb-1.5 text-xs font-medium text-foreground">{title}</h3>
      {children}
    </section>
  );
}

function RunSlot({
  role,
  run,
  branch,
  onClear,
}: {
  readonly role: "base" | "target";
  readonly run: Run | undefined;
  readonly branch: ResearchBranch | undefined;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="flex min-w-0 flex-1 basis-56 items-start justify-between gap-2 rounded-lg border border-border bg-background/50 px-3 py-2">
      <div className="min-w-0">
        <p className="text-2xs text-muted-foreground">
          {role === "base" ? <T>Base run</T> : <T>Target run</T>}
        </p>
        {run ? (
          <>
            <p className="mt-0.5 text-xs font-medium wrap-anywhere text-foreground">
              <span className="font-mono tabular-nums">#{run.number}</span> <bdi>{run.change}</bdi>
            </p>
            <p className="text-2xs wrap-anywhere text-muted-foreground">
              <bdi>{branch ? `${branch.label} · ${branch.title}` : run.branchId}</bdi>
            </p>
            <p className="mt-1.5 flex flex-wrap gap-1">
              <Badge size="sm" variant={runStatusBadgeVariant(run.status)}>
                {m(RUN_STATUS_LABELS[run.status])}
              </Badge>
              <Badge size="sm" variant={integrityBadgeVariant(run.integrity)}>
                {m(INTEGRITY_VERDICT_LABELS[run.integrity])}
              </Badge>
            </p>
          </>
        ) : (
          <p className="mt-0.5 text-xs text-muted-foreground">
            <T>Select a run below.</T>
          </p>
        )}
      </div>
      {run ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={role === "base" ? gt`Clear base run` : gt`Clear target run`}
          onClick={onClear}
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

function CompatibilityBanner({
  compatibility,
  runs,
}: {
  readonly compatibility: Compatibility;
  readonly runs: readonly [Run, Run];
}) {
  const m = useMessages();
  const { label, variant } = COMPATIBILITY_LABELS[compatibility.status];
  const settled = runs.every((run) => run.status === "finished" && run.integrity === "trusted");
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2.5",
        compatibility.status === "compatible"
          ? "border-border"
          : compatibility.status === "caution"
            ? "border-warning/32 bg-warning-surface"
            : "border-error/32 bg-error-surface",
      )}
    >
      <Badge size="default" variant={variant}>
        {m(label)}
      </Badge>
      <div className="min-w-0 flex-1 basis-60 text-foreground">
        {compatibility.reasons.length === 0 ? (
          <p>
            <T>Both runs follow the same evaluation protocol.</T>
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {compatibility.reasons.map((reason) => (
              <li key={reason}>{m(REASON_LABELS[reason])}</li>
            ))}
          </ul>
        )}
        {!settled ? (
          <p className="mt-1 text-muted-foreground">
            <T>
              At least one run has not finished with trusted evidence, so these numbers do not
              support a conclusion yet.
            </T>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function NumberCell({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <TableCell className="text-right">
      <span dir="ltr" className={cn("font-mono tabular-nums", className)}>
        {children}
      </span>
    </TableCell>
  );
}

function ComparisonHead({
  first,
  showDelta = true,
}: {
  readonly first: ReactNode;
  readonly showDelta?: boolean;
}) {
  return (
    <TableHeader>
      <TableRow>
        <TableHead>{first}</TableHead>
        <TableHead className={showDelta ? "text-right" : undefined}>
          <T context="the first of two compared runs">Base</T>
        </TableHead>
        <TableHead className={showDelta ? "text-right" : undefined}>
          <T context="the second of two compared runs">Target</T>
        </TableHead>
        {showDelta ? (
          <TableHead className="text-right">
            <T context="change from the base run to the target run">Change</T>
          </TableHead>
        ) : null}
      </TableRow>
    </TableHeader>
  );
}

function MetricDeltas({
  comparison,
  snapshot,
  base,
  target,
}: {
  readonly comparison: ResearchRunComparison;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly base: Run;
  readonly target: Run;
}) {
  const m = useMessages();
  const specs = [base, target].map(
    (run) => snapshot.branches.find((branch) => branch.id === run.branchId)?.spec,
  );
  const primary = new Set(specs.flatMap((spec) => (spec ? [spec.metric] : [])));
  const measured = new Set(comparison.metricDeltas.map((row) => row.name));
  const rows = [
    ...comparison.metricDeltas.toSorted(
      (a, b) => Number(primary.has(b.name)) - Number(primary.has(a.name)),
    ),
    // A primary metric that one run lacks or logged as NaN has no delta, and must not go missing.
    ...[...primary]
      .filter((name) => !measured.has(name))
      .map((name) => ({
        name,
        split: undefined,
        base: selectMetricForRun(snapshot.metrics, base.id, name)?.value,
        target: selectMetricForRun(snapshot.metrics, target.id, name)?.value,
        delta: undefined,
      })),
  ];
  if (rows.length === 0)
    return (
      <p className="py-2 text-muted-foreground">
        <T>The runs share no recorded metrics.</T>
      </p>
    );
  return (
    <Table>
      <ComparisonHead first={<T>Metric</T>} />
      <TableBody>
        {rows.map((row) => {
          const higherIsBetter = comparisonMetricDirection(row.name, specs);
          const improved =
            higherIsBetter === undefined || !row.delta ? null : row.delta > 0 === higherIsBetter;
          return (
            <TableRow key={JSON.stringify([row.name, row.split])}>
              <TableCell className="whitespace-normal">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <code dir="ltr" className="font-mono wrap-anywhere">
                    {row.name}
                  </code>
                  {row.split ? (
                    <span className="text-2xs text-muted-foreground">
                      {m(SPLIT_LABELS[row.split])}
                    </span>
                  ) : null}
                  {primary.has(row.name) ? (
                    <Badge size="sm" variant="outline">
                      <T context="the main metric of an experiment">Primary</T>
                    </Badge>
                  ) : null}
                </span>
              </TableCell>
              <NumberCell>{formatMetricCompact(row.base, row.name)}</NumberCell>
              <NumberCell>{formatMetricCompact(row.target, row.name)}</NumberCell>
              <NumberCell
                className={
                  improved === null
                    ? "text-muted-foreground"
                    : improved
                      ? "text-success-foreground"
                      : "text-destructive-foreground"
                }
              >
                {row.delta === undefined || !Number.isFinite(row.delta)
                  ? "-"
                  : formatMetricDelta(row.delta, row.name)}
              </NumberCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

type ParameterDiff = ResearchRunComparison["parameterDiffs"][number];

function ParameterValue({ value }: { readonly value: ParameterDiff["base"] }) {
  return (
    <TableCell className="whitespace-normal align-top">
      <code dir="ltr" className="font-mono wrap-anywhere">
        {value === undefined ? "-" : typeof value === "string" ? value : JSON.stringify(value)}
      </code>
    </TableCell>
  );
}

function ParameterDiffs({ diffs }: { readonly diffs: readonly ParameterDiff[] }) {
  if (diffs.length === 0)
    return (
      <p className="py-2 text-muted-foreground">
        <T>No recorded parameters differ.</T>
      </p>
    );
  return (
    <Table>
      <ComparisonHead first={<T>Parameter</T>} showDelta={false} />
      <TableBody>
        {diffs.map((diff) => (
          <TableRow key={diff.name}>
            <TableCell className="whitespace-normal align-top">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <code dir="ltr" className="font-mono wrap-anywhere">
                  {diff.name}
                </code>
                <Badge
                  size="sm"
                  variant={
                    diff.kind === "added"
                      ? "success"
                      : diff.kind === "removed"
                        ? "error"
                        : "secondary"
                  }
                >
                  {diff.kind === "added" ? (
                    <T context="a parameter only the target run has">Added</T>
                  ) : diff.kind === "removed" ? (
                    <T context="a parameter only the base run has">Removed</T>
                  ) : (
                    <T context="a parameter with a different value in each run">Changed</T>
                  )}
                </Badge>
              </span>
            </TableCell>
            <ParameterValue value={diff.base} />
            <ParameterValue value={diff.target} />
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function runDurationMs(run: Run) {
  return run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.createdAt) : undefined;
}

function ResourceDeltas({
  deltas,
  base,
  target,
}: {
  readonly deltas: ResearchRunComparison["resourceDeltas"];
  readonly base: Run;
  readonly target: Run;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const usd = (value: number) => formatUsd(value, locale);
  const duration = (value: number) => formatDuration(value, m);
  const rows = [
    {
      id: "gpu-hours",
      label: <T>GPU-hours</T>,
      base: base.gpuHours,
      target: target.gpuHours,
      delta: deltas.gpuHours,
      format: formatGpuHours,
    },
    {
      id: "cost",
      label: <T>Compute cost</T>,
      base: base.computeUsd,
      target: target.computeUsd,
      delta: deltas.computeUsd,
      format: usd,
    },
    {
      id: "duration",
      label: <T>Duration</T>,
      base: runDurationMs(base),
      target: runDurationMs(target),
      delta: deltas.durationMs,
      format: duration,
    },
  ];
  const show = (value: number | null | undefined, format: (value: number) => string) =>
    value === null || value === undefined || !Number.isFinite(value) ? "-" : format(value);
  return (
    <Table>
      <ComparisonHead first={<T>Resource</T>} />
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell>{row.label}</TableCell>
            <NumberCell>{show(row.base, row.format)}</NumberCell>
            <NumberCell>{show(row.target, row.format)}</NumberCell>
            <NumberCell className="text-muted-foreground">
              {show(row.delta, (value) =>
                value === 0
                  ? row.format(0)
                  : `${value > 0 ? "+" : "-"}${row.format(Math.abs(value))}`,
              )}
            </NumberCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function CodeDiff({ comparison }: { readonly comparison: ResearchRunComparison }) {
  const gt = useGT();
  const m = useMessages();
  const { diff, diffTruncated, diffUnavailableReason } = comparison;
  if (!diff)
    return (
      <p className="py-2 text-muted-foreground">
        {diffUnavailableReason ? (
          m(DIFF_UNAVAILABLE[diffUnavailableReason])
        ) : (
          <T>The code checkpoints have the same contents.</T>
        )}
      </p>
    );
  return (
    <>
      {diffTruncated ? (
        <p className="mb-1.5 flex flex-wrap items-center gap-2 text-muted-foreground">
          <Badge size="sm" variant="warning">
            <T context="a code diff that was cut short">Truncated</T>
          </Badge>
          <T>Only the start of this diff is shown.</T>
        </p>
      ) : null}
      <pre
        dir="ltr"
        tabIndex={0}
        aria-label={gt`Code changes from base run to target run`}
        className="max-h-96 overflow-auto rounded-lg bg-code py-2 font-mono text-xs leading-relaxed"
      >
        {comparisonDiffBlocks(diff).map((block) => (
          <span
            key={block.line}
            className={cn("block w-max min-w-full px-3", DIFF_BLOCK_CLASSES[block.kind])}
          >
            {block.text}
          </span>
        ))}
      </pre>
    </>
  );
}

function revealComparison(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function ComparisonResult({
  environmentId,
  snapshot,
  base,
  target,
  stale,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly base: Run;
  readonly target: Run;
  readonly stale: boolean;
}) {
  const comparison = useLoaded<ResearchRunComparison>(
    JSON.stringify([base, target].map((run) => [run.status, run.integrity, run.endedAt])),
    () =>
      getResearchClient().compareRuns(
        {
          researchProjectId: snapshot.project.id,
          baseRunId: base.id,
          targetRunId: target.id,
        },
        environmentId,
      ),
    !stale,
  );
  const { data } = comparison;
  return (
    <div ref={revealComparison} className="flex min-w-0 flex-col gap-5">
      {comparison.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive-foreground">
          <span className="min-w-0 wrap-anywhere">{comparison.error}</span>
          <Button size="xs" variant="outline" onClick={comparison.reload}>
            <T>Try again</T>
          </Button>
        </div>
      ) : !data ? (
        <p role="status" className="py-6 text-center text-muted-foreground">
          {stale ? (
            <T>Reconnect to the environment to compare these runs.</T>
          ) : (
            <T>Comparing runs…</T>
          )}
        </p>
      ) : null}
      {data ? (
        <>
          <CompatibilityBanner compatibility={data.compatibility} runs={[base, target]} />
          <PanelSection title={<T>Metrics</T>}>
            <MetricDeltas comparison={data} snapshot={snapshot} base={base} target={target} />
          </PanelSection>
          <div className="grid grid-cols-1 items-start gap-x-8 gap-y-5 @[56rem]:grid-cols-2">
            <PanelSection title={<T>Parameters</T>}>
              <ParameterDiffs diffs={data.parameterDiffs} />
            </PanelSection>
            <PanelSection title={<T>Resources and cost</T>}>
              <ResourceDeltas deltas={data.resourceDeltas} base={base} target={target} />
            </PanelSection>
          </div>
          <PanelSection title={<T>Code changes</T>}>
            <CodeDiff comparison={data} />
          </PanelSection>
          {isActiveResearchRun(base) || isActiveResearchRun(target) ? (
            <div className="flex justify-end">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={stale || comparison.pending}
                onClick={comparison.reload}
              >
                <RefreshCwIcon aria-hidden="true" />
                <T>Refresh comparison</T>
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export interface RunSelection {
  readonly base: Run["id"] | null;
  readonly target: Run["id"] | null;
}

/** Fills the base first, then the target. Selecting a chosen run again releases it. */
export function toggleRunSelection(selection: RunSelection, id: Run["id"]): RunSelection {
  if (selection.base === id) return { ...selection, base: null };
  if (selection.target === id) return { ...selection, target: null };
  return selection.base === null ? { ...selection, base: id } : { ...selection, target: id };
}

export function RunComparePanel({
  environmentId,
  snapshot,
  selection,
  stale,
  onSelectionChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly selection: RunSelection;
  readonly stale: boolean;
  readonly onSelectionChange: (selection: RunSelection) => void;
}) {
  const gt = useGT();
  const find = (id: Run["id"] | null) => snapshot.runs.find((run) => run.id === id);
  const branchOf = (run: Run | undefined) =>
    snapshot.branches.find((branch) => branch.id === run?.branchId);
  const base = find(selection.base);
  const target = find(selection.target);
  return (
    <section
      aria-label={gt`Run comparison`}
      className="@container flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <RunSlot
          role="base"
          run={base}
          branch={branchOf(base)}
          onClear={() => onSelectionChange({ ...selection, base: null })}
        />
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Swap base and target runs`}
          disabled={!base && !target}
          onClick={() => onSelectionChange({ base: selection.target, target: selection.base })}
        >
          <ArrowLeftRightIcon aria-hidden="true" />
        </Button>
        <RunSlot
          role="target"
          run={target}
          branch={branchOf(target)}
          onClear={() => onSelectionChange({ ...selection, target: null })}
        />
      </div>
      {base && target ? (
        <ComparisonResult
          key={JSON.stringify([base.id, target.id])}
          environmentId={environmentId}
          snapshot={snapshot}
          base={base}
          target={target}
          stale={stale}
        />
      ) : null}
    </section>
  );
}
