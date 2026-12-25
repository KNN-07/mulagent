import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CpuIcon,
  MessageSquareTextIcon,
  FileSpreadsheetIcon,
  FlaskConicalIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";

import { ResearchBundleAction } from "./ResearchBundleAction";
import { NewResearchProjectDialog } from "./NewResearchProjectDialog";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { useCanOperateResearch } from "./rpcClient";
import { isDormantResearchProject } from "./overview.logic";
import { computeFleetMetrics, groupFleetSessions } from "./fleet.logic";
import { formatShortRelativeAge } from "./researchPresentation";
import { useResearchActivity, useResearchBackends, useResearchProjects } from "./researchStore";

function NewProjectAction({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const canOperate = useCanOperateResearch(environmentId);
  return (
    <>
      <ResearchBundleAction environmentId={environmentId} />
      <Button size="xs" variant="default" disabled={!canOperate} onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden="true" />
        <span className="max-sm:sr-only">
          <T>Start research in a new project</T>
        </span>
      </Button>
      <NewResearchProjectDialog
        open={open}
        onOpenChange={setOpen}
        environmentId={environmentId}
        onCreated={(created) => {
          void navigate({
            to: "/research/env/$environmentId/projects/$projectId",
            params: { environmentId, projectId: created.projectId },
          });
        }}
      />
    </>
  );
}

const CARD_GRID = "grid grid-cols-1 gap-3 @[40rem]:grid-cols-2 @[88rem]:grid-cols-4";

const FLEET_GROUPS = [
  ["running", msg({ context: "research session state" })`Running`],
  ["waiting-question", msg("Waiting on a question")],
  ["ready-review", msg({ context: "research session state" })`Ready for review`],
  ["done", msg({ context: "research session state" })`Done`],
] as const;

function EnvironmentProjectSection({
  environmentId,
  environmentLabel,
  showNewProject,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly showNewProject?: boolean;
}) {
  const allProjects = useProjects();
  const m = useMessages();
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const researchProjects = useResearchProjects(environmentId);
  const activity = useResearchActivity(environmentId, { threadIds: [], view: "fleet" });
  const backends = useResearchBackends(environmentId);
  const fleet = activity.data?.fleet;
  const grouped = fleet ? groupFleetSessions(fleet.sessions) : null;
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);
  const metrics = fleet ? computeFleetMetrics(fleet, backends.data ?? [], referenceMs) : null;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{environmentLabel}</h2>
          <Badge size="sm" variant="secondary">
            {envProjects.length}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Button
            size="xs"
            variant="ghost-muted"
            render={<Link to="/research/env/$environmentId/agents" params={{ environmentId }} />}
          >
            <LayersIcon aria-hidden="true" />
            <T>Agents</T>
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            render={
              <Link to="/research/env/$environmentId/autoresearch" params={{ environmentId }} />
            }
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Autoresearch</T>
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            render={<Link to="/research/env/$environmentId/compute" params={{ environmentId }} />}
          >
            <CpuIcon aria-hidden="true" />
            <T>Compute</T>
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            render={
              <Link to="/research/env/$environmentId/experiments" params={{ environmentId }} />
            }
          >
            <FileSpreadsheetIcon aria-hidden="true" />
            <T>Experiment log</T>
          </Button>
          {showNewProject ? <NewProjectAction environmentId={environmentId} /> : null}
        </div>
      </div>

      {researchProjects.stale || activity.stale ? (
        <ResearchStaleBanner
          status={researchProjects.stale ? researchProjects.status : activity.status}
        />
      ) : null}
      {researchProjects.status !== "ready" && !researchProjects.data ? (
        <ResearchStatePanel status={researchProjects.status} error={researchProjects.error} />
      ) : null}
      {metrics && backends.data ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>
            <T>
              <Var>{metrics.experimentsPerHour.toFixed(1)}</Var> experiments per hour
            </T>
          </span>
          {metrics.totalGpusInUse !== null ? (
            <span>
              <T>
                <Var>{metrics.totalGpusInUse}</Var> / <Var>{metrics.totalGpusCapacity}</Var> GPUs in
                use
              </T>
            </span>
          ) : null}
          <span>
            <T>
              Spend in the last 24 hours{" "}
              <Var>
                {new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(
                  metrics.spendTodayUsd,
                )}
              </Var>
            </T>
          </span>
        </div>
      ) : null}

      {grouped ? (
        <div className={CARD_GRID}>
          {FLEET_GROUPS.map(([group, label]) => (
            <section key={group} className="min-w-0 rounded-xl border border-border bg-card p-3">
              <h3 className="mb-2 text-xs font-semibold">{m(label)}</h3>
              {grouped[group].length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  <T>None</T>
                </span>
              ) : (
                <ul className="flex flex-col gap-1.5 text-xs">
                  {grouped[group].map((session) => {
                    const params = { environmentId, projectId: session.projectId };
                    return (
                      <li
                        key={`${session.projectId}:${session.id}`}
                        className="line-clamp-2 wrap-anywhere"
                      >
                        {session.findingId ? (
                          <Link
                            className="hover:underline"
                            to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                            params={{ ...params, findingId: session.findingId }}
                          >
                            <T>
                              Claim <Var>{session.title}</Var>
                            </T>
                          </Link>
                        ) : session.branchId ? (
                          <Link
                            className="hover:underline"
                            to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                            params={{ ...params, branchId: session.branchId }}
                          >
                            {session.title}
                          </Link>
                        ) : (
                          <Link
                            className="hover:underline"
                            to="/research/env/$environmentId/projects/$projectId"
                            params={params}
                          >
                            {session.title}
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        </div>
      ) : null}

      {!researchProjects.data ? null : envProjects.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          <T>No projects registered in this environment yet.</T>
        </p>
      ) : (
        <div className={CARD_GRID}>
          {envProjects.map((project) => {
            const research = researchProjects.byT3ProjectId.get(project.id);
            const dormant = !research || isDormantResearchProject(research);
            const state =
              grouped &&
              FLEET_GROUPS.find(
                ([group]) =>
                  group !== "running" &&
                  grouped[group].some((session) => session.projectId === project.id),
              );
            return (
              <Link
                key={project.id}
                to="/research/env/$environmentId/projects/$projectId"
                params={{ environmentId, projectId: project.id }}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-accent/40"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <ProjectFavicon project={project} className="size-5 shrink-0" />
                    <span className="truncate text-sm font-semibold text-foreground">
                      {project.title}
                    </span>
                  </div>
                  <Badge
                    size="sm"
                    variant={
                      dormant
                        ? "outline"
                        : state?.[0] === "done"
                          ? "secondary"
                          : state
                            ? "warning"
                            : "info"
                    }
                  >
                    {dormant ? <T>Ready to start</T> : state ? m(state[1]) : <T>Active</T>}
                  </Badge>
                </div>

                <p className="line-clamp-2 text-xs text-muted-foreground">
                  {research && !dormant ? (
                    research.goal
                  ) : (
                    <T>Open this project to set a research question and start experiments.</T>
                  )}
                </p>

                <div className="mt-auto flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
                  <span className="truncate">
                    {research ? (
                      research.uncappedCompute ? (
                        <T>
                          <Var>{research.spent.gpuHours.toFixed(1)}</Var> GPU-h · uncapped
                        </T>
                      ) : (
                        <T>
                          <Var>{research.spent.gpuHours.toFixed(1)}</Var> /{" "}
                          <Var>{research.budget.gpuHours}</Var> GPU-h
                        </T>
                      )
                    ) : (
                      project.workspaceRoot
                    )}
                  </span>
                  {research?.updatedAt ? (
                    <span>{formatShortRelativeAge(research.updatedAt, referenceMs)}</span>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function FleetView() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const singleEnvironment =
    environments.length > 1 ? null : (environments[0]?.environmentId ?? primaryEnvironmentId);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FlaskConicalIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground max-sm:hidden"
          />
          <h1 className="truncate text-sm font-semibold text-foreground">
            <T>Research projects</T>
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <Button size="xs" variant="outline" render={<Link to="/" search={{ mode: "coding" }} />}>
            <span className="max-md:sr-only">
              <T>Start a coding thread</T>
            </span>
            <MessageSquareTextIcon className="md:hidden" aria-hidden="true" />
          </Button>
          {singleEnvironment ? (
            <NewProjectAction key={singleEnvironment} environmentId={singleEnvironment} />
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="workspace">
          <div>
            <p className="text-xs text-muted-foreground">
              {gt`Choose a project to open its research overview, map, lineage, and experiment ledger.`}
            </p>
          </div>

          {environments.length === 0 && primaryEnvironmentId ? (
            <EnvironmentProjectSection
              environmentId={primaryEnvironmentId}
              environmentLabel={gt`Local environment`}
            />
          ) : environments.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
              <T>Connect an environment to browse research projects.</T>
            </div>
          ) : (
            environments.map((env) => (
              <EnvironmentProjectSection
                key={env.environmentId}
                environmentId={env.environmentId}
                environmentLabel={env.label}
                showNewProject={environments.length > 1}
              />
            ))
          )}
        </WorkspacePageContainer>
      </div>
    </div>
  );
}
