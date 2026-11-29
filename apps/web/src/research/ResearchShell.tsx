import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ResearchProjectId } from "@t3tools/contracts";
import { Link, Outlet, useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { FileTextIcon, PlusIcon, SettingsIcon, ShieldAlertIcon } from "lucide-react";
import { createContext, use, useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { useProject, useProjects, useThreadShellsForProjectRefs } from "~/state/entities";

import { NewResearchProjectDialog } from "./NewResearchProjectDialog";
import { projectMonogram } from "./researchPresentation";
import {
  useResearchProjects,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

interface ResearchShellActions {
  readonly openNewProjectDialog: () => void;
}

const ResearchShellContext = createContext<ResearchShellActions>({
  openNewProjectDialog: () => undefined,
});

export function useResearchShellActions(): ResearchShellActions {
  return use(ResearchShellContext);
}

function shortenWorkspacePath(workspaceRoot: string | undefined): string {
  if (!workspaceRoot) return "";
  const normalized = workspaceRoot.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length <= 2) return normalized;
  return `~/${segments.slice(-2).join("/")}`;
}

function ScopedProjectHeader({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const handleNewThread = useNewThreadHandler();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const t3Project = useProject(projectRef);
  const projectThreads = useThreadShellsForProjectRefs([projectRef]);
  const projectsResource = useResearchProjects(environmentId);
  const researchProject = projectsResource.byT3ProjectId.get(projectId) ?? null;
  const snapshotResource = useResearchSnapshot(environmentId, researchProject?.id ?? null);

  const base = `/research/env/${environmentId}/projects/${projectId}`;
  const isOverview = pathname === base || pathname === `${base}/`;
  const isMap = pathname === `${base}/map`;
  const isLineage = pathname === `${base}/lineage`;
  const isThreads = pathname === `${base}/threads`;
  const isFiles = pathname === `${base}/files`;
  const isExperiments = pathname === `${base}/experiments`;
  const isReport = pathname === `${base}/report`;

  const snapshot = snapshotResource.data;
  const reviewableFindings = (snapshot?.findings ?? []).filter(
    (finding) => finding.status === "critic-passed",
  );
  const firstReviewFinding = reviewableFindings[0];

  const tabClass = (active: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      active
        ? "bg-accent text-foreground"
        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
    );

  const displayTitle = t3Project?.title ?? researchProject?.title ?? projectId;
  const displayPath = shortenWorkspacePath(t3Project?.workspaceRoot);
  const activeThreadsCount = projectThreads.filter((thread) => thread.archivedAt == null).length;

  return (
    <WorkspacePageHeader
      electron={isElectron}
      className="gap-3 border-b border-border bg-background"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto [-webkit-app-region:no-drag]">
        <Link
          to="/research/env/$environmentId/projects/$projectId"
          params={{ environmentId, projectId }}
          className="flex shrink-0 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {t3Project ? (
            <ProjectFavicon project={t3Project} className="size-5 shrink-0" />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-secondary font-mono text-2xs font-semibold text-secondary-foreground"
            >
              {projectMonogram(displayTitle)}
            </span>
          )}
          <span className="max-w-44 truncate text-sm font-semibold text-foreground">
            {displayTitle}
          </span>
          {displayPath ? (
            <span className="hidden max-w-40 truncate font-mono text-xs text-muted-foreground xl:inline">
              {displayPath}
            </span>
          ) : null}
        </Link>

        <nav aria-label={gt("Project sections")} className="flex items-center gap-0.5">
          <Link
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId }}
            aria-current={isOverview ? "page" : undefined}
            className={tabClass(isOverview)}
          >
            <T>Overview</T>
          </Link>
          <Link
            to="/research/env/$environmentId/projects/$projectId/map"
            params={{ environmentId, projectId }}
            aria-current={isMap ? "page" : undefined}
            className={tabClass(isMap)}
          >
            <T>Map</T>
          </Link>
          <Link
            to="/research/env/$environmentId/projects/$projectId/lineage"
            params={{ environmentId, projectId }}
            aria-current={isLineage ? "page" : undefined}
            className={tabClass(isLineage)}
          >
            <T>Lineage</T>
          </Link>
          <Link
            to="/research/env/$environmentId/projects/$projectId/threads"
            params={{ environmentId, projectId }}
            aria-current={isThreads ? "page" : undefined}
            className={tabClass(isThreads)}
          >
            <T>Threads</T>
            {activeThreadsCount > 0 ? (
              <span className="text-muted-foreground tabular-nums">· {activeThreadsCount}</span>
            ) : null}
          </Link>
          <Link
            to="/research/env/$environmentId/projects/$projectId/files"
            params={{ environmentId, projectId }}
            aria-current={isFiles ? "page" : undefined}
            className={tabClass(isFiles)}
          >
            <T>Files</T>
          </Link>
          <Link
            to="/research/env/$environmentId/projects/$projectId/experiments"
            params={{ environmentId, projectId }}
            aria-current={isExperiments ? "page" : undefined}
            className={tabClass(isExperiments)}
          >
            <T>Experiment log</T>
          </Link>
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
        {firstReviewFinding && isLineage ? (
          <Button
            size="xs"
            variant="warning-outline"
            render={
              <Link
                to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                params={{ environmentId, projectId, findingId: firstReviewFinding.id }}
              />
            }
          >
            <ShieldAlertIcon aria-hidden="true" />
            <T>
              Gate review · <Var>{reviewableFindings.length}</Var> waiting
            </T>
          </Button>
        ) : null}

        <Button
          size="xs"
          variant={isReport ? "secondary" : "outline"}
          render={
            <Link
              to="/research/env/$environmentId/projects/$projectId/report"
              params={{ environmentId, projectId }}
            />
          }
        >
          <FileTextIcon aria-hidden="true" />
          <span className="max-sm:sr-only">
            <T>Report</T>
          </span>
        </Button>

        {t3Project ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Project settings for {project}", { project: displayTitle })}
            render={
              <Link
                to="/projects/$projectKey"
                params={{ projectKey: `${environmentId}:${projectId}` }}
              />
            }
          >
            <SettingsIcon aria-hidden="true" />
          </Button>
        ) : null}

        <Button
          size="xs"
          variant="default"
          onClick={() => {
            void handleNewThread(projectRef);
          }}
        >
          <PlusIcon aria-hidden="true" />
          <span className="max-sm:sr-only">
            <T>New thread</T>
          </span>
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}

