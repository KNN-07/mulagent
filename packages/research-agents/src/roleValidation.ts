import {
  researchFindingInterval,
  type ExperimentSpec,
  type Finding,
  type Run,
  type RunMetric,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import type { Role, RoleInput, RoleOutput } from "./roles.ts";

export function validatePlannedExperiment(
  spec: ExperimentSpec,
  baselineProtocol: string,
  priorWork: ExperimentSpec["priorWork"],
) {
  const papers = new Set(priorWork?.map(({ paperId }) => paperId));
  const citations = [baselineProtocol, spec.hypothesis].flatMap((text) =>
    [...text.matchAll(/\[@([^\]]+)\]/g)].map((match) => match[1]!),
  );
  if (citations.some((id) => !papers.has(id)))
    throw new ResearchOperationError({ operation: "Cite only the papers supplied for this idea" });
  if (!spec.lockedEval || !spec.seeds.length || new Set(spec.seeds).size !== spec.seeds.length)
    throw new ResearchOperationError({
      operation:
        "Use a supplied idea ID, a pinned evaluator and distinct seeds for every experiment",
    });
}

type Validator<R extends Role> = (input: RoleInput<R>, output: RoleOutput<R>) => void;
type MetricRef = Pick<RunMetric, "runId" | "name">;

function metricKey({ runId, name }: MetricRef): string {
  return `${runId}:${name}`;
}

function finiteMetricKeys(metrics: readonly RunMetric[]): ReadonlySet<string> {
  const keys = new Set(metrics.map(metricKey));
  for (const metric of metrics) {
    if (!Number.isFinite(metric.value)) keys.delete(metricKey(metric));
  }
  return keys;
}

