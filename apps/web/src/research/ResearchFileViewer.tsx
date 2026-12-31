import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  filePreviewKind,
  isWorkspaceAudioPreviewPath,
  isWorkspacePreviewEntryPath,
  isWorkspaceVideoPreviewPath,
} from "@t3tools/shared/filePreview";
import { useGT } from "gt-react";

import { AttachmentFilePreview } from "~/components/files/AttachmentFilePreview";

export type ResearchFileSource =
  | { readonly blob: Blob }
  | {
      readonly environmentId: EnvironmentId;
      readonly cwd: string;
      /** A new value reads the file again. */
      readonly revision: string | number;
    };

/**
 * Shows one research file read-only: notebooks with their saved outputs, Markdown, tables, images
 * and source all use the app's own file preview. A run's artifact (`blob`) shows markup as source. `actionsTarget` is where the caller's header
 * takes the preview's actions; `null` leaves them out.
 */
export default function ResearchFileViewer({
  name,
  source,
  actionsTarget,
}: {
  /** The file's name, or its path inside `cwd`. */
  readonly name: string;
  readonly source: ResearchFileSource;
  readonly actionsTarget: HTMLElement | null;
}) {
  const gt = useGT();
  const shared = {
    name,
    mimeType: "application/octet-stream",
    origin: gt({ context: "label for a file opened from the workspace" })`File`,
    actionsTarget,
  };
  if ("blob" in source) {
    // An experiment wrote these bytes, so markup in them must not load URLs or act as app links.
    const kind = filePreviewKind({ name });
    return (
      <AttachmentFilePreview
        {...shared}
        sizeBytes={source.blob.size}
        file={source.blob}
        sourceOnly={kind === "markdown" || kind === "html" || kind === "mermaid"}
      />
    );
  }
  // The server serves only known preview types inline; source and data files need a download URL.
  const servedInline =
    isWorkspacePreviewEntryPath(name) ||
    isWorkspaceAudioPreviewPath(name) ||
    isWorkspaceVideoPreviewPath(name);
  return (
    <AttachmentFilePreview
      key={JSON.stringify([source.environmentId, source.cwd, name, source.revision])}
      {...shared}
      sizeBytes={0}
      asset={{
        environmentId: source.environmentId,
        resource: {
          _tag: "draft-workspace-file",
          cwd: source.cwd,
          path: name,
          ...(servedInline ? {} : { disposition: "attachment" as const }),
        },
      }}
    />
  );
}