function LegacyProjectHeader({
  researchProjectId,
}: {
  readonly researchProjectId: ResearchProjectId;
}) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const primaryEnvId = useResolvedResearchEnvironmentId();
  const projectsResource = useResearchProjects(primaryEnvId);
  const project = projectsResource.byResearchId.get(researchProjectId);

  const tabClass = (active: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
      active
        ? "bg-accent text-foreground"
        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
    );

  const base = `/research/${researchProjectId}`;
  return (
    <WorkspacePageHeader
      electron={isElectron}
      className="gap-3 border-b border-border bg-background"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto [-webkit-app-region:no-drag]">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-secondary font-mono text-2xs font-semibold text-secondary-foreground">
          {projectMonogram(project?.title ?? researchProjectId)}
        </span>
        <span className="max-w-48 truncate text-sm font-semibold text-foreground">
          {project?.title ?? researchProjectId}
        </span>
        <nav aria-label={gt("Research project views")} className="flex items-center gap-0.5">
          <Link
            to="/research/$researchProjectId"
            params={{ researchProjectId }}
            className={tabClass(pathname === base || pathname === `${base}/`)}
          >
            <T>Overview</T>
          </Link>
          <Link
            to="/research/$researchProjectId/lineage"
            params={{ researchProjectId }}
            className={tabClass(pathname === `${base}/lineage`)}
          >
            <T>Lineage</T>
          </Link>
          <Link
            to="/research/$researchProjectId/report"
            params={{ researchProjectId }}
            className={tabClass(pathname === `${base}/report`)}
          >
            <T>Report</T>
          </Link>
        </nav>
      </div>
    </WorkspacePageHeader>
  );
}

export function ResearchShell() {
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as {
    readonly environmentId?: string;
    readonly projectId?: string;
    readonly researchProjectId?: string;
  };
  const projects = useProjects();
  const [dialogOpen, setDialogOpen] = useState(false);

  const scopedEnvId = params.environmentId ? (params.environmentId as EnvironmentId) : null;
  const scopedProjectId = params.projectId ? (params.projectId as ProjectId) : null;
  const legacyResearchId = params.researchProjectId
    ? (params.researchProjectId as ResearchProjectId)
    : null;

  return (
    <ResearchShellContext value={{ openNewProjectDialog: () => setDialogOpen(true) }}>
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
          {scopedEnvId && scopedProjectId ? (
            <ScopedProjectHeader environmentId={scopedEnvId} projectId={scopedProjectId} />
          ) : legacyResearchId ? (
            <LegacyProjectHeader researchProjectId={legacyResearchId} />
          ) : null}

          <Outlet />
        </div>

        <NewResearchProjectDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCreated={(newResearchProjectId) => {
            const matched = projects.find(
              (p) => p.id === (newResearchProjectId as unknown as ProjectId),
            );
            if (matched) {
              void navigate({
                to: "/research/env/$environmentId/projects/$projectId",
                params: { environmentId: matched.environmentId, projectId: matched.id },
              });
              return;
            }
            void navigate({
              to: "/research/$researchProjectId",
              params: { researchProjectId: newResearchProjectId },
            });
          }}
        />
      </SidebarInset>
    </ResearchShellContext>
  );
}
