// oxlint-disable-next-line effecttsgo/node-builtin-import -- Load the recorded arXiv response from disk.
import * as NodeFSP from "node:fs/promises";
import { parseResearchArxivId } from "@t3tools/contracts/research";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createArxiv,
  createOpenAlex,
  createLiteratureSearch,
  createSemanticScholar,
  expandQueries,
  mergePapers,
  searchUntilSaturated,
} from "./literature.ts";
import type { Paper } from "./papers.ts";
import openAlex from "./fixtures/openalex-attention.json" with { type: "json" };
import semanticPaper from "./fixtures/semanticscholar-paper.json" with { type: "json" };
import rateLimit from "./fixtures/semanticscholar-rate-limit.json" with { type: "json" };

const paper = (id: string, metadata: Partial<Paper> = {}): Paper => ({
  id,
  title: id,
  authors: [],
  ...metadata,
});

describe("literature adapters", () => {
  it("resolves exact paper versions without the recent-search cutoff or a version fallback", async () => {
    const xml = await NodeFSP.readFile(
      new URL("./fixtures/arxiv-attention.xml", import.meta.url),
      "utf8",
    );
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(xml));
    const arxiv = createArxiv({ fetch, intervalMs: 0 });
    expect(parseResearchArxivId("arXiv:1706.03762v7")).toBe("1706.03762v7");
    expect(parseResearchArxivId("https://arxiv.org/pdf/hep-th/9901001v2.pdf#page=3")).toBe(
      "hep-th/9901001v2",
    );
    expect(parseResearchArxivId("arxiv.org/abs/1706.03762v7")).toBe("1706.03762v7");
    expect(parseResearchArxivId("https://arxiv.org.example.org/abs/1706.03762")).toBeUndefined();
    expect(parseResearchArxivId("1706.03762v0")).toBeUndefined();
    expect(await arxiv.lookup("1706.03762")).toMatchObject({
      id: "arxiv:1706.03762v7",
      url: "https://arxiv.org/abs/1706.03762v7",
      title: "Attention Is All You Need",
      year: 2017,
    });
    expect(await arxiv.lookup("1706.03762v7")).toBeDefined();
    expect(new URL(String(fetch.mock.calls[1]![0])).searchParams.get("id_list")).toBe(
      "1706.03762v7",
    );
    expect(await arxiv.lookup("1706.03762v1")).toBeUndefined();
    expect(await arxiv.lookup("1706.03761")).toBeUndefined();
  });

  it("deduplicates recorded arXiv and OpenAlex records through the arXiv DOI", async () => {
    const xml = await NodeFSP.readFile(
      new URL("./fixtures/arxiv-attention.xml", import.meta.url),
      "utf8",
    );
    const arxivFetch = vi.fn<typeof fetch>().mockImplementation(async () => new Response(xml));
    const arxiv = createArxiv({
      fetch: arxivFetch,
      intervalMs: 0,
      now: () => DateTime.makeUnsafe("2017-07-01T00:00:00Z"),
    });
    const alex = createOpenAlex({
      fetch: async () => Response.json(openAlex),
      intervalMs: 0,
      apiKey: "",
    });
    const preprints = await arxiv.searchRecent("attention transformers");
    const works = await alex.search("attention transformers");

    expect(preprints).toMatchObject([
      {
        arxivId: "1706.03762",
        title: "Attention Is All You Need",
        authors: expect.arrayContaining(["Ashish Vaswani"]),
      },
    ]);
    expect(mergePapers([...preprints, ...works])).toMatchObject([
      { arxivId: "1706.03762", doi: "10.48550/arxiv.1706.03762" },
    ]);
    expect(String(arxivFetch.mock.calls[0]?.[0])).toContain("submittedDate");
    const later = createArxiv({
      fetch: arxivFetch,
      intervalMs: 0,
      now: () => DateTime.makeUnsafe("2017-10-01T00:00:00Z"),
    });
    expect(await later.searchRecent("attention transformers")).toEqual([]);
  });

  it("keeps page evidence and PubMed identifiers when indexes overlap", async () => {
    const search = createLiteratureSearch({
      sources: ["alphaxiv", "biorxiv", "pubmed"],
      intervalMs: 0,
      retries: 0,
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "api.alphaxiv.org")
          return Response.json([
            {
              paperId: "2401.00123v2",
              title: "Attention",
              snippets: [
                { pageNumber: 2, snippet: "Matched split" },
                { pageNumber: 2, snippet: "Control group" },
              ],
            },
          ]);
        if (url.searchParams.get("filter") === "primary_location.source.id:S4306402567")
          return Response.json({
            results: [{ id: "W1", display_name: "Attention", doi: "10.1101/test" }],
          });
        if (url.pathname.endsWith("esearch.fcgi"))
          return Response.json({ esearchresult: { idlist: ["123"] } });
        return new Response(`<!DOCTYPE PubmedArticleSet PUBLIC "PubMed" "pubmed.dtd">
          <PubmedArticleSet><PubmedArticle><MedlineCitation>
            <PMID Version="1">123</PMID><Article>
            <Journal><JournalIssue><PubDate><Year>2026</Year></PubDate></JournalIssue></Journal>
            <ArticleDate DateType="Electronic"><Year>2025</Year><Month>12</Month><Day>11</Day></ArticleDate>
            <ArticleTitle>A <i>visual</i> task</ArticleTitle>
            <Abstract><AbstractText Label="Aim">First.</AbstractText><AbstractText>Second.</AbstractText></Abstract>
            </Article></MedlineCitation>
            <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1101/TEST</ArticleId></ArticleIdList></PubmedData>
          </PubmedArticle></PubmedArticleSet>`);
      },
    });
    const results = await search("visual task", 0);
    expect(results).toMatchObject([
      { id: "arxiv:2401.00123" },
      { id: "biorxiv:10.1101/test" },
      { id: "pubmed:123", title: "A visual task" },
    ]);
    expect(
      mergePapers([
        paper("saved", { arxivId: "2401.00123", excerpts: [{ page: 2, text: "Prior note" }] }),
        ...results,
      ]),
    ).toMatchObject([
      {
        id: "saved",
        excerpts: [{ text: "Prior note" }, { text: "Matched split" }, { text: "Control group" }],
      },
      { id: "biorxiv:10.1101/test", pmid: "123", abstract: "First.\nSecond.", year: 2025 },
    ]);
  });

  it("decodes paper and graph responses and sends the optional key", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/search")) return Response.json({ total: 1, data: [semanticPaper] });
      if (path.endsWith("/citations"))
        return Response.json({ next: 1, data: [{ citingPaper: semanticPaper }] });
      if (path.endsWith("/references"))
        return Response.json({ data: [{ citedPaper: semanticPaper }] });
      if (path.includes("/forpaper/")) return Response.json({ recommendedPapers: [semanticPaper] });
      return Response.json(semanticPaper);
    });
    const client = createSemanticScholar({ fetch: fetcher, intervalMs: 0, apiKey: "fixture-key" });
    const results = await client.search("attention");
    expect(results).toMatchObject([
      { id: "s2:sample-paper", arxivId: "1706.03762", bibtex: semanticPaper.citationStyles.bibtex },
    ]);
    expect(await client.citations("sample-paper")).toEqual({ papers: results, nextOffset: 1 });
    expect(await client.references("sample-paper")).toEqual({
      papers: results,
      nextOffset: undefined,
    });
    expect(await client.recommendations("sample-paper")).toEqual(results);
    expect(await client.bibtex("ARXIV:1706.03762")).toBe(semanticPaper.citationStyles.bibtex);
    expect(
      fetcher.mock.calls.every(
        ([, init]) => new Headers(init?.headers).get("x-api-key") === "fixture-key",
      ),
    ).toBe(true);
  });

  it("propagates rate limiting instead of treating it as an empty page", async () => {
    const client = createSemanticScholar({
      retries: 0,
      apiKey: "",
      fetch: async () => Response.json(rateLimit, { status: 429 }),
    });
    await expect(client.search("attention")).rejects.toThrow("HTTP 429");
  });
});

