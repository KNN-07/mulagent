import { ResearchPaper } from "@t3tools/contracts/research";

export const Paper = ResearchPaper;
export type Paper = typeof Paper.Type;

export function normalizeDoi(value: string | undefined): string | undefined {
  return (
    value
      ?.trim()
      .toLowerCase()
      .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, "") || undefined
  );
}

export function normalizeArxivId(value: string | undefined): string | undefined {
  return (
    value
      ?.trim()
      .toLowerCase()
      .replace(
        /^(?:https?:\/\/(?:www\.|export\.)?(?:arxiv|alphaxiv)\.org\/(?:abs|pdf)\/|arxiv:\s*)/,
        "",
      )
      .replace(/\.pdf$/, "")
      .replace(/v\d+$/, "") || undefined
  );
}

function paperIdentities(paper: Paper): string[] {
  const doi = normalizeDoi(paper.doi);
  const arxivId = normalizeArxivId(
    paper.arxivId ?? (doi?.startsWith("10.48550/arxiv.") ? doi.slice(15) : undefined),
  );
  return [
    `id:${paper.id}`,
    ...(paper.pmid ? [`pubmed:${paper.pmid}`] : []),
    ...(doi ? [`doi:${doi}`] : []),
    ...(arxivId ? [`arxiv:${arxivId}`] : []),
  ];
}

function mergePaper(first: Paper, next: Paper): Paper {
  return {
    id: first.id,
    title: first.title || next.title,
    authors: first.authors.length ? first.authors : next.authors,
    abstract: first.abstract ?? next.abstract,
    year: first.year ?? next.year,
    published: first.published ?? next.published,
    url: first.url ?? next.url,
    doi: first.doi ?? next.doi,
    pmid: first.pmid ?? next.pmid,
    arxivId: first.arxivId ?? next.arxivId,
    bibtex: first.bibtex ?? next.bibtex,
    excerpts:
      first.excerpts && next.excerpts
        ? [
            ...new Map(
              [...first.excerpts, ...next.excerpts].map((excerpt) => [
                `${excerpt.page}:${excerpt.text}`,
                excerpt,
              ]),
            ).values(),
          ]
        : (first.excerpts ?? next.excerpts),
  };
}

export function mergePapers(papers: readonly Paper[], aliases?: Map<string, Paper>): Paper[] {
  const groups = new Map<Paper, Paper>();
  const identities = new Map<string, Paper>();
  const root = (paper: Paper): Paper => {
    let parent = groups.get(paper);
    while (parent !== undefined) {
      paper = parent;
      parent = groups.get(paper);
    }
    return paper;
  };

  for (const paper of papers) {
    const keys = paperIdentities(paper);
    for (const key of keys) {
      const previous = identities.get(key);
      if (previous === undefined) {
        identities.set(key, paper);
        continue;
      }
      const current = root(paper);
      const prior = root(previous);
      if (current !== prior) groups.set(current, prior);
    }
  }

  const merged = new Map<Paper, Paper>();
  for (const paper of papers) {
    const group = root(paper);
    const first = merged.get(group);
    merged.set(group, first ? mergePaper(first, paper) : paper);
  }
  if (aliases) {
    for (const paper of papers) aliases.set(paper.id, merged.get(root(paper))!);
  }
  return [...merged.values()];
}
