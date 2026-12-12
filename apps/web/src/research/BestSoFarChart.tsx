import type { ExperimentSpec, Run, RunMetric } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { useState } from "react";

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
}

export function BestSoFarChart({
  runs,
  metrics,
  spec,
  scopeLabel,
  model: suppliedModel,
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

  const chartDescription = gt`Best ${{ metric: spec.metric }} after each run: ${{ best: formatMetricCompact(model.bestValue, spec.metric) }} across ${{ total: model.counts.total }} runs, ${{ kept: model.counts.kept }} kept, ${{ crashed: model.counts.crashed }} crashed.`;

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
            <span className="font-mono text-destructive" aria-hidden="true">
              ×
            </span>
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
        <span>{spec.higherIsBetter ? <T>Higher is better</T> : <T>Lower is better</T>}</span>
      </div>

      <svg
        viewBox={`0 0 ${DEFAULT_CHART_GEOMETRY.width} ${DEFAULT_CHART_GEOMETRY.height}`}
        className="block w-full max-w-xl"
        role="img"
        aria-label={chartDescription}
      >
        <line
          x1={model.plotLeft}
          y1={model.xAxisY}
          x2={model.plotRight}
          y2={model.xAxisY}
          stroke="currentColor"
          className="text-border"
        />

        {model.baselineY !== null && model.baselineValue !== null ? (
          <g className="text-muted-foreground">
            <line
              x1={model.plotLeft}
              y1={model.baselineY}
              x2={model.plotRight}
              y2={model.baselineY}
              stroke="currentColor"
              strokeDasharray="3 3"
              opacity={0.7}
            />
          </g>
        ) : null}

        {model.stepPath ? (
          <path
            d={model.stepPath}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            className="text-info"
          />
        ) : null}

        <line
          x1={selectedPoint.x}
          x2={selectedPoint.x}
          y1={DEFAULT_CHART_GEOMETRY.padTop}
          y2={model.xAxisY}
          stroke="currentColor"
          className="text-muted-foreground/50"
          strokeDasharray="2 3"
        />
        {model.points.map((point) => {
          const isSelected = selectedPoint.runId === point.runId;
          if (point.kind === "crash") {
            return (
              <g
                key={point.runId}
                className="cursor-pointer text-destructive"
                onMouseEnter={() => setSelectedId(point.runId)}
                onClick={() => setSelectedId(point.runId)}
              >
                <path
                  d={`M${point.x - 3} ${point.y - 3}l6 6M${point.x + 3} ${point.y - 3}l-6 6`}
                  stroke="currentColor"
                  strokeWidth={1.5}
                />
              </g>
            );
          }

          if (point.kind === "kept") {
            return (
              <circle
                key={point.runId}
                cx={point.x}
                cy={point.y}
                r={isSelected ? 3.5 : 2.5}
                fill="currentColor"
                className="cursor-pointer text-info"
                onMouseEnter={() => setSelectedId(point.runId)}
                onClick={() => setSelectedId(point.runId)}
              />
            );
          }

          return (
            <circle
              key={point.runId}
              cx={point.x}
              cy={point.y}
              r={isSelected ? 3.5 : 2.5}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.2}
              strokeDasharray={point.kind === "running" ? "1.5 1.5" : undefined}
              className="cursor-pointer text-muted-foreground"
              onMouseEnter={() => setSelectedId(point.runId)}
              onClick={() => setSelectedId(point.runId)}
            />
          );
        })}

        {model.bestPoint && model.bestValue !== null ? (
          <text
            x={model.bestPoint.x}
            y={Math.max(12, model.bestPoint.y - 7)}
            textAnchor={
              model.bestPoint.x < 45
                ? "start"
                : model.bestPoint.x > DEFAULT_CHART_GEOMETRY.width - 45
                  ? "end"
                  : "middle"
            }
            fontSize="9"
            fill="currentColor"
            className="text-foreground"
          >
            {formatMetricCompact(model.bestValue, spec.metric)}
          </text>
        ) : null}

        <g fontSize="9" fill="currentColor" textAnchor="middle" className="text-muted-foreground">
          {model.ticks.map((tick) => (
            <text key={tick.runNumber} x={tick.x} y={DEFAULT_CHART_GEOMETRY.height - 8}>
              {tick.runNumber}
            </text>
          ))}
        </g>
      </svg>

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
        {scopeLabel ? (
          <T>
            Best <Var>{spec.metric}</Var> after each run · <Var>{model.counts.total}</Var> runs,{" "}
            <Var>{model.counts.kept}</Var> kept, <Var>{model.counts.crashed}</Var> crashed · scope:{" "}
            <Var>{scopeLabel}</Var>
          </T>
        ) : (
          <T>
            Best <Var>{spec.metric}</Var> after each run · <Var>{model.counts.total}</Var> runs,{" "}
            <Var>{model.counts.kept}</Var> kept, <Var>{model.counts.crashed}</Var> crashed
          </T>
        )}
      </p>
    </div>
  );
}
