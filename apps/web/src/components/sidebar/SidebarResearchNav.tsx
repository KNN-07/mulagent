import type { EnvironmentId, ResearchActivity } from "@t3tools/contracts";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CpuIcon, FileSpreadsheetIcon, LayersIcon, RefreshCwIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { computeGpuCapacitySummary } from "~/research/researchPresentation";
import { useResearchBackends, useResolvedResearchEnvironmentId } from "~/research/researchStore";
import { useSidebarMobile } from "../ui/sidebar";

export function useActiveResearchEnvironmentId(): EnvironmentId | null {
  const params = useParams({ strict: false }) as { readonly environmentId?: string };
  return useResolvedResearchEnvironmentId(
    params.environmentId ? (params.environmentId as EnvironmentId) : null,
  );
}

export function SidebarResearchNav({
  environmentId,
  activity,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly activity: ResearchActivity | null;
}) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const backendsResource = useResearchBackends(environmentId);
  const { isMobile, setOpenMobile } = useSidebarMobile();

  if (!environmentId) return null;

  const gpuSummary = computeGpuCapacitySummary(backendsResource.data ?? []);
  const envPrefix = `/research/env/${environmentId}`;
  const isAgents = pathname === `${envPrefix}/agents`;
  const isAutoresearch = pathname === `${envPrefix}/autoresearch`;
  const isCompute = pathname === `${envPrefix}/compute`;
  const isExperiments = pathname === `${envPrefix}/experiments`;

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const rowClass = (active: boolean) =>
    cn(
      "flex h-8 w-full items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      active
        ? "bg-sidebar-row-hover font-medium text-sidebar-foreground"
        : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
    );

  const runningAgentsLabel =
    activity !== null ? gt("{count} running", { count: activity.runningAgents }) : null;
  const runningLoopsLabel =
    activity !== null
      ? gt("{count, plural, one {{count} loop} other {{count} loops}}", {
          count: activity.runningLoops,
        })
      : null;
  const gpuCountLabel = gpuSummary.allKnown
    ? gt("{used}/{total} GPUs", {
        used: gpuSummary.gpusInUse,
        total: gpuSummary.gpusTotal,
      })
    : null;

  return (
    <nav aria-label={gt("Research navigation")} className="mb-2 flex flex-col gap-0.5">
      <Link
        to="/research/env/$environmentId/agents"
        params={{ environmentId }}
        aria-current={isAgents ? "page" : undefined}
        onClick={closeMobile}
        className={rowClass(isAgents)}
      >
        <LayersIcon aria-hidden="true" className="size-4 shrink-0 text-sidebar-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <T>Agents</T>
        </span>
        {runningAgentsLabel !== null ? (
          <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
            {runningAgentsLabel}
          </span>
        ) : null}
      </Link>

      <Link
        to="/research/env/$environmentId/autoresearch"
        params={{ environmentId }}
        aria-current={isAutoresearch ? "page" : undefined}
        onClick={closeMobile}
        className={rowClass(isAutoresearch)}
      >
        <RefreshCwIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-sidebar-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate">
          <T>Autoresearch</T>
        </span>
        {runningLoopsLabel !== null ? (
          <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
            {runningLoopsLabel}
          </span>
        ) : null}
      </Link>

      <Link
        to="/research/env/$environmentId/compute"
        params={{ environmentId }}
        aria-current={isCompute ? "page" : undefined}
        onClick={closeMobile}
        className={rowClass(isCompute)}
      >
        <CpuIcon aria-hidden="true" className="size-4 shrink-0 text-sidebar-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <T>Compute</T>
        </span>
        {gpuCountLabel !== null ? (
          <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
            {gpuCountLabel}
          </span>
        ) : null}
      </Link>

      <Link
        to="/research/env/$environmentId/experiments"
        params={{ environmentId }}
        aria-current={isExperiments ? "page" : undefined}
        onClick={closeMobile}
        className={rowClass(isExperiments)}
      >
        <FileSpreadsheetIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-sidebar-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate">
          <T>Experiment log</T>
        </span>
      </Link>
    </nav>
  );
}

export function SidebarComputeFooter() {
  const gt = useGT();
  const environmentId = useActiveResearchEnvironmentId();
  const backendsResource = useResearchBackends(environmentId);
  const { isMobile, setOpenMobile } = useSidebarMobile();

  if (!environmentId || !backendsResource.data) return null;

  const summary = computeGpuCapacitySummary(backendsResource.data);
  if (!summary.allKnown) return null;

  const segmentCount = Math.min(summary.gpusTotal, 16);
  const filledSegments =
    summary.gpusTotal > 0 ? Math.round((summary.gpusInUse / summary.gpusTotal) * segmentCount) : 0;

  return (
    <Link
      to="/research/env/$environmentId/compute"
      params={{ environmentId }}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
      }}
      aria-label={gt("Compute capacity: {used} of {total} GPUs in use", {
        used: summary.gpusInUse,
        total: summary.gpusTotal,
      })}
      className="mx-1 mb-1.5 flex flex-col gap-2 rounded-lg border border-sidebar-border bg-card/50 px-2.5 py-2 transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-sidebar-foreground tabular-nums">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
          <T>
            <Var>{summary.gpusInUse}</Var>/<Var>{summary.gpusTotal}</Var> GPUs
          </T>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={gt("GPU utilization")}
        aria-valuenow={summary.gpusInUse}
        aria-valuemin={0}
        aria-valuemax={summary.gpusTotal}
        className="flex items-center gap-1"
      >
        {Array.from({ length: segmentCount }, (_, idx) => (
          <span
            key={idx}
            aria-hidden="true"
            className={cn(
              "h-1 flex-1 rounded-full",
              idx < filledSegments ? "bg-success" : "bg-sidebar-border",
            )}
          />
        ))}
      </div>
    </Link>
  );
}
