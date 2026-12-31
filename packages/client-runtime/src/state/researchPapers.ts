import {
  literatureProviders,
  parseResearchArxivId,
  type ResearchPaper,
} from "@t3tools/contracts/research";
import { isWebUrl } from "@t3tools/shared/url";

export type LiteratureSource = (typeof literatureProviders)[number];

export const LITERATURE_SOURCE_LABELS: Record<LiteratureSource, string> = {
  arxiv: "arXiv",
  alphaxiv: "alphaXiv",
  semanticScholar: "Semantic Scholar",
  openAlex: "OpenAlex",
  pubmed: "PubMed",
  biorxiv: "bioRxiv",
};

/**
 * The arXiv ID in text typed where anything can be searched for. A bare pre-2007 ID such as
 * `hep-th/9901001` also reads as a branch or a path, so it needs a link or an `arxiv:` prefix.
 */
export function detectResearchPaperQuery(query: string): string | undefined {
  const id = parseResearchArxivId(query);
  const bare = query.trim().toLowerCase() === id;
  return bare && id.includes("/") ? undefined : id;
}

/** The index a search result came from, read from its record ID. A merged result keeps its first. */
export function researchPaperSource(
  paper: Pick<typeof ResearchPaper.Type, "id" | "url">,
): LiteratureSource | undefined {
  if (paper.id.startsWith("arxiv:"))
    return paper.url && /^https?:\/\/(?:www\.)?alphaxiv\.org\//i.test(paper.url)
      ? "alphaxiv"
      : "arxiv";
  if (paper.id.startsWith("s2:")) return "semanticScholar";
  if (paper.id.startsWith("pubmed:")) return "pubmed";
  if (paper.id.startsWith("biorxiv:")) return "biorxiv";
  return /^https?:\/\/openalex\.org\//i.test(paper.id) ? "openAlex" : undefined;
}

/** Paper records come from outside services and agents, so only a web address becomes a link. */
export function researchPaperUrl(
  paper: Pick<typeof ResearchPaper.Type, "url" | "arxivId" | "doi">,
): string | undefined {
  if (paper.url && isWebUrl(paper.url)) return paper.url;
  const arxivId = parseResearchArxivId(paper.arxivId ?? "");
  if (arxivId) return `https://arxiv.org/abs/${arxivId}`;
  return paper.doi
    ? `https://doi.org/${encodeURIComponent(paper.doi).replaceAll("%2F", "/")}`
    : undefined;
}

export function researchPaperCitation(paper: typeof ResearchPaper.Type): string {
  return [paper.authors.join(", "), paper.title, paper.year, researchPaperUrl(paper)]
    .filter(Boolean)
    .join(". ");
}
