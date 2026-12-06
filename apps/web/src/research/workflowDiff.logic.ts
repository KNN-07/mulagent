export interface WorkflowDiffLine {
  readonly id: string;
  readonly kind: "context" | "added" | "removed";
  readonly text: string;
}

// The LCS table is O(n*m); past this many cells the changed middle is shown as a block replace.
const MAX_LCS_CELLS = 250_000;

function splitLines(source: string): ReadonlyArray<string> {
  const normalized = source.replace(/\r\n/g, "\n").trimEnd();
  return normalized ? normalized.split("\n") : [];
}

export function computeWorkflowLineDiff(
  before: string,
  after: string,
): {
  readonly lines: ReadonlyArray<WorkflowDiffLine>;
  readonly added: number;
  readonly removed: number;
} {
  const a = splitLines(before);
  const b = splitLines(after);
  const lines: WorkflowDiffLine[] = [];
  const context = (i: number, j: number) =>
    lines.push({ id: `c:${i + 1}:${j + 1}`, kind: "context", text: a[i]! });
  const remove = (i: number) => lines.push({ id: `r:${i + 1}`, kind: "removed", text: a[i]! });
  const add = (j: number) => lines.push({ id: `a:${j + 1}`, kind: "added", text: b[j]! });

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  for (let k = 0; k < start; k += 1) context(k, k);

  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_LCS_CELLS) {
    for (let i = start; i < endA; i += 1) remove(i);
    for (let j = start; j < endB; j += 1) add(j);
  } else {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i]![j] =
          a[start + i] === b[start + j]
            ? dp[i + 1]![j + 1]! + 1
            : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        context(start + i, start + j);
        i += 1;
        j += 1;
      } else if (j >= m || (i < n && dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        remove(start + i);
        i += 1;
      } else {
        add(start + j);
        j += 1;
      }
    }
  }

  for (let k = 0; k < a.length - endA; k += 1) context(endA + k, endB + k);

  const added = lines.filter((line) => line.kind === "added").length;
  const removed = lines.filter((line) => line.kind === "removed").length;
  return { lines, added, removed };
}
