import type { ResearchPaper } from "@t3tools/contracts/research";
import { isWebUrl } from "@t3tools/shared/url";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

type Paper = Pick<typeof ResearchPaper.Type, "title" | "authors" | "year" | "abstract">;

const NAMED_AUTHORS = 3;
/** About what the clamp below shows, so a short abstract gets no control that does nothing. */
const LONG_ABSTRACT = 260;

/** A link for an address that came from outside. Anything but http and https renders nothing. */
export function PaperLink({
  href,
  children,
}: {
  readonly href: string | undefined;
  readonly children: ReactNode;
}) {
  if (!href || !isWebUrl(href)) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      render={<a href={href} target="_blank" rel="noopener noreferrer" />}
    >
      {children}
      <ExternalLinkIcon aria-hidden="true" />
    </Button>
  );
}

export function ResearchPaperCard({
  paper,
  url,
  badges,
  children,
}: {
  readonly paper: Paper;
  readonly url: string | undefined;
  readonly badges?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const headingId = useId();
  const abstractId = useId();
  const [expanded, setExpanded] = useState(false);
  const named = paper.authors.slice(0, NAMED_AUTHORS).join(", ");
  const authors = paper.authors.length > NAMED_AUTHORS ? gt`${{ authors: named }} et al.` : named;
  const abstract = paper.abstract?.trim();
  const long = abstract !== undefined && abstract.length > LONG_ABSTRACT;

  return (
    <article
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3
          id={headingId}
          dir="auto"
          className="text-sm leading-snug font-medium wrap-anywhere text-foreground"
        >
          {url && isWebUrl(url) ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {paper.title}
            </a>
          ) : (
            paper.title
          )}
        </h3>
        <div className="text-xs leading-5 text-muted-foreground">
          {authors ? <bdi className="wrap-anywhere">{authors}</bdi> : null}
          {authors && paper.year ? " · " : null}
          {paper.year ? <span className="tabular-nums">{paper.year}</span> : null} {badges}
        </div>
      </div>
      {abstract ? (
        <p
          id={abstractId}
          dir="auto"
          className={cn(
            "max-w-[75ch] text-xs leading-relaxed wrap-anywhere text-muted-foreground",
            long && !expanded && "line-clamp-3",
          )}
        >
          {abstract}
        </p>
      ) : null}
      <div className={cn("flex flex-wrap items-center gap-1", long && "-ms-1.5")}>
        {long ? (
          <Button
            size="xs"
            variant="ghost-muted"
            type="button"
            aria-expanded={expanded}
            aria-controls={abstractId}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <T>Show less</T> : <T>Read abstract</T>}
          </Button>
        ) : null}
        {children}
      </div>
    </article>
  );
}