function verifyProse(
  prose: string,
  metrics: ReadonlySet<string>,
  bibliography: ReadonlySet<string> = new Set(),
) {
  const clean = prose
    .replace(
      /\{\{metric:([^:{}\r\n]+):([^{}\r\n]+)\}\}/g,
      (_placeholder, runId: string, name: string) => {
        const key = `${runId.trim()}:${name.trim()}`;
        if (!metrics.has(key)) throw new Error(`Unknown metric placeholder ${key}`);
        return "";
      },
    )
    .replace(/\[@([^\s[\]@]+)\]/g, (_citation, key: string) => {
      if (!bibliography.has(key)) throw new Error(`Unknown BibTeX citation ${key}`);
      return "";
    });
  if (/\p{N}|\{\{|\[@|https?:\/\/|\]\s*[([]|^\s*\[[^\]]+\]:/mu.test(clean)) {
    throw new Error("Prose requires ledger placeholders for numbers and BibTeX keys for citations");
  }
}

function verifyRunCoverage(
  runs: readonly Run[],
  summaries: readonly { readonly runId: Run["id"] }[],
) {
  const ids = new Set(summaries.map(({ runId }) => runId));
  if (
    ids.size !== summaries.length ||
    ids.size !== runs.length ||
    runs.some(({ id }) => !ids.has(id))
  ) {
    throw new Error("Expected exactly one summary for every supplied run");
  }
}

function verifyPaperIds(paperIds: readonly string[], allowed: ReadonlySet<string>) {
  if (paperIds.some((id) => !allowed.has(id)))
    throw new Error("Output cites a paper outside the supplied literature");
}

export function verifyDistinctQueries(queries: readonly string[]) {
  const normalized = new Set(
    queries.map((query) => query.trim().replace(/\s+/g, " ").toLowerCase()),
  );
  if (normalized.has("") || normalized.size !== queries.length) {
    throw new Error("Expected distinct, nonempty search queries");
  }
}

export const roleValidators: { [R in Role]?: Validator<R> } = {
  scout: (_input, output) => verifyDistinctQueries(output.queries),
  surveyor: (input, output) => {
    const pages = new Map(
      input.papers.map(({ paper, excerpts }) => [
        paper.id,
        new Set(excerpts.map(({ page }) => page)),
      ]),
    );
    const allowed = new Set(pages.keys());
    for (const claim of [
      ...output.taxonomy.flatMap(({ claims }) => claims),
      ...output.openProblems,
    ]) {
      verifyPaperIds(claim.paperIds, allowed);
    }
    for (const { citation } of output.baselines) {
      if (!pages.get(citation.paperId)?.has(citation.page)) {
        throw new Error("Baseline citation requires a supplied excerpt from the cited page");
      }
    }
  },
  ideator: (input, output) => {
    const allowed = new Set(input.papers.map(({ id }) => id));
    if (new Set(output.ideas.map(({ id }) => id)).size !== output.ideas.length)
      throw new Error("Idea IDs must be distinct");
    for (const idea of output.ideas) {
      if (allowed.size && !idea.closestPriorWork.length)
        throw new Error("Compare each hypothesis with a supplied paper");
      verifyPaperIds(
        idea.closestPriorWork.map(({ paperId }) => paperId),
        allowed,
      );
    }
  },
  noveltySearch: (_input, output) => verifyDistinctQueries(output.queries),
  novelty: (input, output) => {
    verifyDistinctQueries(input.searches.map(({ query }) => query));
    const allowed = new Set(input.searches.flatMap(({ papers }) => papers.map(({ id }) => id)));
    verifyPaperIds(
      output.closestPriorWork.map(({ paperId }) => paperId),
      allowed,
    );
  },
  planner: (input, output) => {
    const ideas = new Map(input.ideas.map((idea) => [idea.id, idea]));
    for (const draft of output.experiments) {
      const idea = ideas.get(draft.ideaId);
      if (!idea) {
        throw new ResearchOperationError({
          operation:
            "Use a supplied idea ID, a pinned evaluator and distinct seeds for every experiment",
        });
      }
      validatePlannedExperiment(draft.spec, draft.baselineProtocol, idea.closestPriorWork);
    }
  },
  analyst: (input, output) => {
    verifyRunCoverage(input.runs, output.runs);
    for (const finding of output.findings)
      validateFindingEvidence(finding, input.runs, input.metrics);
    for (const { runId, summary } of output.runs) {
      verifyProse(
        summary,
        finiteMetricKeys(input.metrics.filter((metric) => metric.runId === runId)),
      );
    }
  },
  writer: (input, output) => {
    verifyRunCoverage(input.runs, output.runs);
    const bibliography = new Set<string>();
    for (const { bibtex } of input.bibliography) {
      const entry = /^\s*@([\w]+)\s*[({]\s*([^\s,{}()]+)\s*,/.exec(bibtex);
      const key = entry?.[2];
      if (key && !/^(?:string|comment|preamble)$/i.test(entry?.[1] ?? "")) {
        if (bibliography.has(key)) throw new Error(`Duplicate bibliography key ${key}`);
        bibliography.add(key);
      }
    }
    const runIds = new Set(input.runs.map(({ id }) => id));
    const metrics = finiteMetricKeys(input.metrics.filter(({ runId }) => runIds.has(runId)));
    verifyProse(output.markdown, metrics, bibliography);
    for (const { summary } of output.runs) verifyProse(summary, metrics, bibliography);
  },
  prover: (input, output) => {
    if (!input.claim.statementApproved || input.approvedStatement === undefined) {
      if (output.leanProof !== undefined)
        throw new Error("The exact Lean statement requires approval before drafting a proof");
    } else if (output.leanStatement !== input.approvedStatement) {
      throw new Error("The prover changed the approved Lean statement");
    }
  },
};

function verifyEvidenceProse(field: string, text: string, metrics: ReadonlySet<string>) {
  try {
    verifyProse(text, metrics);
  } catch {
    throw new ResearchOperationError({
      operation: `Invalid ${field}. Use {{metric:<runId>:<name>}} from a cited run for every number. Omit literal digits, URLs and citations`,
    });
  }
}

export function validateCritiqueEvidence(
  critic: Finding["critic"],
  citedMetrics: readonly RunMetric[],
) {
  const metrics = finiteMetricKeys(citedMetrics);
  for (const [index, entry] of critic.entries()) {
    verifyEvidenceProse(`attack ${index + 1}`, entry.attack, metrics);
    verifyEvidenceProse(`response ${index + 1}`, entry.response, metrics);
  }
}

export function validateFindingEvidence(
  finding: RoleOutput<"analyst">["findings"][number],
  evidenceRuns: readonly Run[],
  evidenceMetrics: readonly RunMetric[],
) {
  const allMetrics = new Map(evidenceMetrics.map((metric) => [metricKey(metric), metric.value]));
  const runs = new Map(evidenceRuns.map((run) => [run.id, run]));

  const ids = new Set(finding.evidenceRunIds);
  if (ids.size === 0 || [...ids].some((id) => !runs.has(id)))
    throw new Error("Finding evidence must refer to supplied runs");
  const metrics = finiteMetricKeys(evidenceMetrics.filter(({ runId }) => ids.has(runId)));
  verifyEvidenceProse("claim", finding.claim, metrics);
  verifyEvidenceProse("scope", finding.scope, metrics);
  for (const [index, caveat] of finding.caveats.entries())
    verifyEvidenceProse(`caveat ${index + 1}`, caveat, metrics);
  const interval = finding.confidenceInterval;
  const anchor = interval && runs.get(interval.lower.runId);
  const computed = researchFindingInterval(interval, ids, anchor);
  if (interval) {
    const { lower, upper } = interval;
    const low = allMetrics.get(metricKey(lower));
    const high = allMetrics.get(metricKey(upper));
    if (
      !computed ||
      low !== computed.lower ||
      high !== computed.upper ||
      !metrics.has(metricKey(lower)) ||
      !metrics.has(metricKey(upper)) ||
      low === undefined ||
      high === undefined ||
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      low > high
    ) {
      throw new ResearchOperationError({
        operation: "Cite the computed gain interval and every run used to calculate it",
      });
    }
  }
  if (finding.preliminary) return;

  // A finding can cite other comparisons, but only the interval's cohort supports its seed count.
  const seeds = new Set<number>();
  const cohort = new Set<Run["id"]>();
  if (anchor?.codeHash && anchor.dataHash) {
    for (const id of computed?.runIds ?? []) {
      const run = runs.get(id)!;
      if (
        run.status !== "finished" ||
        run.integrity !== "trusted" ||
        run.seed === undefined ||
        run.researchProjectId !== anchor.researchProjectId ||
        run.branchId !== anchor.branchId ||
        run.nodeId !== anchor.nodeId ||
        run.change !== anchor.change ||
        run.scope !== anchor.scope ||
        run.codeHash !== anchor.codeHash ||
        run.dataHash !== anchor.dataHash
      )
        continue;
      seeds.add(run.seed);
      cohort.add(id);
    }
  }
  if (
    !interval ||
    !computed ||
    !computed.seeds.every((seed) => seeds.has(seed)) ||
    seeds.size < 3 ||
    !cohort.has(interval.lower.runId) ||
    !cohort.has(interval.upper.runId)
  ) {
    throw new ResearchOperationError({
      operation:
        "A finding needs three distinct trusted seeds and a confidence interval from the same comparison to leave preliminary status",
    });
  }
}
