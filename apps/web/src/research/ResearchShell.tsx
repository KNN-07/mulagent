import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResearchProjectId } from "@t3tools/contracts/research";
import { projectMonogram } from "@t3tools/shared/projectMonogram";
import { Link, Outlet, useLocation, useParams } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  FileSpreadsheetIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderIcon,
  GitBranchIcon,
  LayoutDashboardIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  PlusIcon,
  SettingsIcon,
  ShieldCheckIcon,
  WaypointsIcon,
} from "lucide-react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useProject, useThreadShellsForProjectRefs } from "~/state/entities";

import { isFindingReadyForReview } from "./overview.logic";
import {
  useResearchProjects,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

type ProjectSectionRoute =
  | "/research/env/$environmentId/projects/$projectId"
  | "/research/env/$environmentId/projects/$projectId/map"
  | "/research/env/$environmentId/projects/$projectId/lineage"
  | "/research/env/$environmentId/projects/$projectId/threads"
  | "/research/env/$environmentId/projects/$projectId/files"
  | "/research/env/$environmentId/projects/$projectId/experiments"
  | "/research/env/$environmentId/projects/$projectId/report";

interface ProjectSection {
  readonly to: ProjectSectionRoute;
  readonly suffix: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly count?: number;
}

const sectionTabClass = (active: boolean) =>
  cn(
    "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs sm:gap-2 sm:px-3 sm:text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 max-sm:[&_svg]:hidden",
    active
      ? "bg-accent text-foreground"
      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
  );

function BreadcrumbSeparator() {
  return (
    <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">
      /
    </span>
  );
}

function revealActiveTab(tab: HTMLAnchorElement | null) {
  tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
  const params = useParams({ strict: false }) as {
    readonly branchId?: string;
    readonly findingId?: string;
  };
  const handleNewThread = useNewThreadHandler();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const t3Project = useProject(projectRef);
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const projectThreads = useThreadShellsForProjectRefs([projectRef]);
  const projectsResource = useResearchProjects(environmentId);
  const researchProject = projectsResource.byT3ProjectId.get(projectId) ?? null;
  const snapshotResource = useResearchSnapshot(environmentId, researchProject?.id ?? null);

  const snapshot = snapshotResource.data;
  const reviewableFindings = (snapshot?.findings ?? []).filter(isFindingReadyForReview);
  const gateFindingId = params.findingId ?? reviewableFindings[0]?.id;
  const isGatePage = params.findingId !== undefined;
  const activeThreadsCount = projectThreads.filter((thread) => thread.archivedAt == null).length;
  const displayTitle = t3Project?.title ?? researchProject?.title ?? projectId;

  const base = `/research/env/${environmentId}/projects/${projectId}`;
  // Branch workspaces open from the lineage, so the Lineage tab stays lit on them.
  const isActive = (suffix: string) =>
    suffix === ""
      ? pathname === base || pathname === `${base}/`
      : pathname === `${base}${suffix}` || (suffix === "/lineage" && params.branchId !== undefined);
  const sections: ReadonlyArray<ProjectSection> = [
    {
      to: "/research/env/$environmentId/projects/$projectId",
      suffix: "",
      label: gt`Overview`,
      icon: LayoutDashboardIcon,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/map",
      suffix: "/map",
      label: gt`Map`,
      icon: WaypointsIcon,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/lineage",
      suffix: "/lineage",
      label: gt`Lineage`,
      icon: GitBranchIcon,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/threads",
      suffix: "/threads",
      label: gt`Threads`,
      icon: MessageSquareTextIcon,
      count: activeThreadsCount,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/files",
      suffix: "/files",
      label: gt`Files`,
      icon: FolderIcon,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/experiments",
      suffix: "/experiments",
      label: gt`Experiment log`,
      icon: FileSpreadsheetIcon,
    },
    {
      to: "/research/env/$environmentId/projects/$projectId/report",
      suffix: "/report",
      label: gt`Report`,
      icon: FileTextIcon,
    },
  ];

  const branch = params.branchId
    ? snapshot?.branches.find((candidate) => candidate.id === params.branchId)
    : undefined;
  const currentLabel = isGatePage
    ? gt`Gate review`
    : params.branchId
      ? branch
        ? [branch.label, branch.title].filter(Boolean).join(" · ")
        : gt`Branch`
      : (sections.find((section) => isActive(section.suffix))?.label ?? null);

  return (
    <div className="shrink-0 border-b border-border bg-background">
      <WorkspacePageHeader electron={isElectron} className="gap-3 border-b border-border">
        <nav
          aria-label={gt`Breadcrumb`}
          className="flex min-w-0 flex-1 items-center gap-2 text-sm [-webkit-app-region:no-drag]"
        >
          <Link
            to="/research"
            className="flex shrink-0 items-center gap-1.5 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <FlaskConicalIcon aria-hidden="true" className="size-4" />
            <span className="max-sm:sr-only">
              <T>Research</T>
            </span>
          </Link>
          <BreadcrumbSeparator />
          <Link
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId }}
            className={cn(
              "flex min-w-0 items-center gap-1.5 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              currentLabel ? "text-muted-foreground" : "font-medium text-foreground",
            )}
          >
            {t3Project ? (
              <ProjectFavicon project={t3Project} className="size-4 shrink-0" />
            ) : (
              <span
                aria-hidden="true"
                className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-secondary font-mono text-2xs font-semibold text-secondary-foreground"
              >
                {projectMonogram(displayTitle)}
              </span>
            )}
            <span className="truncate">{displayTitle}</span>
          </Link>
          {currentLabel ? (
            <>
              <span className="max-sm:hidden">
                <BreadcrumbSeparator />
              </span>
              <span
                aria-current="page"
                className="truncate font-medium text-foreground max-sm:sr-only"
              >
                {currentLabel}
              </span>
            </>
          ) : null}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {t3Project ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Project settings for ${{ project: displayTitle }}`}
              render={
                <Link
                  to="/settings/projects"
                  search={{
                    project: deriveLogicalProjectKeyFromSettings(t3Project, grouping),
                    machine: environmentId,
                    checkout: derivePhysicalProjectKey(t3Project),
                  }}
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

      <nav
        aria-label={gt`Project sections`}
        className="flex items-center gap-1 overflow-x-auto py-1.5 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)"
      >
        {sections.map((section) => {
          const active = isActive(section.suffix);
          const Icon = section.icon;
          return (
            <Link
              key={section.suffix}
              to={section.to}
              params={{ environmentId, projectId }}
              ref={active ? revealActiveTab : undefined}
              aria-current={active ? "page" : undefined}
              className={sectionTabClass(active)}
            >
              <Icon aria-hidden="true" />
              {section.label}
              {section.count ? (
                <span className="text-muted-foreground tabular-nums">{section.count}</span>
              ) : null}
            </Link>
          );
        })}
        {gateFindingId ? (
          <Link
            to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
            params={{ environmentId, projectId, findingId: gateFindingId }}
            ref={isGatePage ? revealActiveTab : undefined}
            aria-current={isGatePage ? "page" : undefined}
            className={sectionTabClass(isGatePage)}
          >
            <ShieldCheckIcon aria-hidden="true" />
            <T>Gate review</T>
            {reviewableFindings.length > 0 ? (
              <span className="text-warning-foreground tabular-nums">
                <Var>{reviewableFindings.length}</Var>
              </span>
            ) : null}
          </Link>
        ) : null}
      </nav>
    </div>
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
        <nav aria-label={gt`Research project views`} className="flex items-center gap-0.5">
          <Link
            to="/research/$researchProjectId"
            params={{ researchProjectId }}
            className={tabClass(pathname === base || pathname === `${base}/`)}
          >
            <T>Research activity</T>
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
  const params = useParams({ strict: false }) as {
    readonly environmentId?: string;
    readonly projectId?: string;
    readonly researchProjectId?: string;
  };

  const scopedEnvId = params.environmentId ? (params.environmentId as EnvironmentId) : null;
  const scopedProjectId = params.projectId ? (params.projectId as ProjectId) : null;
  const legacyResearchId = params.researchProjectId
    ? (params.researchProjectId as ResearchProjectId)
    : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-clip overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {scopedEnvId && scopedProjectId ? (
          <ScopedProjectHeader environmentId={scopedEnvId} projectId={scopedProjectId} />
        ) : legacyResearchId ? (
          <LegacyProjectHeader researchProjectId={legacyResearchId} />
        ) : null}

        <Outlet />
      </div>
    </SidebarInset>
  );
}
