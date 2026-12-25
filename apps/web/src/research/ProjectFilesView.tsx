import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { FileCode2Icon, FolderOpenIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import {
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
  FileSurfaceNotice,
} from "~/components/files/fileSurfaceChrome";
import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useProject } from "~/state/entities";

const ReadOnlySourcePreview = lazy(() => import("~/components/files/ReadOnlySourcePreview"));
const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

interface ProjectFilesViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function ProjectFilesView({ environmentId, projectId }: ProjectFilesViewProps) {
  const gt = useGT();
  const m = useMessages();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [revealId, setRevealId] = useState(0);

  const file = useProjectFileQuery(
    environmentId,
    project?.workspaceRoot ?? "",
    selectedPath,
    !!project && selectedPath !== null,
    m,
  );

  if (!project) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
        <FolderOpenIcon aria-hidden="true" className="size-5" />
        <p>
          <T>Project workspace is unavailable on this environment.</T>
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-border max-lg:border-b lg:max-w-xs lg:border-r">
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
              <T>Loading workspace files…</T>
            </div>
          }
        >
          <FileBrowserPanel
            environmentId={environmentId}
            cwd={project.workspaceRoot}
            projectName={project.title}
            selectedPath={selectedPath}
            selectedPathRevealId={revealId}
            workspaceMutationId={null}
            onOpenFile={(relativePath) => {
              setSelectedPath(relativePath);
              setRevealId((current) => current + 1);
            }}
          />
        </Suspense>
      </div>

      <section
        aria-label={gt`Selected workspace file`}
        className={
          selectedPath
            ? "flex min-h-0 min-w-0 flex-1 flex-col bg-background"
            : "hidden flex-1 lg:flex"
        }
      >
        {selectedPath ? (
          <>
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
              <FileCode2Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <Tooltip>
                <TooltipTrigger
                  render={<span className="min-w-0 flex-1 truncate font-mono text-xs" />}
                >
                  {selectedPath}
                </TooltipTrigger>
                <TooltipPopup variant="path">{selectedPath}</TooltipPopup>
              </Tooltip>
              <FileSurfaceAction
                label={gt`Refresh`}
                onPress={file.refresh}
                disabled={file.isPending}
              >
                <RefreshCwIcon aria-hidden="true" />
              </FileSurfaceAction>
              <FileSurfaceAction label={gt`Close`} onPress={() => setSelectedPath(null)}>
                <XIcon aria-hidden="true" />
              </FileSurfaceAction>
            </div>
            {file.error ? (
              <FileSurfaceFailure message={file.error} onRetry={file.refresh} />
            ) : file.data ? (
              <>
                {file.data.truncated ? (
                  <FileSurfaceNotice>
                    <T>File preview truncated.</T>
                  </FileSurfaceNotice>
                ) : null}
                <div className="flex min-h-0 flex-1 flex-col bg-code">
                  <Suspense fallback={<FileSurfaceLoading />}>
                    <ReadOnlySourcePreview name={selectedPath} text={file.data.contents} />
                  </Suspense>
                </div>
              </>
            ) : (
              <FileSurfaceLoading />
            )}
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
            <FileCode2Icon aria-hidden="true" className="size-5" />
            <p className="max-w-md">
              <T>
                Browse workspace files from <Var>{project.title}</Var> on the left.
              </T>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
