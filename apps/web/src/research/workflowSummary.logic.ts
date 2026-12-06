export interface WorkflowNodeSummary {
  readonly key: string;
  readonly agent?: string;
  readonly needs: ReadonlyArray<string>;
  readonly gate?: string;
  readonly mode?: string;
}

export interface WorkflowSummary {
  readonly name?: string;
  readonly nodes: ReadonlyArray<WorkflowNodeSummary>;
}

export interface WorkflowDiffLine {
  readonly id: string;
  readonly kind: "context" | "added" | "removed";
  readonly text: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseInlineList(raw: string): ReadonlyArray<string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    const single = unquoteYamlScalar(trimmed);
    return single ? [single] : [];
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(",")
    .map((part) => unquoteYamlScalar(part))
    .filter((part) => part.length > 0);
}

function parseInlineObjectFields(raw: string): {
  agent?: string;
  needs?: ReadonlyArray<string>;
  gate?: string;
  mode?: string;
} {
  const inner = raw.trim().replace(/^\{/, "").replace(/\}$/, "");
  const result: {
    agent?: string;
    needs?: ReadonlyArray<string>;
    gate?: string;
    mode?: string;
  } = {};

  // Split top-level comma-separated pairs while ignoring commas inside [...].
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of inner) {
    if (ch === "[") depth += 1;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);

  for (const part of parts) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const field = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (field === "agent") result.agent = unquoteYamlScalar(value);
    else if (field === "needs") result.needs = parseInlineList(value);
    else if (field === "gate") result.gate = unquoteYamlScalar(value);
    else if (field === "mode") result.mode = unquoteYamlScalar(value);
  }
  return result;
}

function stripLineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1]!)) return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Lightweight client-side summary extractor for research workflow YAML.
 * Supports both mapping-style `nodes:\n  key: { ... }` (runtime schema) and
 * list-style `nodes:\n  - key: ...` (legacy seed fixtures) without pulling a YAML parser into the web bundle.
 */
export function summarizeWorkflowYaml(source: string): WorkflowSummary | null {
  const lines = source.split(/\r?\n/);
  let name: string | undefined;
  let inNodes = false;
  let nodesIndent = 0;
  let nodeEntryIndent: number | null = null;
  let inNeedsList = false;

  const nodes: Array<{
    key: string;
    agent?: string;
    needs: string[];
    gate?: string;
    mode?: string;
  }> = [];

  for (const rawLine of lines) {
    const cleaned = stripLineComment(rawLine);
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    const trimmed = cleaned.trim();

    if (indent === 0) {
      inNeedsList = false;
      const topMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
      if (topMatch) {
        const [, topKey, topVal = ""] = topMatch;
        if (topKey === "name" && topVal.trim()) {
          name = unquoteYamlScalar(topVal);
          inNodes = false;
        } else if (topKey === "nodes") {
          inNodes = true;
          nodesIndent = indent;
          nodeEntryIndent = null;
        } else {
          inNodes = false;
        }
      }
      continue;
    }

    if (!inNodes || indent <= nodesIndent) continue;

    if (nodeEntryIndent === null) {
      nodeEntryIndent = indent;
    }

    // List-style node entry: `- key: survey`
    if (indent === nodeEntryIndent && trimmed.startsWith("-")) {
      inNeedsList = false;
      const listKeyMatch = /^-\s+key\s*:\s*(.+)$/.exec(trimmed);
      if (listKeyMatch) {
        nodes.push({ key: unquoteYamlScalar(listKeyMatch[1]!), needs: [] });
      }
      continue;
    }

    // Mapping-style node entry: `search: { agent: scout }` or `search:`
    if (indent === nodeEntryIndent) {
      inNeedsList = false;
      const entryMatch = /^([^:\s][^:]*?)\s*:\s*(.*)$/.exec(trimmed);
      if (!entryMatch) continue;
      const key = unquoteYamlScalar(entryMatch[1]!);
      const rest = entryMatch[2]!.trim();
      const entry: {
        key: string;
        agent?: string;
        needs: string[];
        gate?: string;
        mode?: string;
      } = { key, needs: [] };
      if (rest.startsWith("{") && rest.endsWith("}")) {
        const fields = parseInlineObjectFields(rest);
        if (fields.agent) entry.agent = fields.agent;
        if (fields.needs) entry.needs.push(...fields.needs);
        if (fields.gate) entry.gate = fields.gate;
        if (fields.mode) entry.mode = fields.mode;
      }
      nodes.push(entry);
      continue;
    }

    const current = nodes[nodes.length - 1];
    if (!current) continue;

    if (inNeedsList && trimmed.startsWith("-")) {
      const dep = unquoteYamlScalar(trimmed.slice(1));
      if (dep) current.needs.push(dep);
      continue;
    }

    const propMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!propMatch) continue;
    inNeedsList = false;
    const [, field, value = ""] = propMatch;
    if (field === "agent" && value.trim()) {
      current.agent = unquoteYamlScalar(value);
    } else if (field === "gate" && value.trim()) {
      current.gate = unquoteYamlScalar(value);
    } else if (field === "mode" && value.trim()) {
      current.mode = unquoteYamlScalar(value);
    } else if (field === "needs") {
      if (value.trim()) {
        current.needs.push(...parseInlineList(value));
      } else {
        inNeedsList = true;
      }
    }
  }

  if (nodes.length === 0) return null;
  return { ...(name ? { name } : {}), nodes };
}

/**
 * Lightweight line-level LCS diff for short workflow YAML documents.
 */
export function computeWorkflowLineDiff(
  before: string,
  after: string,
): {
  readonly lines: ReadonlyArray<WorkflowDiffLine>;
  readonly added: number;
  readonly removed: number;
} {
  const a = before.trimEnd() ? before.replace(/\r\n/g, "\n").trimEnd().split("\n") : [];
  const b = after.trimEnd() ? after.replace(/\r\n/g, "\n").trimEnd().split("\n") : [];

  const n = a.length;
  const m = b.length;

  // Guard against pathological inputs; fall back to block replace if huge.
  if (n * m > 40_000) {
    return {
      lines: [
        ...a.map((text, lineNum) => ({ id: `r:${lineNum + 1}`, kind: "removed" as const, text })),
        ...b.map((text, lineNum) => ({ id: `a:${lineNum + 1}`, kind: "added" as const, text })),
      ],
      added: b.length,
      removed: a.length,
    };
  }

  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }

  const lines: WorkflowDiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ id: `c:${i + 1}:${j + 1}`, kind: "context", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ id: `r:${i + 1}`, kind: "removed", text: a[i]! });
      removed += 1;
      i += 1;
    } else {
      lines.push({ id: `a:${j + 1}`, kind: "added", text: b[j]! });
      added += 1;
      j += 1;
    }
  }
  while (i < n) {
    lines.push({ id: `r:${i + 1}`, kind: "removed", text: a[i]! });
    removed += 1;
    i += 1;
  }
  while (j < m) {
    lines.push({ id: `a:${j + 1}`, kind: "added", text: b[j]! });
    added += 1;
    j += 1;
  }

  return { lines, added, removed };
}
