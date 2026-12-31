import {
  LITERATURE_SOURCE_LABELS,
  type LiteratureSource,
  researchPaperCitation,
  researchPaperSource,
  researchPaperUrl,
} from "@t3tools/client-runtime/state/research-papers";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  literatureProviders,
  parseResearchArxivId,
  type ResearchPaper,
} from "@t3tools/contracts/research";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, Var } from "gt-react";
import { AlertTriangleIcon, CheckIcon, CopyIcon, FileCheckIcon, SearchIcon } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactElement } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
} from "~/components/ui/sheet";
import { toastManager } from "~/components/ui/toast";
import { Toggle } from "~/components/ui/toggle";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { NewResearchProjectDialog } from "./NewResearchProjectDialog";
import { ResearchPaperCard } from "./ResearchPaperCard";
import { getResearchClient } from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";
import { useLoaded } from "./useLoaded";

type Paper = typeof ResearchPaper.Type;

/** A survey can save hundreds of papers. The rest render once asked for. */
const SAVED_PAGE = 20;

function CopyButton({ value, children }: { readonly value: string; readonly children: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Failed to copy` }),
  });
  return (
    <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(value)}>
      {isCopied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      {children}
    </Button>
  );
}

function LiteraturePaper({
  paper,
  canOperate,
  onReproduce,
}: {
  readonly paper: Paper;
  readonly canOperate: boolean;
  readonly onReproduce: (arxivId: string) => void;
}) {
  const gt = useGT();
  const source = researchPaperSource(paper);
  const arxivId = parseResearchArxivId(paper.arxivId ?? "");
  return (
    <ResearchPaperCard
      paper={{ ...paper, abstract: paper.abstract ?? paper.excerpts?.[0]?.text }}
      url={researchPaperUrl(paper)}
      badges={
        source ? (
          <Badge size="sm" variant="secondary">
            {LITERATURE_SOURCE_LABELS[source]}
          </Badge>
        ) : null
      }
    >
      {arxivId && canOperate ? (
        <Button size="xs" variant="outline" onClick={() => onReproduce(arxivId)}>
          <FileCheckIcon aria-hidden="true" />
          <T>Reproduce paper</T>
        </Button>
      ) : null}
      <CopyButton value={paper.bibtex ?? researchPaperCitation(paper)}>
        {paper.bibtex ? gt`Copy BibTeX` : gt`Copy citation`}
      </CopyButton>
      {arxivId ? <CopyButton value={arxivId}>{gt`Copy arXiv ID`}</CopyButton> : null}
    </ResearchPaperCard>
  );
}

function UnavailableSources({
  sources,
  searched,
}: {
  readonly sources: readonly LiteratureSource[];
  readonly searched: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  if (!sources.length) return null;
  const names = formatConjunctionList(
    sources.map((source) => LITERATURE_SOURCE_LABELS[source]),
    locale,
  );
  const count = searched - sources.length;
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-surface/40 px-3 py-2 text-xs text-warning-foreground"
    >
      <AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {gt`Couldn't reach ${{ names }}. Showing results from ${plural({ count }, { one: part`${{ count }} other source`, other: part`${{ count }} other sources` })}.`}
      </span>
    </p>
  );
}

