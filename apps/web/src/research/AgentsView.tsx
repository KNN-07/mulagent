import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { GateId, ResearchActivity, ResearchProjectId } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { LayersIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";

import { BranchBoard } from "./BranchBoard";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import { isDormantResearchProject, isFindingReadyForReview } from "./overview.logic";
import {
  formatShortRelativeAge,
  NODE_STATUS_LABELS,
  nodeStatusBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  getResearchClient,
  useResearchActivity,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";

function OpenGateLoaderCard({
  environmentId,
  researchProjectId,
  gateId,
}: {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId: ResearchProjectId;
  readonly gateId: GateId;
}) {
  const client = getResearchClient();
  const snapshotResource = useResearchSnapshot(environmentId, researchProjectId);

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
      />
    );
  }

  const gate = snapshotResource.data.gates.find(
    (candidate) => candidate.id === gateId && candidate.status === "open",
  );
  if (!gate) return null;

  const { project, findings } = snapshotResource.data;
  const review = gate.kind === "claims" ? findings.find(isFindingReadyForReview) : undefined;
  return (
    <div className="flex flex-col items-start gap-2">
      <Link
        to="/research/env/$environmentId/projects/$projectId"
        params={{ environmentId, projectId: project.projectId }}
        className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
      >
        {project.title}
      </Link>
      {snapshotResource.stale ? (
        <ResearchStaleBanner status={snapshotResource.status} />
      ) : review ? (
        <Link
          to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
          params={{ environmentId, projectId: project.projectId, findingId: review.id }}
          className="w-full rounded-xl border border-warning/30 bg-card p-4 text-sm font-medium hover:bg-accent/40"
        >
          <T>
            Review claim <Var>{review.label}</Var>
          </T>
        </Link>
      ) : (
        <div className="w-full">
          <DecisionQuestionCard
            key={gate.id}
            gate={gate}
            snapshot={snapshotResource.data}
            environmentId={environmentId}
            onAnswer={async (optionIds, note) => {
              await client.answerGate(gate.id, optionIds, note, environmentId);
            }}
            onSkip={async () => {
              await client.skipGate(gate.id, environmentId);
            }}
          />
        </div>
      )}
    </div>
  );
}

