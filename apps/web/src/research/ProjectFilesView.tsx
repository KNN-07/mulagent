import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { FileCode2Icon, FolderOpenIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { FileSurfaceAction, FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useProject } from "~/state/entities";

const ResearchFileViewer = lazy(() => import("./ResearchFileViewer"));
const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

interface ProjectFilesViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function ProjectFilesView({ environmentId, projectId }: ProjectFilesViewProps) {
  const gt = useGT();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const navigate = useNavigate();
  const selectedPath = useSearch({ strict: false, select: (search) => search.file }) ?? null;
  const [revealId, setRevealId] = useState(0);
  const [refreshes, setRefreshes] = useState(0);
  const [actionsTarget, setActionsTarget] = useState<HTMLElement | null>(null);
  const showFile = (file: string | undefined) => {
    void navigate({
      to: "/research/env/$environmentId/projects/$projectId/files",
      params: { environmentId, projectId },
      search: { file },
    });
  };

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
              showFile(relativePath);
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
                  render={<span dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs" />}
                >
                  {selectedPath}
                </TooltipTrigger>
                <TooltipPopup variant="path">{selectedPath}</TooltipPopup>
              </Tooltip>
              <div ref={setActionsTarget} className="flex shrink-0 items-center" />
              <FileSurfaceAction
                label={gt`Refresh`}
                onPress={() => setRefreshes((count) => count + 1)}
              >
                <RefreshCwIcon aria-hidden="true" />
              </FileSurfaceAction>
              <FileSurfaceAction label={gt`Close`} onPress={() => showFile(undefined)}>
                <XIcon aria-hidden="true" />
              </FileSurfaceAction>
            </div>
            <Suspense fallback={<FileSurfaceLoading />}>
              <ResearchFileViewer
                name={selectedPath}
                source={{ environmentId, cwd: project.workspaceRoot, revision: refreshes }}
                actionsTarget={actionsTarget}
              />
            </Suspense>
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
