import type { RunMetric } from "@t3tools/contracts/research";
import { escapeAttr, escapeHtml, formatMetric, renderLinkedNumber } from "./html.ts";

const PLACEHOLDER_REGEX = /\{\{metric(?=[:}\s]|$)[^{}\r\n]*(?:\}\}?)?/g;
const COMPLETE_PLACEHOLDER = /^\{\{metric:([^:}]+):([^}]+)\}\}$/;

const SPLIT_PRIORITY: Readonly<Record<string, number>> = {
  holdout: 4,
  test: 3,
  val: 2,
  train: 1,
};

export interface MetricPlaceholderToken {
  readonly raw: string;
  readonly runId: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export interface ResolvedPlaceholder {
  readonly raw: string;
  readonly runId: string;
  readonly name: string;
  readonly metric: RunMetric;
}

export interface MissingPlaceholder {
  readonly raw: string;
  readonly runId: string;
  readonly name: string;
  readonly reason: "invalid-placeholder" | "missing-run" | "missing-metric" | "non-finite";
}

export interface PlaceholderResolutionResult {
  readonly html: string;
  readonly resolved: ReadonlyArray<ResolvedPlaceholder>;
  readonly missing: ReadonlyArray<MissingPlaceholder>;
  readonly tracedNumbers: number;
  readonly untracedNumbers: ReadonlyArray<{ readonly text: string; readonly offset: number }>;
}

export function groupMetricsByRun(metrics: readonly RunMetric[]) {
  const groups = new Map<RunMetric["runId"], RunMetric[]>();
  for (const metric of metrics) {
    const rows = groups.get(metric.runId);
    if (rows) rows.push(metric);
    else groups.set(metric.runId, [metric]);
  }
  return groups;
}

export interface SelectMetricOptions {
  readonly split?: RunMetric["split"] | undefined;
}

export function selectMetricForRun(
  metrics: ReadonlyArray<RunMetric>,
  runId: string,
  metricName: string,
  opts?: SelectMetricOptions,
): RunMetric | undefined {
  let candidateName = metricName;
  let requestedSplit = opts?.split;

  const colonIdx = metricName.lastIndexOf(":");
  if (colonIdx > 0) {
    const maybeSplit = metricName.slice(colonIdx + 1);
    if (
      maybeSplit === "train" ||
      maybeSplit === "val" ||
      maybeSplit === "holdout" ||
      maybeSplit === "test"
    ) {
      const exactMatch = metrics.some((m) => m.runId === runId && m.name === metricName);
      if (!exactMatch) {
        candidateName = metricName.slice(0, colonIdx);
        requestedSplit = maybeSplit;
      }
    }
  }

  let best: RunMetric | undefined;
  let bestSplitRank = -1;

  for (const row of metrics) {
    if (row.runId !== runId || row.name !== candidateName) {
      continue;
    }
    if (requestedSplit !== undefined && row.split !== requestedSplit) {
      continue;
    }
    const splitRank = row.split !== undefined ? (SPLIT_PRIORITY[row.split] ?? 0) : 0;
    if (
      splitRank > bestSplitRank ||
      (splitRank === bestSplitRank && (row.step ?? -1) >= (best?.step ?? -1))
    ) {
      bestSplitRank = splitRank;
      best = row;
    }
  }

  return best;
}

export function parsePlaceholders(template: string): ReadonlyArray<MetricPlaceholderToken> {
  const tokens: MetricPlaceholderToken[] = [];
  const regex = new RegExp(PLACEHOLDER_REGEX.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const raw = match[0];
    const fields = COMPLETE_PLACEHOLDER.exec(raw);
    const runId = fields?.[1]?.trim() ?? "";
    const name = fields?.[2]?.trim() ?? "";
    tokens.push({
      raw,
      runId,
      name,
      start: match.index,
      end: match.index + raw.length,
    });
  }
  return tokens;
}

export interface ResolvePlaceholdersOptions {
  readonly knownRunIds?: ReadonlySet<string> | undefined;
  readonly precision?: number | undefined;
  readonly auditNumbers?: boolean | undefined;
}

const NUMBER_REFERENCE =
  /\[@[^\s[\]@]+\]|(?<number>[+\u2212-]?(?:(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+\u2212-]?[0-9]+)?%?|\p{N}+)(?:[ \t]+\[run:(?<runId>[^\s\]]+)\])?/gu;

