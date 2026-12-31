import type {
  ExperimentSpec,
  ResearchRunComparison,
  ResearchRunDetail,
  RunMetric,
} from "@t3tools/contracts/research";
import { sameData } from "./sameData.ts";

type Reason = ResearchRunComparison["compatibility"]["reasons"][number];

function latestMetrics(metrics: Iterable<RunMetric>) {
  const latest = new Map<string, RunMetric>();
  for (const metric of metrics) {
    const key = JSON.stringify([metric.name, metric.split]);
    if ((latest.get(key)?.step ?? -1) <= (metric.step ?? -1)) latest.set(key, metric);
  }
  return latest;
}

function evaluationSplits(detail: ResearchRunDetail, metrics: Map<string, RunMetric>) {
  return ["holdout", "test", "val"].filter((split) =>
    Number.isFinite(metrics.get(JSON.stringify([detail.spec?.metric, split]))?.value),
  );
}

function sameCommit(a: string, b: string) {
  const hex = /^[0-9a-f]{4,64}$/i;
  if (!hex.test(a) || !hex.test(b)) return false;
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left.startsWith(right) || right.startsWith(left);
}

function protocol(
  base: ResearchRunDetail,
  target: ResearchRunDetail,
  baseMetrics: Map<string, RunMetric>,
  targetMetrics: Map<string, RunMetric>,
): ResearchRunComparison["compatibility"] {
  const reasons = new Set<Reason>();
  function check(a: unknown, b: unknown, reason: Reason) {
    if (a === undefined || b === undefined) reasons.add("missing-evidence");
    else if (a !== b) reasons.add(reason);
  }
  const a = base.spec;
  const b = target.spec;
  check(a?.metric, b?.metric, "different-metric");
  check(a?.higherIsBetter, b?.higherIsBetter, "different-direction");
  check(a?.splitId, b?.splitId, "different-split");
  const baseSplits = evaluationSplits(base, baseMetrics);
  const targetSplits = evaluationSplits(target, targetMetrics);
  if (!baseSplits.length || !targetSplits.length) reasons.add("missing-evidence");
  else if (!baseSplits.some((split) => targetSplits.includes(split)))
    reasons.add("different-split");
  check(base.run.dataHash, target.run.dataHash, "different-data-hash");
  if (!a?.lockedEval || !b?.lockedEval) reasons.add("missing-evidence");
  else if (!sameCommit(a.lockedEval.commit, b.lockedEval.commit))
    reasons.add("different-eval-lock");
  check(a?.lockedEval?.path, b?.lockedEval?.path, "different-eval-lock");
  check(base.run.specHash ?? a?.specHash, target.run.specHash ?? b?.specHash, "different-spec");
  const recordedSplit = (detail: ResearchRunDetail) =>
    typeof detail.params.splitHash === "string" ? detail.params.splitHash : detail.spec?.splitHash;
  check(recordedSplit(base), recordedSplit(target), "different-split-hash");
  for (const detail of [base, target]) {
    if (detail.spec?.splitHash)
      check(recordedSplit(detail), detail.spec.splitHash, "different-split-hash");
    if (detail.spec?.specHash && detail.run.specHash)
      check(detail.run.specHash, detail.spec.specHash, "different-spec");
    if (typeof detail.params.specHash === "string")
      check(detail.params.specHash, detail.run.specHash ?? detail.spec?.specHash, "different-spec");
  }
  const incompatible = [...reasons].some(
    (reason) => reason !== "different-spec" && reason !== "missing-evidence",
  );
  return {
    status: incompatible ? "incompatible" : reasons.size ? "caution" : "compatible",
    reasons: [...reasons],
  };
}

function delta(base?: number, target?: number) {
  if (base === undefined || target === undefined) return null;
  const value = target - base;
  return Number.isFinite(value) ? value : null;
}

function duration({ run }: ResearchRunDetail) {
  const elapsed = Date.parse(run.endedAt ?? "") - Date.parse(run.createdAt);
  return elapsed >= 0 ? elapsed : undefined;
}

