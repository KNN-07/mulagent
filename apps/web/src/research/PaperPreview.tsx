import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { PaperLink, ResearchPaperCard } from "./ResearchPaperCard";
import { getResearchClient } from "./researchStore";
import { useLoaded } from "./useLoaded";

export function PaperLookupStatus() {
  return (
    <p role="status" className="text-xs text-muted-foreground">
      <T>Looking up paper…</T>
    </p>
  );
}

/** Looks up one paper. Key it by environment and ID so a late answer cannot describe another. */
export function PaperPreview({
  environmentId,
  arxivId,
  onUseTitle,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly arxivId: string;
  /** Offered while the project has no name of its own. */
  readonly onUseTitle?: ((title: string) => void) | undefined;
}) {
  const lookup = useLoaded(arxivId, () =>
    getResearchClient().previewPaper({ paperId: arxivId }, environmentId),
  );
  if (lookup.pending) return <PaperLookupStatus />;
  const paper = lookup.data;
  if (lookup.error !== null || !paper) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-surface/40 px-3 py-2 text-xs"
      >
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">
            <T>Couldn't load a preview of this paper.</T>
          </p>
          <p className="mt-0.5 wrap-anywhere text-muted-foreground">{lookup.error}</p>
        </div>
        <Button type="button" size="xs" variant="outline" onClick={lookup.reload}>
          <RefreshCwIcon aria-hidden="true" />
          <T>Try again</T>
        </Button>
      </div>
    );
  }
  return (
    <ResearchPaperCard
      paper={paper}
      url={paper.url}
      badges={
        <Badge size="sm" variant="outline" dir="ltr">
          arXiv:{paper.arxivId}
        </Badge>
      }
    >
      <PaperLink href={paper.pdfUrl}>
        <T>PDF</T>
      </PaperLink>
      <PaperLink href={paper.codeUrl}>
        <T>Code repository</T>
      </PaperLink>
      {onUseTitle ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => onUseTitle(paper.title)}
        >
          <T>Use title as project name</T>
        </Button>
      ) : null}
    </ResearchPaperCard>
  );
}