/** Mount it with a key that names the environment, so a search never answers for another one. */
export function LiteraturePanel({
  environmentId,
  savedPapers,
  trigger,
}: {
  readonly environmentId: EnvironmentId;
  readonly savedPapers: readonly Paper[];
  readonly trigger: ReactElement;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const canOperate = useCanOperateResearch(environmentId);
  const [query, setQuery] = useState("");
  // No choice searches every source, so a source added later is included too.
  const [sources, setSources] = useState<readonly LiteratureSource[]>([]);
  const submissions = useRef(0);
  const [search, setSearch] = useState<{
    /** Makes each submission a new request, so a repeated query never shows its earlier answer. */
    readonly id: number;
    readonly query: string;
    readonly sources: readonly LiteratureSource[];
  } | null>(null);
  const [showAllSaved, setShowAllSaved] = useState(false);
  const [reproducing, setReproducing] = useState<string | null>(null);

  const results = useLoaded(
    JSON.stringify(search),
    () =>
      getResearchClient().searchLiterature(
        {
          query: search?.query ?? "",
          ...(search?.sources.length ? { sources: search.sources } : {}),
        },
        environmentId,
      ),
    search !== null,
  );
  // `useLoaded` keeps the previous answer while the next loads, and it belongs to another query.
  const found = search && !results.pending && results.error === null ? results.data : null;
  const trimmed = query.trim();
  const saved = showAllSaved ? savedPapers : savedPapers.slice(0, SAVED_PAGE);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || results.pending) return;
    submissions.current += 1;
    setSearch({ id: submissions.current, query: trimmed, sources });
  };

  const list = (papers: readonly Paper[], label: string) => (
    <ul aria-label={label} className="flex flex-col gap-2">
      {papers.map((paper) => (
        <li key={paper.id}>
          <LiteraturePaper paper={paper} canOperate={canOperate} onReproduce={setReproducing} />
        </li>
      ))}
    </ul>
  );

  return (
    <Sheet>
      <SheetTrigger render={trigger} />
      <SheetPopup
        className="max-w-2xl"
        // Both layers trap focus on the next frame, so a quick Tab would land here and stay.
        inert={reproducing !== null}
      >
        <SheetHeader>
          <SheetTitle>
            <T>Literature</T>
          </SheetTitle>
          <SheetDescription>
            <T>
              Searching does not change the project. Ask an agent to save the papers you want to
              keep.
            </T>
          </SheetDescription>
          <form onSubmit={submit} className="mt-1 flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <InputGroup className="flex-1">
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  aria-label={gt`Search papers`}
                  placeholder={gt`Topic, method, or paper title`}
                  maxLength={512}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </InputGroup>
              <Button type="submit" disabled={!trimmed || results.pending}>
                <T context="button, runs a search">Search</T>
              </Button>
            </div>
            <div role="group" aria-label={gt`Sources`} className="flex flex-wrap gap-1">
              <Toggle
                size="compact"
                variant="pill"
                pressed={sources.length === 0}
                onPressedChange={() => setSources([])}
              >
                <T>All sources</T>
              </Toggle>
              {literatureProviders.map((source) => (
                <Toggle
                  key={source}
                  size="compact"
                  variant="pill"
                  pressed={sources.includes(source)}
                  onPressedChange={(pressed) =>
                    setSources((current) =>
                      pressed ? [...current, source] : current.filter((entry) => entry !== source),
                    )
                  }
                >
                  {LITERATURE_SOURCE_LABELS[source]}
                </Toggle>
              ))}
            </div>
          </form>
        </SheetHeader>

        <ScrollArea scrollFade>
          <div
            className="flex flex-col gap-3 border-t border-border p-6 pt-4"
            aria-busy={results.pending}
          >
            {search !== null ? (
              <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
                {found ? (
                  <p role="status" className="min-w-0 truncate">
                    <T>
                      Results for “
                      <Var>
                        <bdi>{search.query}</bdi>
                      </Var>
                      ”
                    </T>
                  </p>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="ms-auto"
                  onClick={() => {
                    setSearch(null);
                    setQuery("");
                  }}
                >
                  <T>Clear search</T>
                </Button>
              </div>
            ) : null}
            {search === null ? (
              savedPapers.length ? (
                <section className="flex flex-col gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt`${plural({ count: savedPapers.length }, { one: part`${{ count: savedPapers.length }} paper`, other: part`${{ count: savedPapers.length }} papers` })} saved in this project`}
                  </h2>
                  {list(saved, gt`Saved papers`)}
                  {saved.length < savedPapers.length ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="self-center"
                      onClick={() => setShowAllSaved(true)}
                    >
                      <T>Show all saved papers</T>
                    </Button>
                  ) : null}
                </section>
              ) : (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  <T>Papers the agents save to this project will appear here.</T>
                </p>
              )
            ) : results.pending ? (
              <p role="status" className="py-8 text-center text-xs text-muted-foreground">
                <T>Searching papers…</T>
              </p>
            ) : found ? (
              <>
                <UnavailableSources
                  sources={found.warnings.map(({ source }) => source)}
                  searched={search.sources.length || literatureProviders.length}
                />
                {found.papers.length ? (
                  list(found.papers, gt`Search results`)
                ) : (
                  <p role="status" className="py-8 text-center text-xs text-muted-foreground">
                    <T>No papers matched. Try fewer words or more sources.</T>
                  </p>
                )}
              </>
            ) : (
              <div role="alert" className="flex flex-col items-center gap-2 py-8 text-center">
                <p className="text-sm font-medium text-foreground">
                  <T>Literature search failed</T>
                </p>
                <p className="wrap-anywhere text-xs text-muted-foreground">{results.error}</p>
                <Button size="sm" variant="outline" onClick={results.reload}>
                  <T>Try again</T>
                </Button>
              </div>
            )}
          </div>
        </ScrollArea>
        {reproducing !== null ? (
          <NewResearchProjectDialog
            open
            environmentId={environmentId}
            initialPaperId={reproducing}
            onOpenChange={(open) => {
              if (!open) setReproducing(null);
            }}
            onCreated={(created) => {
              void navigate({
                to: "/research/env/$environmentId/projects/$projectId",
                params: { environmentId, projectId: created.projectId },
              });
            }}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
