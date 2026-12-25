import {
  researchFindingInterval,
  type ResearchSnapshot,
  type Run,
} from "@t3tools/contracts/research";
import { groupMetricsByRun, parsePlaceholders, selectMetricForRun } from "./placeholders.ts";

const tex = String.raw;
const symbols: Record<string, string> = {
  "\\": tex`\textbackslash{}`,
  "~": tex`\textasciitilde{}`,
  "^": tex`\textasciicircum{}`,
  "<": tex`\textless{}`,
  ">": tex`\textgreater{}`,
};

function text(value: string) {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\\{}$&%#_^~<>]/g, (char) => symbols[char] ?? "\\" + char);
}

export function researchManuscript(snapshot: ResearchSnapshot) {
  const findings = snapshot.findings.filter((finding) => finding.status === "approved");
  const evidence = new Set(findings.flatMap((finding) => finding.evidenceRunIds));
  const runs = snapshot.runs.filter((run) => evidence.has(run.id));
  const byId = new Map<string, Run>(runs.map((run) => [run.id, run]));
  const anchors = new Map(runs.map((run, index) => [run.id, "run" + (index + 1)]));
  const metrics = groupMetricsByRun(snapshot.metrics);
  const specs = new Map(snapshot.branches.map((branch) => [branch.id, branch.spec]));
  const link = (run: Run, label: string) => tex`\hyperlink{${anchors.get(run.id)}}{${text(label)}}`;
  const lines = [
    tex`% Compile twice with LuaLaTeX. Use a font with coverage for the languages in this project.
\documentclass[11pt]{article}
\usepackage{longtable}
\usepackage[hidelinks]{hyperref}
\setlength{\emergencystretch}{3em}
\title{${text(snapshot.project.title)}}
\author{}
\date{}
\begin{document}
\maketitle
\section{Research question}
${text(snapshot.project.goal)}

% Describe the experimental design and evaluation protocol here.
\section{Approved findings}`,
  ];
  if (!findings.length) lines.push("No approved findings yet.");
  for (const finding of findings) {
    const ids = new Set(finding.evidenceRunIds);
    const prose = (input: string) => {
      let output = "";
      let offset = 0;
      for (const token of parsePlaceholders(input)) {
        output += text(input.slice(offset, token.start));
        const run = byId.get(token.runId);
        const metric =
          run &&
          ids.has(run.id) &&
          selectMetricForRun(metrics.get(run.id) ?? [], run.id, token.name);
        output +=
          run && metric && Number.isFinite(metric.value)
            ? link(run, String(metric.value))
            : tex`\textbf{[unverified metric]}`;
        offset = token.end;
      }
      return output + text(input.slice(offset));
    };
    const anchor = finding.ciMetricRefs && byId.get(finding.ciMetricRefs.lower.runId);
    const interval = researchFindingInterval(finding.ciMetricRefs, ids, anchor);
    const links = finding.evidenceRunIds.map((id) => {
      const run = byId.get(id);
      return run ? link(run, "Run " + run.number) : tex`\textbf{Missing run}`;
    });
    lines.push(
      tex`\subsection*{${text(finding.label)}}`,
      (finding.preliminary || !interval ? tex`\textbf{Preliminary.} ` : "") + prose(finding.claim),
      tex`\par\textbf{Scope.} ${prose(finding.scope)}`,
      tex`\par\textbf{Evidence.} ${links.join(", ")}`,
    );
    if (interval && anchor) {
      lines.push(
        tex`\par Mean paired gain ${link(anchor, String(interval.effect))}, 95\% CI [${interval.lower}, ${interval.upper}].`,
      );
    }
    for (const caveat of finding.caveats)
      lines.push(tex`\par\textbf{Limitation.} ${prose(caveat)}`);
  }
  if (runs.length) {
    lines.push(tex`\section{Run evidence}
\begingroup\small\renewcommand{\arraystretch}{1.2}
\begin{longtable}{@{}p{.30\linewidth}p{.21\linewidth}p{.22\linewidth}p{.15\linewidth}@{}}
\textbf{Run and ID} & \textbf{Seed / check} & \textbf{Holdout metric} & \textbf{Value} \\
\hline
\endhead`);
    for (const run of runs) {
      const spec = specs.get(run.branchId);
      const metric =
        spec && (!run.specHash || spec.specHash === run.specHash)
          ? selectMetricForRun(metrics.get(run.id) ?? [], run.id, spec.metric, { split: "holdout" })
          : undefined;
      const id = run.id
        .match(/.{1,10}/gu)
        ?.map(text)
        .join(tex`\allowbreak{}`);
      lines.push(tex`\leavevmode\hypertarget{${anchors.get(run.id)}}{Run ${run.number}}\newline{\scriptsize\ttfamily ${id}} &
${run.seed ?? "---"} / ${text(run.integrity)} & ${metric ? text(metric.name) : "---"} & ${metric && Number.isFinite(metric.value) ? metric.value : "---"} \\`);
    }
    lines.push(tex`\end{longtable}
\endgroup`);
  }
  const papers = snapshot.literature ?? [];
  if (papers.length) {
    lines.push(tex`\begin{thebibliography}{${papers.length}}`);
    papers.forEach((paper, index) => {
      const citation = [
        paper.authors.join(", "),
        paper.title,
        paper.year,
        paper.doi || paper.arxivId || paper.pmid || paper.id,
      ]
        .filter(Boolean)
        .join(". ");
      lines.push(tex`\bibitem{paper${index + 1}} ${text(citation)}`);
    });
    lines.push(tex`\end{thebibliography}`);
  }
  lines.push(tex`\end{document}`, "");
  return lines.join("\n");
}
