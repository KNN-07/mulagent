import { describe, expect, it } from "vite-plus/test";

import {
  detectResearchPaperQuery,
  researchPaperSource,
  researchPaperUrl,
} from "./researchPapers.ts";

describe("detectResearchPaperQuery", () => {
  it.each([
    ["1706.03762", "1706.03762"],
    [" 1706.03762v7 ", "1706.03762v7"],
    ["https://arxiv.org/pdf/1706.03762v7.pdf#page=3", "1706.03762v7"],
    ["www.alphaxiv.org/abs/1706.03762?chatId=1", "1706.03762"],
    ["arXiv:hep-th/9901001", "hep-th/9901001"],
    ["https://arxiv.org/abs/hep-th/9901001v2", "hep-th/9901001v2"],
    // A branch name must keep its place at the top of the palette.
    ["fix/1234567", undefined],
    ["evil-arxiv.org/1234567", undefined],
    ["1706.03762 attention", undefined],
    ["https://example.org/abs/1706.03762", undefined],
  ])("reads %j as %j", (query, id) => {
    expect(detectResearchPaperQuery(query)).toBe(id);
  });
});

describe("paper records", () => {
  it("links only to web addresses", () => {
    expect(researchPaperUrl({ url: "javascript:alert(1)" })).toBeUndefined();
    expect(researchPaperUrl({ url: "javascript:alert(1)", arxivId: "1706.03762" })).toBe(
      "https://arxiv.org/abs/1706.03762",
    );
    expect(researchPaperUrl({ doi: "10.1000/a b" })).toBe("https://doi.org/10.1000/a%20b");
  });

  it("names the index behind a record", () => {
    expect(researchPaperSource({ id: "s2:1" })).toBe("semanticScholar");
    expect(researchPaperSource({ id: "https://openalex.org/W1" })).toBe("openAlex");
    expect(researchPaperSource({ id: "arxiv:1", url: "https://www.alphaxiv.org/abs/1" })).toBe(
      "alphaxiv",
    );
    expect(researchPaperSource({ id: "agent-note" })).toBeUndefined();
  });
});