export function compareResearchRuns(
  base: ResearchRunDetail,
  target: ResearchRunDetail,
): Omit<ResearchRunComparison, "diff" | "diffTruncated" | "diffUnavailableReason"> {
  const left = latestMetrics(base.metrics);
  const right = latestMetrics(target.metrics);
  const metricDeltas = [];
  for (const [key, metric] of left) {
    const other = right.get(key);
    if (!other) continue;
    const difference = delta(metric.value, other.value);
    if (difference !== null)
      metricDeltas.push({
        name: metric.name,
        split: metric.split,
        base: metric.value,
        target: other.value,
        delta: difference,
      });
  }
  const parameterDiffs: ResearchRunComparison["parameterDiffs"][number][] = [];
  const names = new Set([...Object.keys(base.params), ...Object.keys(target.params)]);
  for (const name of names) {
    const a = base.params[name];
    const b = target.params[name];
    if (!Object.hasOwn(base.params, name)) parameterDiffs.push({ name, kind: "added", target: b });
    else if (!Object.hasOwn(target.params, name))
      parameterDiffs.push({ name, kind: "removed", base: a });
    else if (!sameData(a, b)) parameterDiffs.push({ name, kind: "changed", base: a, target: b });
  }
  return {
    researchProjectId: base.run.researchProjectId,
    baseRunId: base.run.id,
    targetRunId: target.run.id,
    compatibility: protocol(base, target, left, right),
    metricDeltas,
    parameterDiffs,
    resourceDeltas: {
      gpuHours: delta(base.run.gpuHours, target.run.gpuHours),
      computeUsd: delta(base.run.computeUsd, target.run.computeUsd),
      durationMs: delta(duration(base), duration(target)),
    },
  };
}

/** Whether a higher value of this metric is better, or nothing when the plans do not agree on one. */
export function comparisonMetricDirection(
  name: string,
  specs: ReadonlyArray<Pick<ExperimentSpec, "metric" | "higherIsBetter"> | undefined>,
): boolean | undefined {
  const directions = new Set(
    specs.flatMap((spec) => (spec?.metric === name ? [spec.higherIsBetter] : [])),
  );
  return directions.size === 1 ? [...directions][0] : undefined;
}

export interface ComparisonMetricRow {
  readonly name: string;
  readonly split: RunMetric["split"];
  readonly primary: boolean;
  readonly base: number | undefined;
  readonly target: number | undefined;
  readonly delta: number | undefined;
}

const ROW_SPLITS = ["holdout", "test", "val", undefined, "train"] as const;

/**
 * The shared metrics, primary ones first. A comparison has no delta for a score that one run lacks
 * or logged as NaN, so each primary split without one gets its own row. A plan is judged on held-out
 * data, so a primary metric without any gets an empty holdout row.
 */
export function comparisonMetricRows(
  comparison: Pick<ResearchRunComparison, "baseRunId" | "targetRunId" | "metricDeltas">,
  metrics: readonly RunMetric[],
  primary: ReadonlySet<string>,
): readonly ComparisonMetricRow[] {
  const key = (name: string, split: RunMetric["split"]) => JSON.stringify([name, split]);
  const compared = new Set(comparison.metricDeltas.map(({ name, split }) => key(name, split)));
  const [base, target] = [comparison.baseRunId, comparison.targetRunId].map((id) =>
    latestMetrics(metrics.filter((metric) => metric.runId === id && primary.has(metric.name))),
  ) as [Map<string, RunMetric>, Map<string, RunMetric>];
  const missing = [...primary].flatMap((name) => {
    const recorded = ROW_SPLITS.filter((split) =>
      [compared, base, target].some((rows) => rows.has(key(name, split))),
    );
    const heldOut = recorded.some((split) => split !== undefined && split !== "train");
    return (heldOut ? recorded : ["holdout" as const, ...recorded])
      .filter((split) => !compared.has(key(name, split)))
      .map((split) => ({
        name,
        split,
        primary: true,
        base: base.get(key(name, split))?.value,
        target: target.get(key(name, split))?.value,
        delta: undefined,
      }));
  });
  const shared = comparison.metricDeltas.map((row) => ({
    ...row,
    split: row.split,
    primary: primary.has(row.name),
  }));
  const rank = (row: ComparisonMetricRow) =>
    row.primary ? ROW_SPLITS.indexOf(row.split) : ROW_SPLITS.length;
  return [...shared, ...missing].sort((a, b) => rank(a) - rank(b));
}

export interface ComparisonDiffBlock {
  readonly line: number;
  readonly kind: "file" | "hunk" | "added" | "removed" | "context";
  readonly text: string;
}

/** Splits a unified diff into runs of same-kind lines, so a long diff needs few elements. */
export function comparisonDiffBlocks(diff: string): ReadonlyArray<ComparisonDiffBlock> {
  const blocks: { line: number; kind: ComparisonDiffBlock["kind"]; lines: string[] }[] = [];
  let inHunk = false;
  for (const [index, text] of diff.replace(/\n$/, "").split("\n").entries()) {
    if (text.startsWith("diff --git ")) inHunk = false;
    const hunk = text.startsWith("@@ ");
    inHunk ||= hunk;
    // `---` and `+++` name files above the first hunk and are changed lines inside one.
    const kind = !inHunk
      ? "file"
      : hunk
        ? "hunk"
        : text.startsWith("+")
          ? "added"
          : text.startsWith("-")
            ? "removed"
            : "context";
    const last = blocks.at(-1);
    if (last?.kind === kind) last.lines.push(text);
    else blocks.push({ line: index + 1, kind, lines: [text] });
  }
  return blocks.map(({ line, kind, lines }) => ({ line, kind, text: lines.join("\n") }));
}
