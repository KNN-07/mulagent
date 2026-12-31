import type { ExperimentSpec, Run, RunMetric } from "@t3tools/contracts/research";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { useState } from "react";

import { cn } from "~/lib/utils";

import {
  computeBestSoFarChart,
  DEFAULT_CHART_GEOMETRY,
  type BestSoFarChartModel,
} from "./chart.logic";
import {
  formatMetricCompact,
  runVerdictLabel,
  INTEGRITY_VERDICT_LABELS,
} from "./researchPresentation";

interface BestSoFarChartProps {
  readonly model?: BestSoFarChartModel;
  readonly runs: ReadonlyArray<Run>;
  readonly metrics: ReadonlyArray<RunMetric>;
  readonly spec: Pick<ExperimentSpec, "metric" | "higherIsBetter" | "baseline">;
  readonly scopeLabel?: string | undefined;
  readonly onInspect?: ((runId: Run["id"]) => void) | undefined;
}

export function BestSoFarChart({
  runs,
  metrics,
  spec,
  scopeLabel,
  model: suppliedModel,
  onInspect,
}: BestSoFarChartProps) {
  const gt = useGT();
  const m = useMessages();
  const [selectedId, setSelectedId] = useState<Run["id"] | null>(null);
  const model = suppliedModel ?? computeBestSoFarChart(runs, metrics, spec);
  const selectedPoint =
    model.points.find((point) => point.runId === selectedId) ??
    model.bestPoint ??
    model.points.at(-1);
  const selectedIndex = selectedPoint ? model.points.indexOf(selectedPoint) : -1;
  const selectedRun = runs.find((run) => run.id === selectedPoint?.runId);

  if (!selectedPoint || !selectedRun) {
    return (
      <p className="py-6 text-center text-xs text-muted-foreground">
        <T>No measured runs yet</T>
      </p>
    );
  }

  const { height, padTop } = DEFAULT_CHART_GEOMETRY;
  const plotWidth = model.plotRight - model.plotLeft;
  // Positions are percentages, so the plot fills any width while text and marks keep their size.
  const xAt = (x: number) => `${((x - model.plotLeft) / plotWidth) * 100}%`;
  const chartDescription = gt`Best ${{ metric: spec.metric }} after each run: ${{ best: formatMetricCompact(model.bestValue, spec.metric) }} across ${plural({ total: model.counts.total }, { one: part`${{ total: model.counts.total }} run`, other: part`${{ total: model.counts.total }} runs` })}, ${{ kept: model.counts.kept }} kept, ${{ crashed: model.counts.crashed }} crashed.`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-info" aria-hidden="true" />
            <T>kept</T>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="size-2 rounded-full border border-muted-foreground"
              aria-hidden="true"
            />
            <T>discarded</T>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <XIcon className="size-3 text-destructive" aria-hidden="true" />
            <T>crash</T>
          </span>
          {model.baselineValue !== null ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="w-3 border-t border-dashed border-muted-foreground"
                aria-hidden="true"
              />
              <T>
                baseline <Var>{formatMetricCompact(model.baselineValue, spec.metric)}</Var>
              </T>
            </span>
          ) : null}
        </div>
        <span>
          {spec.higherIsBetter ? (
            <T>Higher is better</T>
          ) : (
            <T>Lower is better, so lower values are plotted higher</T>
          )}
        </span>
      </div>

      <div className="px-4">
        <svg
          height={height}
          className="block w-full overflow-visible"
          role="img"
          aria-label={chartDescription}
        >
          <line
            x1="0"
            y1={model.xAxisY}
            x2="100%"
            y2={model.xAxisY}
            stroke="currentColor"
            className="text-border"
          />

          {model.baselineY !== null ? (
            <line
              x1="0"
              y1={model.baselineY}
              x2="100%"
              y2={model.baselineY}
              stroke="currentColor"
              strokeDasharray="4 4"
              opacity={0.7}
              className="text-muted-foreground"
            />
          ) : null}

          {model.stepPath ? (
            <svg
              viewBox={`${model.plotLeft} 0 ${plotWidth} ${height}`}
              preserveAspectRatio="none"
              width="100%"
              height={height}
              className="overflow-visible"
            >
              <path
                d={model.stepPath}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                className="text-info"
              />
            </svg>
          ) : null}

          <line
            x1={xAt(selectedPoint.x)}
            x2={xAt(selectedPoint.x)}
            y1={padTop}
            y2={model.xAxisY}
            stroke="currentColor"
            className="text-muted-foreground/50"
            strokeDasharray="3 4"
          />
          {model.points.map((point) => {
            const radius = selectedPoint.runId === point.runId ? 5 : 3.5;
            return (
              <svg
                key={point.runId}
                x={xAt(point.x)}
                y={point.y}
                className={cn(
                  "cursor-pointer overflow-visible",
                  point.kind === "crash"
                    ? "text-destructive"
                    : point.kind === "kept"
                      ? "text-info"
                      : "text-muted-foreground",
                )}
                onMouseEnter={() => setSelectedId(point.runId)}
                onClick={() => {
                  setSelectedId(point.runId);
                  onInspect?.(point.runId);
                }}
              >
                <circle r={9} fill="transparent" />
                {point.kind === "crash" ? (
                  <path d="M-4 -4l8 8M4 -4l-8 8" stroke="currentColor" strokeWidth={2} />
                ) : point.kind === "kept" ? (
                  <circle r={radius} fill="currentColor" />
                ) : (
                  <circle
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeDasharray={point.kind === "running" ? "2 2" : undefined}
                  />
                )}
              </svg>
            );
          })}

          {model.bestPoint && model.bestValue !== null ? (
            <text
              x={xAt(model.bestPoint.x)}
              y={Math.max(12, model.bestPoint.y - 11)}
              textAnchor={
                model.bestPoint.x < model.plotLeft + plotWidth * 0.1
                  ? "start"
                  : model.bestPoint.x > model.plotRight - plotWidth * 0.1
                    ? "end"
                    : "middle"
              }
              fontSize="11"
              fill="currentColor"
              stroke="var(--background)"
              strokeWidth={4}
              paintOrder="stroke"
              className="pointer-events-none text-foreground"
            >
              {formatMetricCompact(model.bestValue, spec.metric)}
            </text>
          ) : null}

          <g
            fontSize="11"
            fill="currentColor"
            textAnchor="middle"
            className="text-muted-foreground tabular-nums"
          >
            {model.ticks.map((tick) => (
              <text key={tick.runNumber} x={xAt(tick.x)} y={height - 8}>
                {tick.runNumber}
              </text>
            ))}
          </g>
        </svg>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-border bg-background/60 px-2 py-1.5 text-xs">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Previous run`}
          disabled={selectedIndex <= 0}
          onClick={() => setSelectedId(model.points[selectedIndex - 1]!.runId)}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1" aria-live="polite">
          <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <span className="font-mono font-medium text-foreground tabular-nums">
              <T>
                Run <Var>{selectedPoint.runNumber}</Var>:{" "}
                <Var>{formatMetricCompact(selectedPoint.value, spec.metric)}</Var>
              </T>
            </span>
            <span>{runVerdictLabel(selectedRun, m)}</span>
            <span>{m(INTEGRITY_VERDICT_LABELS[selectedRun.integrity])}</span>
          </div>
          <p className="wrap-anywhere">{selectedPoint.change}</p>
        </div>
        {onInspect ? (
          <Button size="xs" variant="outline" onClick={() => onInspect(selectedRun.id)}>
            <T>Inspect run</T>
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Next run`}
          disabled={selectedIndex >= model.points.length - 1}
          onClick={() => setSelectedId(model.points[selectedIndex + 1]!.runId)}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {scopeLabel
          ? gt`Best ${{ metric: spec.metric }} after each run · ${plural({ total: model.counts.total }, { one: part`${{ total: model.counts.total }} run`, other: part`${{ total: model.counts.total }} runs` })}, ${{ kept: model.counts.kept }} kept, ${{ crashed: model.counts.crashed }} crashed · scope: ${{ scope: scopeLabel }}`
          : gt`Best ${{ metric: spec.metric }} after each run · ${plural({ total: model.counts.total }, { one: part`${{ total: model.counts.total }} run`, other: part`${{ total: model.counts.total }} runs` })}, ${{ kept: model.counts.kept }} kept, ${{ crashed: model.counts.crashed }} crashed`}
      </p>
    </div>
  );
}
