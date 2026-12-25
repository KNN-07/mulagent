import { isResearchSurvey, type ResearchSnapshot } from "@t3tools/contracts/research";

function surveyEvidence(snapshot: ResearchSnapshot) {
  const survey = snapshot.stageArtifacts?.findLast((entry) => entry.kind === "survey")?.output;
  if (!isResearchSurvey(survey)) return;
  const claims = (rows: typeof survey.openProblems) =>
    rows.map(({ claim, paperIds }) => ({ claim, paperIds }));
  return {
    taxonomy: survey.taxonomy.map((group) => ({
      label: group.label,
      claims: claims(group.claims),
    })),
    baselines: survey.baselines.map(({ method, dataset, metric, result, citation }) => ({
      method,
      dataset,
      metric,
      result,
      citation: { paperId: citation.paperId, page: citation.page },
    })),
    openProblems: claims(survey.openProblems),
  };
}

export function researchEvidence(snapshot: ResearchSnapshot, exportedAt: string) {
  const { project } = snapshot;
  // Project snapshots also carry private messages, workspace paths and arbitrary stage output.
  // Opt in to evidence fields so future additions stay private by default.
  return {
    format: "mulagent-evidence",
    version: 1,
    exportedAt,
    project: {
      id: project.id,
      title: project.title,
      goal: project.goal,
      reproductionPaperId: project.reproductionPaperId,
      workflow: project.workflow,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    },
    nodes: snapshot.nodes.map(({ id, parentIds, branchId, kind, status, title }) => ({
      id,
      parentIds,
      branchId,
      kind,
      status,
      title,
    })),
    branches: snapshot.branches.map((branch) => {
      const { spec } = branch;
      return {
        id: branch.id,
        parentBranchId: branch.parentBranchId,
        title: branch.title,
        kind: branch.kind,
        status: branch.status,
        rung: branch.rung,
        spec: spec && {
          specHash: spec.specHash,
          frozenAt: spec.frozenAt,
          hypothesis: spec.hypothesis,
          priorWork: spec.priorWork,
          metric: spec.metric,
          higherIsBetter: spec.higherIsBetter,
          baseline: spec.baseline,
          baselineProtocol: spec.baselineProtocol,
          seeds: spec.seeds,
          splitId: spec.splitId,
          splitHash: spec.splitHash,
          evaluationCommit: spec.lockedEval?.commit,
          stopRule: spec.stopRule,
          trialLimit: spec.trialLimit,
          comparisonAxis: spec.comparisonAxis,
          comparisonBaselineMetric: spec.comparisonBaselineMetric,
        },
      };
    }),
    runs: snapshot.runs.map((run) => ({
      id: run.id,
      number: run.number,
      branchId: run.branchId,
      nodeId: run.nodeId,
      change: run.change,
      scope: run.scope,
      seed: run.seed,
      status: run.status,
      stopReason: run.stopReason,
      verdict: run.verdict,
      integrity: run.integrity,
      checks: run.checks,
      specHash: run.specHash,
      sourceRef: run.sourceRef,
      sourceCommit: run.sourceCommit,
      codeHash: run.codeHash,
      dataHash: run.dataHash,
      gainInterval: run.gainInterval,
      createdAt: run.createdAt,
      endedAt: run.endedAt,
      gpuHours: run.gpuHours,
      computeUsd: run.computeUsd,
      llmUsd: run.llmUsd,
    })),
    metrics: snapshot.metrics,
    findings: snapshot.findings.filter((finding) => finding.status === "approved"),
    leanClaims: snapshot.leanClaims.filter((claim) => claim.statementApproved),
    survey: surveyEvidence(snapshot),
    literature: (snapshot.literature ?? []).map((paper) => ({
      id: paper.id,
      title: paper.title,
      authors: paper.authors,
      year: paper.year,
      doi: paper.doi,
      arxivId: paper.arxivId,
      pmid: paper.pmid,
      excerpts: paper.excerpts,
    })),
  };
}

export function reportFrameSource(html: string, appearance?: "light" | "dark") {
  // The report follows the OS theme. Inside the app it has to follow the app's theme instead.
  const themed = appearance
    ? html.replace(
        "@media (prefers-color-scheme: light)",
        appearance === "light" ? "@media all" : "@media not all",
      )
    : html;
  // Without a base URL, fragment links in srcdoc navigate to the parent document.
  return themed.replace(
    "<head>",
    `<head><base href="about:srcdoc"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
  );
}

export function offlineReport(html: string) {
  // Keep the same script and origin isolation when the downloaded file is opened outside the app.
  const content = reportFrameSource(html)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MulAgent</title>
<style>body{margin:0}iframe{display:block;border:0;width:100%;height:100dvh}</style>
</head><body><iframe title="MulAgent" sandbox="" srcdoc="${content}"></iframe></body></html>`;
}

const downloads = {
  html: { type: "text/html", suffix: "report.html" },
  json: { type: "application/json", suffix: "evidence.json" },
  tex: { type: "application/x-tex", suffix: "manuscript.tex" },
};

export function downloadResearchFile(
  title: string,
  format: keyof typeof downloads,
  content: string,
) {
  const stem = title
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const { type, suffix } = downloads[format];
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${stem || "mulagent"}-${suffix}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
