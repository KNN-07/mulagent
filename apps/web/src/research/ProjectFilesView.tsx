import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { FileCode2Icon, FolderOpenIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { useProject } from "~/state/entities";

const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

interface ProjectFilesViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function ProjectFilesView({ environmentId, projectId }: ProjectFilesViewProps) {
  const gt = useGT();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [revealId, setRevealId] = useState(0);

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
      <div className="flex min-h-0 flex-1 flex-col border-border lg:max-w-md lg:border-r">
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
        aria-label={gt("Selected workspace file")}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
      >
        <FileCode2Icon aria-hidden="true" className="size-5 text-muted-foreground" />
        {selectedPath ? (
          <>
            <p className="font-mono text-sm font-medium text-foreground">{selectedPath}</p>
            <p className="max-w-md text-xs text-muted-foreground">
              <T>
                Open any experiment thread in this project to inspect diffs, edit files, or attach
                this file to a conversation.
              </T>
            </p>
          </>
        ) : (
          <p className="max-w-md text-xs text-muted-foreground">
            <T>
              Browse workspace files from <Var>{project.title}</Var> on the left.
            </T>
          </p>
        )}
      </section>
    </div>
  );
}