export function resolvePlaceholders(
  template: string,
  metrics: ReadonlyArray<RunMetric>,
  opts?: ResolvePlaceholdersOptions,
): PlaceholderResolutionResult {
  const precision = opts?.precision ?? 3;
  const tokens = parsePlaceholders(template);
  const resolved: ResolvedPlaceholder[] = [];
  const missing: MissingPlaceholder[] = [];

  const parts: string[] = [];
  const untracedNumbers: { text: string; offset: number }[] = [];
  let tracedNumbers = 0;
  const knownRun = (id: string) => opts?.knownRunIds === undefined || opts.knownRunIds.has(id);
  const appendText = (start: number, end: number) => {
    const text = template.slice(start, end);
    if (!opts?.auditNumbers) {
      parts.push(escapeHtml(text));
      return;
    }
    let cursor = 0;
    for (const match of text.matchAll(NUMBER_REFERENCE)) {
      const { number, runId } = match.groups ?? {};
      if (number === undefined) continue;
      parts.push(escapeHtml(text.slice(cursor, match.index)));
      cursor = match.index + match[0].length;
      const magnitude = Number(
        number.replaceAll(",", "").replaceAll("\u2212", "-").replace(/%$/, ""),
      );
      const value = number.endsWith("%") ? magnitude / 100 : magnitude;
      const metric =
        runId && knownRun(runId) && Number.isFinite(value)
          ? metrics.find((row) => row.runId === runId && row.value === value)
          : undefined;
      if (metric) {
        tracedNumbers++;
        parts.push(renderLinkedNumber(metric.runId, number, metric.name));
      } else {
        untracedNumbers.push({ text: match[0], offset: start + match.index });
        parts.push(
          '<span class="metric-error" role="alert">' + escapeHtml(match[0]) + " [untraced]</span>",
        );
      }
    }
    parts.push(escapeHtml(text.slice(cursor)));
  };

  let cursor = 0;

  for (const token of tokens) {
    appendText(cursor, token.start);
    cursor = token.end;

    if (!token.runId || !token.name) {
      untracedNumbers.push({ text: token.raw, offset: token.start });
      missing.push({ ...token, reason: "invalid-placeholder" });
      parts.push(
        '<span class="metric-error" role="alert">[UNVERIFIED METRIC: invalid reference]</span>',
      );
      continue;
    }

    const runExists = knownRun(token.runId);
    const metric = runExists ? selectMetricForRun(metrics, token.runId, token.name) : undefined;
    if (!metric || !Number.isFinite(metric.value)) {
      untracedNumbers.push({ text: token.raw, offset: token.start });
    }

    if (!runExists) {
      missing.push({
        raw: token.raw,
        runId: token.runId,
        name: token.name,
        reason: "missing-run",
      });
      parts.push(renderMissingPlaceholderError(token.runId, token.name, "unknown run"));
    } else if (!metric) {
      missing.push({
        raw: token.raw,
        runId: token.runId,
        name: token.name,
        reason: "missing-metric",
      });
      parts.push(renderMissingPlaceholderError(token.runId, token.name, "missing metric"));
    } else if (!Number.isFinite(metric.value)) {
      missing.push({
        raw: token.raw,
        runId: token.runId,
        name: token.name,
        reason: "non-finite",
      });
      parts.push(renderMissingPlaceholderError(token.runId, token.name, "non-finite metric"));
    } else {
      tracedNumbers++;
      resolved.push({
        raw: token.raw,
        runId: token.runId,
        name: token.name,
        metric,
      });
      parts.push(
        renderLinkedNumber(
          token.runId,
          formatMetric(metric.value, metric.name, precision),
          metric.name,
        ),
      );
    }
  }

  appendText(cursor, template.length);

  return {
    html: parts.join(""),
    resolved,
    missing,
    tracedNumbers,
    untracedNumbers,
  };
}

function renderMissingPlaceholderError(runId: string, name: string, reason: string): string {
  return `<span class="metric-error" role="alert" data-run-id="${escapeAttr(runId)}" data-metric-name="${escapeAttr(name)}">[MISSING METRIC (${escapeHtml(reason)}): ${escapeHtml(runId)}:${escapeHtml(name)}]</span>`;
}
