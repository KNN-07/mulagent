export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function escapeAttr(value: string): string {
  return escapeHtml(value);
}

export function formatMetricNumber(value: number, precision = 3): string {
  if (!Number.isFinite(value)) {
    return "NaN";
  }
  const abs = Math.abs(value);
  if (abs === 0) {
    return "0";
  }
  if (abs >= 1000 || abs < 0.0001) {
    return value.toExponential(Math.max(1, precision - 1));
  }
  if (Number.isInteger(value)) {
    return String(value);
  }
  return value.toFixed(precision);
}

export function formatSignedNumber(value: number, precision = 3): string {
  if (!Number.isFinite(value)) {
    return "NaN";
  }
  const formatted = formatMetricNumber(value, precision);
  return value > 0 ? `+${formatted}` : formatted;
}

const RATE_METRIC =
  /(?:^|[./_:-])(?:acc|accuracy|success|error_rate|win_rate|hit_rate|pass_rate)(?:$|[./_:-])/;

// Rates read as percentages, matching the app.
function isRate(value: number, metricName: string): boolean {
  return value >= 0 && value <= 1 && RATE_METRIC.test(metricName.toLowerCase());
}

/** `reference` decides the unit, so an interval bound past 1 keeps the percent sign of its mean. */
export function formatMetric(
  value: number,
  metricName: string,
  precision = 3,
  reference = value,
): string {
  return isRate(reference, metricName)
    ? `${(value * 100).toFixed(Math.max(1, precision - 2))}%`
    : formatMetricNumber(value, precision);
}

export function formatMetricDelta(
  delta: number,
  baseline: number,
  metricName: string,
  precision = 3,
): string {
  if (!isRate(baseline, metricName)) return formatSignedNumber(delta, precision);
  const points = (delta * 100).toFixed(Math.max(1, precision - 2));
  return `${delta > 0 ? "+" : ""}${points} pp`;
}

export function runAnchorId(runId: string): string {
  return `run-${runId}`;
}

export function renderLinkedNumber(runId: string, text: string, metricName?: string): string {
  const metricAttr =
    metricName !== undefined ? ` data-metric-name="${escapeAttr(metricName)}"` : "";
  return `<a class="metric-ref" href="#${escapeAttr(runAnchorId(runId))}" data-run-id="${escapeAttr(runId)}"${metricAttr}>${escapeHtml(text)}</a>`;
}
