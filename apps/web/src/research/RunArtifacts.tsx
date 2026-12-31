import { researchArtifactPreview } from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResearchArtifact, Run } from "@t3tools/contracts/research";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, DownloadIcon, FileIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import {
  FileSurfaceFailure,
  FileSurfaceLoading,
  FileSurfaceNotice,
} from "~/components/files/fileSurfaceChrome";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { observeIntersection } from "~/lib/observeIntersection";

import { HashValue } from "./HashValue";
import { reportMutationError } from "./researchStore";
import { downloadRunArtifact, fetchRunArtifact, type RunArtifactRequest } from "./artifactFiles";
import { useLoaded } from "./useLoaded";

const ResearchFileViewer = lazy(() => import("./ResearchFileViewer"));

/** One URL per blob, shared by the card and its zoomed view, and revoked with the card. */
function useObjectUrl(blob: Blob | undefined): string | null {
  const [state, setState] = useState<{ readonly blob: Blob; readonly url: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an object URL is a browser resource that must be revoked
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    // oxlint-disable-next-line react/set-state-in-effect -- The URL exists only once this effect creates it.
    setState({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return state && state.blob === blob ? state.url : null;
}

function DownloadButton({
  request,
  stale,
}: {
  readonly request: RunArtifactRequest;
  readonly stale: boolean;
}) {
  const gt = useGT();
  const [saving, setSaving] = useState(false);
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`Download ${{ name: request.artifact.filename }}`}
      disabled={stale || saving}
      onClick={() => {
        setSaving(true);
        void downloadRunArtifact(request)
          .catch(reportMutationError)
          .then(() => setSaving(false));
      }}
    >
      <DownloadIcon aria-hidden="true" />
      <T>Download</T>
    </Button>
  );
}

function ArtifactFacts({ artifact }: { readonly artifact: ResearchArtifact }) {
  return (
    <div className="min-w-0 flex-1">
      <Tooltip>
        <TooltipTrigger render={<p dir="auto" className="truncate font-medium text-foreground" />}>
          {artifact.filename}
        </TooltipTrigger>
        <TooltipPopup variant="path">{artifact.filename}</TooltipPopup>
      </Tooltip>
      <div className="flex min-w-0 gap-2 text-muted-foreground tabular-nums">
        <span className="shrink-0">{formatBytes(artifact.sizeBytes)}</span>
        {artifact.sha256 ? (
          <>
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- algorithm name */}
            <span className="shrink-0">SHA-256</span>
            <HashValue value={artifact.sha256} />
          </>
        ) : null}
      </div>
    </div>
  );
}

function FigureCard({
  request,
  stale,
}: {
  readonly request: RunArtifactRequest;
  readonly stale: boolean;
}) {
  const gt = useGT();
  const [visible, setVisible] = useState(false);
  const [broken, setBroken] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const image = useLoaded(
    request.artifact.id,
    () => fetchRunArtifact(request, { preview: true }),
    visible && !stale,
  );
  const url = useObjectUrl(image.data?.blob);
  const name = request.artifact.filename;
  return (
    <figure className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div
        ref={(node) =>
          node
            ? observeIntersection(node, (entry) => {
                if (entry.isIntersecting) setVisible(true);
              })
            : undefined
        }
        className="flex h-56 bg-background"
      >
        {image.error || broken ? (
          <FileSurfaceFailure
            message={image.error ?? gt`Unable to load image.`}
            onRetry={() => {
              setBroken(false);
              image.reload();
            }}
          />
        ) : url ? (
          <button
            type="button"
            aria-label={gt`Zoom ${{ name }}`}
            className="flex min-w-0 flex-1 cursor-zoom-in items-center justify-center p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => setExpanded(true)}
          >
            <img
              src={url}
              alt={name}
              className="max-h-full max-w-full object-contain"
              onError={() => setBroken(true)}
            />
          </button>
        ) : stale ? (
          <p className="m-auto p-3 text-center text-muted-foreground">
            <T>Reconnect to the environment to load this figure.</T>
          </p>
        ) : (
          <FileSurfaceLoading />
        )}
      </div>
      <figcaption className="flex items-center gap-2 border-t border-border p-2.5">
        <ArtifactFacts artifact={request.artifact} />
        <DownloadButton request={request} stale={stale} />
      </figcaption>
      {expanded && url ? (
        <ExpandedImageDialog
          preview={{
            images: [{ src: url, name, mimeType: request.artifact.contentType }],
            index: 0,
          }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </figure>
  );
}

function ArtifactPreview({
  request,
  stale,
}: {
  readonly request: RunArtifactRequest;
  readonly stale: boolean;
}) {
  const file = useLoaded(
    request.artifact.id,
    () => fetchRunArtifact(request, { preview: true }),
    !stale,
  );
  return (
    <div className="flex h-80 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-code">
      {file.error ? (
        <FileSurfaceFailure message={file.error} onRetry={file.reload} />
      ) : file.data ? (
        <>
          {file.data.truncated ? (
            <FileSurfaceNotice>
              <T>Showing the first 256 KB. Download the file to read it in full.</T>
            </FileSurfaceNotice>
          ) : null}
          <Suspense fallback={<FileSurfaceLoading />}>
            <ResearchFileViewer
              name={request.artifact.filename}
              source={{ blob: file.data.blob }}
              actionsTarget={null}
            />
          </Suspense>
        </>
      ) : (
        <FileSurfaceLoading />
      )}
    </div>
  );
}

function ArtifactRow({
  request,
  stale,
}: {
  readonly request: RunArtifactRequest;
  readonly stale: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { artifact } = request;
  const preview = researchArtifactPreview(artifact);
  const canPreview = preview === "text" || preview === "file";
  return (
    <li className="flex min-w-0 flex-col gap-2 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <FileIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <ArtifactFacts artifact={artifact} />
        {preview === "too-large" ? (
          <span className="text-muted-foreground">
            <T>Too large for browser preview or download (&gt;10 MiB)</T>
          </span>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            {canPreview ? (
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={open}
                aria-label={gt`Preview ${{ name: artifact.filename }}`}
                disabled={stale && !open}
                onClick={() => setOpen((current) => !current)}
              >
                {open ? (
                  <ChevronDownIcon aria-hidden="true" />
                ) : (
                  <ChevronRightIcon aria-hidden="true" />
                )}
                <T context="verb, opens a file inline">Preview</T>
              </Button>
            ) : null}
            <DownloadButton request={request} stale={stale} />
          </div>
        )}
      </div>
      {open && canPreview ? <ArtifactPreview request={request} stale={stale} /> : null}
    </li>
  );
}

export function RunArtifacts({
  environmentId,
  run,
  artifacts,
  stale,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Run;
  readonly artifacts: readonly ResearchArtifact[];
  readonly stale: boolean;
}) {
  const requests = artifacts.map((artifact) => ({
    environmentId,
    researchProjectId: run.researchProjectId,
    runId: run.id,
    artifact,
  }));
  const figures = requests.filter(({ artifact }) => researchArtifactPreview(artifact) === "image");
  const files = requests.filter(({ artifact }) => researchArtifactPreview(artifact) !== "image");
  return (
    <div className="flex flex-col gap-4">
      {figures.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 @[34rem]:grid-cols-2 @[72rem]:grid-cols-3">
          {figures.map((request) => (
            <FigureCard key={request.artifact.id} request={request} stale={stale} />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <ul className="divide-y divide-border">
          {files.map((request) => (
            <ArtifactRow key={request.artifact.id} request={request} stale={stale} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