function HourlyRunsBarChart({
  buckets,
}: {
  readonly buckets: NonNullable<ResearchActivity["hourlyRuns"]>;
}) {
  const gt = useGT();
  const [showTable, setShowTable] = useState(false);
  const [inspectedHour, setInspectedHour] = useState<string | null>(null);
  const inspected = buckets.find((bucket) => bucket.hourStart === inspectedHour);

  const totalStarts = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const formatRuns = (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} run`, other: part`${{ count }} runs` })}`;

  return (
    <section
      aria-labelledby="agents-hourly-heading"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div>
          <h2 id="agents-hourly-heading" className="text-sm font-semibold text-foreground">
            <T>Experiment starts per hour</T>
          </h2>
          {inspected ? (
            <p className="font-mono text-info-foreground tabular-nums">
              {gt`${{ hour: inspected.hourStart.slice(11, 16) }} UTC: ${plural({ count: inspected.count }, { one: part`${{ count: inspected.count }} run`, other: part`${{ count: inspected.count }} runs` })}`}
            </p>
          ) : (
            <p className="text-muted-foreground">
              <T>Last 24 hours, UTC</T>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground tabular-nums">{formatRuns(totalStarts)}</span>
          {totalStarts > 0 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={showTable}
              onClick={() => setShowTable((current) => !current)}
            >
              {showTable ? <T>Hide data</T> : <T>Data</T>}
            </Button>
          ) : null}
        </div>
      </div>

      {totalStarts > 0 ? (
        <div
          role="img"
          aria-label={gt`Experiment starts per hour: ${plural({ total: totalStarts }, { one: part`${{ total: totalStarts }} run`, other: part`${{ total: totalStarts }} runs` })} across ${{ hours: buckets.length }} UTC hours.`}
          onPointerLeave={() => setInspectedHour(null)}
          className="flex h-28 items-end pt-2"
        >
          {buckets.map((bucket, idx) => {
            const heightPct = (bucket.count / maxCount) * 100;
            const isLatest = idx === buckets.length - 1;
            return (
              <div
                key={bucket.hourStart}
                onPointerEnter={() => setInspectedHour(bucket.hourStart)}
                className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm px-0.5 hover:bg-accent/50"
              >
                <div
                  className={cn(
                    "w-full rounded-t-sm group-hover:bg-info",
                    bucket.count === 0
                      ? "h-px bg-border"
                      : isLatest
                        ? "min-h-0.5 bg-info"
                        : "min-h-0.5 bg-secondary-foreground/35",
                  )}
                  style={bucket.count ? { height: `${heightPct}%` } : undefined}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      {showTable && totalStarts > 0 ? (
        <div className="grid grid-cols-4 gap-x-4 gap-y-1.5 border-t border-border pt-2 font-mono text-2xs text-muted-foreground tabular-nums @[44rem]:grid-cols-8">
          {buckets.map((bucket) => (
            <div key={bucket.hourStart} className="flex items-center gap-2">
              <span>{bucket.hourStart.slice(11, 16)}</span>
              <span className="text-foreground">{bucket.count}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function AgentsView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const handleNewThread = useNewThreadHandler();
  const allProjects = useProjects();
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(
    envProjects[0]?.id ?? null,
  );
  const targetProject =
    envProjects.find((project) => project.id === selectedProjectId) ?? envProjects[0] ?? null;

  const activityResource = useResearchActivity(environmentId, { threadIds: [], view: "agents" });
  const projects = useResearchProjects(environmentId);
  const activeProjects =
    projects.data?.filter((project) => !isDormantResearchProject(project)) ?? [];
  const activity = activityResource.data;
  const agents = activity?.agents ?? [];
  const hourlyRuns = activity?.hourlyRuns ?? [];
  const hasOverview =
    activity?.openGate !== undefined || activeProjects.length > 0 || hourlyRuns.length > 0;
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex shrink-0 items-center gap-2.5">
          <LayersIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <h1 className="text-sm font-semibold text-foreground">
            <T>Agents</T>
          </h1>
          {activity ? (
            <div className="hidden @[36rem]:flex">
              <Badge size="sm" variant="secondary">
                <T>
                  <Var>{activity.runningAgents}</Var> running
                </T>
              </Badge>
            </div>
          ) : null}
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          {envProjects.length > 1 ? (
            <div className="min-w-0 max-w-52">
              <Select<ProjectId>
                value={targetProject?.id ?? null}
                onValueChange={setSelectedProjectId}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  className="max-w-full"
                  aria-label={gt`Target project for new thread`}
                >
                  <SelectValue>{targetProject?.title}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {envProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          <Button
            size="xs"
            variant="default"
            disabled={!targetProject}
            onClick={() => {
              if (!targetProject) return;
              void handleNewThread(scopeProjectRef(environmentId, targetProject.id));
            }}
          >
            <PlusIcon aria-hidden="true" />
            <span className="@max-[30rem]:sr-only">
              <T>New thread</T>
            </span>
          </Button>
        </div>
      </WorkspacePageHeader>

      {activityResource.stale ? <ResearchStaleBanner status={activityResource.status} /> : null}

      {!activity ? (
        <ResearchStatePanel
          status={activityResource.status === "ready" ? "error" : activityResource.status}
          error={activityResource.error}
          subject="research agents"
        />
      ) : (
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="workspace">
            <div
              className={cn(
                "grid grid-cols-1 items-start gap-4",
                hasOverview && "@[72rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
              )}
            >
              {hasOverview ? (
                <div className="flex min-w-0 flex-col gap-4">
                  {activity.openGate ? (
                    <OpenGateLoaderCard
                      environmentId={environmentId}
                      researchProjectId={activity.openGate.researchProjectId}
                      gateId={activity.openGate.gateId}
                    />
                  ) : null}

                  {activeProjects.length ? (
                    <BranchBoard
                      key={environmentId}
                      environmentId={environmentId}
                      projects={activeProjects}
                      agents={agents}
                    />
                  ) : null}

                  {hourlyRuns.length > 0 ? <HourlyRunsBarChart buckets={hourlyRuns} /> : null}
                </div>
              ) : null}

              <section
                aria-labelledby="agents-list-heading"
                className="flex min-w-0 flex-col rounded-xl border border-border bg-card"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3 text-xs">
                  <h2 id="agents-list-heading" className="text-sm font-semibold text-foreground">
                    <T>Active and recent agent roles</T>
                  </h2>
                  <span className="text-muted-foreground tabular-nums">
                    {gt`${plural({ count: agents.length }, { one: part`${{ count: agents.length }} agent`, other: part`${{ count: agents.length }} agents` })}`}
                  </span>
                </div>

                {agents.length === 0 ? (
                  <p className="p-6 text-center text-xs text-muted-foreground">
                    <T>No research agents are currently running on this environment.</T>
                  </p>
                ) : (
                  <div className="flex flex-col divide-y divide-border">
                    {agents.map((agent) => (
                      <Link
                        key={`${agent.researchProjectId}:${agent.threadId}:${agent.nodeId ?? agent.role}`}
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId: agent.threadId }}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-accent/40"
                      >
                        <div className="min-w-52 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-foreground">
                              {agent.role}
                            </span>
                            <Badge size="sm" variant={nodeStatusBadgeVariant(agent.status)}>
                              {m(NODE_STATUS_LABELS[agent.status])}
                            </Badge>
                          </div>
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {projects.byResearchId.get(agent.researchProjectId)?.title ??
                              agent.researchProjectId}{" "}
                            · {agent.task}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-3 text-xs">
                          {agent.model ? (
                            <Badge size="sm" variant="outline">
                              <span className="max-w-44 truncate">{agent.model}</span>
                            </Badge>
                          ) : null}
                          <span className="w-12 text-right font-mono text-muted-foreground tabular-nums">
                            {formatShortRelativeAge(agent.startedAt, referenceMs) || "-"}
                          </span>
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </WorkspacePageContainer>
        </div>
      )}
    </div>
  );
}
