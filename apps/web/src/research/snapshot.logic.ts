import type { BranchId, Finding, ResearchSnapshot, Run, RunMetric } from "@t3tools/contracts";
import type { ComparisonTable, VenueChecklistItem } from "./client";

export function workedDuration(snapshot: ResearchSnapshot, now: number): number {
  const startedByNode = new Map(
    snapshot.sessions?.map((session) => [session.nodeId, session.startedAt]),
  );
  const waitingSince = new Map(
    snapshot.gates.flatMap((gate) =>
      gate.status === "open" && gate.nodeId ? [[gate.nodeId, gate.createdAt] as const] : [],
    ),
  );
  const intervals = snapshot.nodes
    .flatMap((node) => {
      const start = Date.parse(startedByNode.get(node.id) ?? node.startedAt ?? "");
      const closedAt =
        node.endedAt ?? (node.status.startsWith("waiting") ? waitingSince.get(node.id) : undefined);
      const end = closedAt ? Date.parse(closedAt) : node.status === "running" ? now : start;
      return end > start ? [{ start, end }] : [];
    })
    .sort((a, b) => a.start - b.start);
  let total = 0;
  let end = 0;
  for (const interval of intervals) {
    if (interval.end <= end) continue;
    total += interval.end - Math.max(end, interval.start);
    end = interval.end;
  }
  return total;
}

export function comparisonTables(snapshot: ResearchSnapshot): ReadonlyArray<ComparisonTable> {
  const comparisonBranches = snapshot.branches.filter((branch) => branch.spec?.comparisonAxis);
  if (comparisonBranches.length === 0) return [];
  const best = new Map<string, RunMetric>();
  const splitRank = { train: 0, val: 0, test: 2, holdout: 3 };
  for (const metric of snapshot.metrics) {
    const rank = metric.split ? splitRank[metric.split] : 1;
    if (rank === 0 || !Number.isFinite(metric.value)) continue;
    const key = JSON.stringify([metric.runId, metric.name]);
    const previous = best.get(key);
    const previousRank = previous?.split ? splitRank[previous.split] : 1;
    if (
      !previous ||
      rank > previousRank ||
      (rank === previousRank && (metric.step ?? 0) >= (previous.step ?? 0))
    )
      best.set(key, metric);
  }
  const value = (runId: string, metric: string) => best.get(JSON.stringify([runId, metric]))?.value;
  const runsByBranch = new Map<BranchId, Run[]>();
  for (const run of snapshot.runs) {
    const branchRuns = runsByBranch.get(run.branchId);
    if (branchRuns) branchRuns.push(run);
    else runsByBranch.set(run.branchId, [run]);
  }
  return comparisonBranches.flatMap((branch) => {
    const spec = branch.spec;
    if (!spec?.comparisonAxis) return [];
    const groups = new Map<number, { treatment: number; baseline: number; count: number }>();
    for (const run of runsByBranch.get(branch.id) ?? []) {
      if (
        run.status !== "finished" ||
        (run.integrity !== "trusted" && run.integrity !== "preliminary")
      )
        continue;
      const axis = value(run.id, spec.comparisonAxis);
      const treatment = value(run.id, spec.metric);
      const baseline = spec.comparisonBaselineMetric
        ? value(run.id, spec.comparisonBaselineMetric)
        : spec.baseline;
      if (axis === undefined || treatment === undefined || baseline === undefined) continue;
      const group = groups.get(axis) ?? { treatment: 0, baseline: 0, count: 0 };
      group.treatment += treatment;
      group.baseline += baseline;
      group.count += 1;
      groups.set(axis, group);
    }
    if (groups.size === 0) return [];
    return [
      {
        branchId: branch.id,
        axis: spec.comparisonAxis,
        metric: spec.metric,
        rows: [...groups]
          .sort(([a], [b]) => a - b)
          .map(([axisValue, group]) => ({
            axisValue,
            treatmentValue: group.treatment / group.count,
            baselineValue: group.baseline / group.count,
          })),
      },
    ];
  });
}

export function venueChecklist(
  snapshot: ResearchSnapshot,
  finding: Finding,
): readonly VenueChecklistItem[] {
  const evidence = new Set(finding.evidenceRunIds);
  const refs = finding.ciMetricRefs;
  const bound = (ref: NonNullable<Finding["ciMetricRefs"]>["lower"]) =>
    evidence.has(ref.runId)
      ? snapshot.metrics.findLast(
          (metric) =>
            metric.runId === ref.runId && metric.name === ref.name && Number.isFinite(metric.value),
        )?.value
      : undefined;
  const lower = refs && bound(refs.lower);
  const upper = refs && bound(refs.upper);
  const runs = snapshot.runs.filter((run) => evidence.has(run.id));
  return [
    { id: "error-bars", present: lower !== undefined && upper !== undefined && lower <= upper },
    {
      id: "compute",
      present:
        runs.length > 0 &&
        runs.length === evidence.size &&
        runs.every(
          (run) =>
            run.backendId !== undefined &&
            run.endedAt !== undefined &&
            (run.gpuHours > 0 ||
              snapshot.jobs.some((job) => job.runId === run.id && job.gpus === 0)),
        ),
    },
    { id: "limitations", present: finding.caveats.some((caveat) => caveat.trim().length > 0) },
  ];
}
