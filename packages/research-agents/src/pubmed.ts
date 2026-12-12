import * as Schema from "effect/Schema";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { literatureHttp, literatureUrl, type LiteratureHttpOptions } from "./literatureHttp.ts";
import { normalizeDoi, type Paper } from "./papers.ts";

const root = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const pmid = Schema.String.check(Schema.isPattern(/^\d+$/));
const decodeSearch = Schema.decodeUnknownSync(
  Schema.Struct({
    esearchresult: Schema.Struct({
      idlist: Schema.Array(pmid),
      ERROR: Schema.optional(Schema.String),
    }),
  }),
);
const parser = new XMLParser({
  parseTagValue: false,
  ignoreAttributes: (name) => name !== "IdType",
  isArray: (name) =>
    ["PubmedArticle", "Author", "AbstractText", "ArticleId", "ArticleDate"].includes(name),
});
const text = Schema.optional(Schema.String);
const author = Schema.Struct({ LastName: text, ForeName: text, CollectiveName: text });
const decodeArticles = Schema.decodeUnknownSync(
  Schema.Struct({
    PubmedArticleSet: Schema.Struct({
      PubmedArticle: Schema.Array(
        Schema.Struct({
          MedlineCitation: Schema.Struct({
            PMID: pmid,
            Article: Schema.Struct({
              ArticleTitle: text,
              ArticleDate: Schema.optional(
                Schema.Array(
                  Schema.Struct({
                    Year: Schema.String,
                    Month: Schema.String,
                    Day: Schema.String,
                  }),
                ),
              ),
              Abstract: Schema.optional(
                Schema.Struct({ AbstractText: Schema.Array(Schema.String) }),
              ),
              AuthorList: Schema.optional(Schema.Struct({ Author: Schema.Array(author) })),
              Journal: Schema.Struct({
                JournalIssue: Schema.Struct({
                  PubDate: Schema.Struct({ Year: text, MedlineDate: text }),
                }),
              }),
            }),
          }),
          PubmedData: Schema.optional(
            Schema.Struct({
              ArticleIdList: Schema.Struct({
                ArticleId: Schema.Array(
                  Schema.Struct({ "@_IdType": Schema.String, "#text": text }),
                ),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
);

function articles(xml: string): Paper[] {
  if (/<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw new Error("Invalid PubMed article response");
  const plain = xml.replace(/<\/?(?:b|i|u|sup|sub|math|mml:[\w-]+)\b[^>]*>/gi, "");
  const { PubmedArticleSet } = decodeArticles(parser.parse(plain));
  return PubmedArticleSet.PubmedArticle.flatMap(({ MedlineCitation, PubmedData }) => {
    const { PMID, Article } = MedlineCitation;
    if (!Article.ArticleTitle) return [];
    const date = Article.Journal.JournalIssue.PubDate;
    const online = Article.ArticleDate?.[0];
    const year = online?.Year ?? date.Year ?? date.MedlineDate?.match(/\d{4}/)?.[0];
    const doi = PubmedData?.ArticleIdList.ArticleId.find((item) => item["@_IdType"] === "doi");
    return [
      {
        id: `pubmed:${PMID}`,
        pmid: PMID,
        title: Article.ArticleTitle,
        authors:
          Article.AuthorList?.Author.map(
            (a) => a.CollectiveName ?? [a.ForeName, a.LastName].filter(Boolean).join(" "),
          ).filter(Boolean) ?? [],
        abstract: Article.Abstract?.AbstractText.join("\n"),
        published: online
          ? `${online.Year}-${online.Month.padStart(2, "0")}-${online.Day.padStart(2, "0")}`
          : undefined,
        year: year && /^\d{4}$/.test(year) ? Number(year) : undefined,
        doi: normalizeDoi(doi?.["#text"]),
        url: `https://pubmed.ncbi.nlm.nih.gov/${PMID}/`,
      },
    ];
  });
}

export function createPubMed(options: LiteratureHttpOptions, limit: number) {
  const request = literatureHttp(options, 350);
  const params = { db: "pubmed", tool: "mulagent" };
  return async (query: string, index: number, signal?: AbortSignal) => {
    const url = literatureUrl(`${root}/esearch.fcgi`, {
      ...params,
      term: query,
      retmode: "json",
      sort: "pub_date",
      retstart: index * limit,
      retmax: limit,
    });
    const { esearchresult } = decodeSearch(JSON.parse(await request(url, undefined, signal)));
    if (esearchresult.ERROR) throw new Error("PubMed rejected the query");
    const ids = esearchresult.idlist;
    if (!ids.length) return [];
    const fetchUrl = literatureUrl(`${root}/efetch.fcgi`, {
      ...params,
      id: ids.join(","),
      retmode: "xml",
    });
    const byId = new Map(
      articles(await request(fetchUrl, undefined, signal)).map((paper) => [paper.pmid, paper]),
    );
    return ids.flatMap((id) => byId.get(id) ?? []);
  };
}