describe("literature search", () => {
  it("merges duplicate papers transitively through DOI and versioned preprint IDs", () => {
    const initial = paper("semantic", { doi: "https://doi.org/10.1000/EXAMPLE" });
    const preprint = paper("arxiv", {
      arxivId: "2401.00123v3",
      abstract: "abstract",
      authors: ["Author"],
    });
    const bridge = paper("openalex", {
      doi: "10.1000/example",
      arxivId: "arXiv:2401.00123",
      bibtex: "bibtex",
    });
    expect(mergePapers([initial, preprint, bridge, paper("unrelated")])).toEqual([
      {
        ...initial,
        arxivId: "2401.00123v3",
        abstract: "abstract",
        authors: ["Author"],
        bibtex: "bibtex",
      },
      paper("unrelated"),
    ]);
  });

  it("stops after two consecutive rounds with no new work and resets the counter on discoveries", async () => {
    const search = vi.fn(async (_query: string, index: number) => {
      if (index === 0) return [paper("first", { doi: "10.1000/first" })];
      if (index === 1) return [paper("duplicate", { doi: "DOI:10.1000/FIRST" })];
      if (index === 2) return [paper("second")];
      return [];
    });
    const queries = expandQueries("transport", [" wasserstein  flow ", "Wasserstein flow"]);
    expect(queries).toEqual([
      "transport",
      "wasserstein flow",
      "transport benchmarks",
      "transport survey",
    ]);
    expect(await searchUntilSaturated(queries, search)).toEqual({
      saturated: true,
      rounds: 5,
      papers: [paper("first", { doi: "10.1000/first" }), paper("second")],
    });
    expect(search).toHaveBeenCalledTimes(20);
    expect(await searchUntilSaturated(queries, search, { maxRounds: 3 })).toMatchObject({
      saturated: false,
      rounds: 3,
    });
  });
});
