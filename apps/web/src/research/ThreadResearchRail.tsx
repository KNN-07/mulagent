import { ProjectThreadsLink } from "./ResearchThreadLinks";
import type { EnvironmentId, ProjectId, ResearchBranch, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CpuIcon,
  FileCode2Icon,
  FileSpreadsheetIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  LockIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Separator } from "~/components/ui/separator";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { BestSoFarChart } from "./BestSoFarChart";
import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import { isDormantResearchProject } from "./overview.logic";
import {
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  formatShortRelativeAge,
  RUN_VERDICT_LABELS,
  runVerdictBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  getResearchClient,
  reportMutationError,
  useResearchActivity,
  useResearchBackends,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

type RailTab = "results" | "thread" | "project";

interface ThreadResearchRailProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly onOpenFile?: (relativePath: string) => void;
  readonly onOpenDiff?: () => void;
  readonly onClose: () => void;
}

function MatchedBranchSection({
  environmentId,
  projectId,
  snapshot,
  branch,
  onOpenFile,
  onOpenDiff,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();
  const backendsResource = useResearchBackends(environmentId);
  const [activeTab, setActiveTab] = useState<RailTab>("results");
  const [resolvingEdit, setResolvingEdit] = useState(false);

  const branchRuns = snapshot.runs
    .filter((run) => run.branchId === branch.id)
    .sort((a, b) => b.number - a.number);
  const spec = branch.spec;
  const metricValues = spec
    ? latestMetricValueByRun(snapshot.metrics, spec.metric)
    : new Map<string, number>();

  const backendId =
    branchRuns.find((run) => run.backendId !== undefined)?.backendId ??
    snapshot.jobs.find((job) => branchRuns.some((run) => run.id === job.runId))?.backendId;
  const backend = backendId
    ? (backendsResource.data ?? snapshot.backends).find((candidate) => candidate.id === backendId)
    : undefined;
  const pendingEdit = snapshot.pendingEdits?.[branch.id] ?? null;
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(snapshot.project.updatedAt) || Date.parse(`${nowMinute}:00.000Z`);

  const handleResolvePendingEdit = (action: "keep" | "undo") => {
    if (!canOperate || resolvingEdit) return;
    setResolvingEdit(true);
    void client.resolvePendingEdit(snapshot.project.id, branch.id, action, environmentId).then(
      () => setResolvingEdit(false),
      (error) => {
        reportMutationError(error);
        setResolvingEdit(false);
      },
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-foreground">
            {branch.label} · {branch.title}
          </span>
          <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
            {m(BRANCH_STATUS_LABELS[branch.status])}
          </Badge>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            className="underline underline-offset-4"
            to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
            params={{ environmentId, projectId, branchId: branch.id }}
          >
            <T>Open branch workspace</T>
          </Link>
          <Link
            className="underline underline-offset-4"
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId }}
          >
            <T>Project overview</T>
          </Link>
        </div>

        {backend ? (
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-foreground">
              <CpuIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              {backend.label}
            </span>
            {backend.accelerator ? (
              <span className="shrink-0 font-mono text-2xs">{backend.accelerator}</span>
            ) : null}
          </div>
        ) : null}

        {branch.gitBranch || spec?.lockedEval ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            {branch.gitBranch ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-foreground">
                <GitBranchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                {branch.gitBranch}
              </span>
            ) : null}
            {spec?.lockedEval ? (
              <span className="inline-flex items-center gap-1 font-mono text-2xs">
                <LockIcon aria-hidden="true" className="size-3" />
                {spec.lockedEval.commit.slice(0, 7)}
              </span>
            ) : null}
          </div>
        ) : null}

        {pendingEdit ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-background/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <GitCompareArrowsIcon
                  aria-hidden="true"
                  className="size-3.5 text-muted-foreground"
                />
                <T>Changes</T>
              </span>
              <span className="font-mono tabular-nums">
                <span className="text-success-foreground">+{pendingEdit.additions}</span>{" "}
                <span className="text-destructive-foreground">−{pendingEdit.deletions}</span>
              </span>
            </div>
            {pendingEdit.summary ? (
              <p className="text-muted-foreground">{pendingEdit.summary}</p>
            ) : null}
            <div className="flex items-center justify-end gap-1.5">
              {onOpenDiff ? (
                <Button size="xs" variant="ghost-muted" onClick={onOpenDiff}>
                  <T>Diff</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={!canOperate || resolvingEdit}
                onClick={() => handleResolvePendingEdit("undo")}
              >
                <T>Undo</T>
              </Button>
              <Button
                size="xs"
                variant="default"
                disabled={!canOperate || resolvingEdit}
                onClick={() => handleResolvePendingEdit("keep")}
              >
                <T>Keep</T>
              </Button>
            </div>
          </div>
        ) : onOpenDiff ? (
          <Button size="xs" variant="ghost-muted" className="justify-start" onClick={onOpenDiff}>
            <GitCompareArrowsIcon aria-hidden="true" />
            <T>Inspect workspace changes</T>
          </Button>
        ) : null}
      </section>

      {snapshot.branches.length > 1 ? (
        <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3 text-xs">
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span className="font-medium">
              <T>Lineage</T>
            </span>
            <Link
              to="/research/env/$environmentId/projects/$projectId/lineage"
              params={{ environmentId, projectId }}
              className="hover:text-foreground"
            >
              <T>View all</T>
            </Link>
          </div>
          <div className="flex flex-col gap-1">
            {snapshot.branches.slice(0, 4).map((candidate) => (
              <Link
                key={candidate.id}
                to={
                  candidate.threadId
                    ? "/$environmentId/$threadId"
                    : "/research/env/$environmentId/projects/$projectId/branches/$branchId"
                }
                params={
                  candidate.threadId
                    ? { environmentId, threadId: candidate.threadId }
                    : { environmentId, projectId, branchId: candidate.id }
                }
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent/50",
                  candidate.id === branch.id && "bg-accent/60 font-medium",
                )}
              >
                <span className="min-w-0 truncate text-foreground">
                  {candidate.label} · {candidate.title}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {m(BRANCH_STATUS_LABELS[candidate.status])}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {spec ? (
        <section className="rounded-xl border border-border bg-card p-3">
          <BestSoFarChart runs={branchRuns} metrics={snapshot.metrics} spec={spec} />
        </section>
      ) : null}

      <section className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3 text-xs">
        <ToggleGroup
          aria-label={gt("Research rail details")}
          value={[activeTab]}
          onValueChange={(next) => {
            const first = next[0] as RailTab | undefined;
            if (first) setActiveTab(first);
          }}
        >
          <Toggle value="results">
            <T>Results</T>
          </Toggle>
          <Toggle value="thread">
            <T>This thread</T>
          </Toggle>
          <Toggle value="project">
            <T>Project</T>
          </Toggle>
        </ToggleGroup>

        {activeTab === "results" ? (
          branchRuns.length === 0 ? (
            <p className="py-2 text-muted-foreground">
              <T>No ledger runs logged for this branch yet.</T>
            </p>
          ) : (
            <div className="flex flex-col divide-y divide-border/60">
              {branchRuns.slice(0, 8).map((run) => (
                <div key={run.id} className="flex items-center justify-between gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">
                      #{run.number} · {run.change}
                    </div>
                    <div className="text-2xs text-muted-foreground tabular-nums">
                      {formatShortRelativeAge(run.createdAt, referenceMs) || "-"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-foreground tabular-nums">
                      {formatMetricCompact(metricValues.get(run.id), spec?.metric)}
                    </span>
                    <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                      {m(RUN_VERDICT_LABELS[run.verdict])}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : activeTab === "thread" ? (
          <div className="flex flex-col gap-2">
            {spec?.editable && spec.editable.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="text-2xs font-medium text-muted-foreground">
                  <T>Editable files from spec</T>
                </span>
                {spec.editable.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    disabled={!onOpenFile}
                    onClick={() => onOpenFile?.(filePath)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left font-mono text-foreground transition-colors hover:bg-accent/50 disabled:cursor-default"
                  >
                    <FileCode2Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">{filePath}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground">
                <T>No editable file list frozen in this branch spec.</T>
              </p>
            )}

            {spec?.lockedEval ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background/60 px-2 py-1.5 font-mono text-2xs">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-foreground">
                  <LockIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                  {spec.lockedEval.path}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {spec.lockedEval.commit.slice(0, 7)}
                </span>
              </div>
            ) : null}
          </div>
        ) : (
          <ProjectContextSummary
            environmentId={environmentId}
            projectId={projectId}
            snapshot={snapshot}
          />
        )}
      </section>
    </div>
  );
}

function ProjectContextSummary({
  environmentId,
  projectId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const dormant = isDormantResearchProject(snapshot.project);
  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <div>
        <div className="font-medium text-foreground">{snapshot.project.title}</div>
        <p className="mt-0.5 text-muted-foreground">
          {dormant ? <T>Research question not set yet.</T> : snapshot.project.goal}
        </p>
      </div>
      <div className="flex items-center justify-between text-muted-foreground tabular-nums">
        <span>
          <T>Budget spent</T>
        </span>
        <span className="font-mono text-foreground">
          {snapshot.project.uncappedCompute ? (
            <T>
              <Var>{snapshot.project.spent.gpuHours.toFixed(1)}</Var> GPU-h · uncapped
            </T>
          ) : (
            <T>
              <Var>{snapshot.project.spent.gpuHours.toFixed(1)}</Var> /{" "}
              <Var>{snapshot.project.budget.gpuHours}</Var> GPU-h
            </T>
          )}
        </span>
      </div>
      <Separator />
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/research/env/$environmentId/projects/$projectId"
              params={{ environmentId, projectId }}
            />
          }
        >
          <T>Overview</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/research/env/$environmentId/projects/$projectId/map"
              params={{ environmentId, projectId }}
            />
          }
        >
          <T>Map</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/research/env/$environmentId/projects/$projectId/experiments"
              params={{ environmentId, projectId }}
            />
          }
        >
          <FileSpreadsheetIcon aria-hidden="true" />
          <T>Log</T>
        </Button>
      </div>
    </div>
  );
}

export function ThreadResearchRail({
  environmentId,
  projectId,
  threadId,
  onOpenFile,
  onOpenDiff,
  onClose,
}: ThreadResearchRailProps) {
  const gt = useGT();
  const projectsResource = useResearchProjects(environmentId);
  const researchProject = projectsResource.byT3ProjectId.get(projectId) ?? null;
  const activityResource = useResearchActivity(environmentId, { threadIds: [threadId] });
  const snapshotResource = useResearchSnapshot(environmentId, researchProject?.id ?? null);

  const threadActivity = activityResource.data?.threads.find(
    (entry) => entry.threadId === threadId,
  );
  const snapshot = snapshotResource.data;
  const matchedBranch = snapshot
    ? ((threadActivity?.branchId
        ? snapshot.branches.find((candidate) => candidate.id === threadActivity.branchId)
        : undefined) ??
      snapshot.branches.find((candidate) => candidate.threadId === threadId) ??
      null)
    : null;

  return (
    <aside
      aria-label={gt("Research experiment rail")}
      className="flex h-full w-80 shrink-0 flex-col border-l border-border bg-background"
    >
      <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <FlaskConicalIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="truncate text-xs font-semibold text-foreground">
            <T>Research</T>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant="ghost-muted"
            render={
              <Link
                to="/research/env/$environmentId/projects/$projectId/experiments"
                params={{ environmentId, projectId }}
              />
            }
          >
            <FileSpreadsheetIcon aria-hidden="true" />
            <T>Log</T>
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Close research rail")}
            onClick={onClose}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="px-3 pt-2">
        <ProjectThreadsLink environmentId={environmentId} projectId={projectId} />
      </div>
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!researchProject && projectsResource.status !== "ready" ? (
          <ResearchStatePanel
            status={projectsResource.status}
            error={projectsResource.error}
            subject="research context"
          />
        ) : !snapshot ? (
          <ResearchStatePanel
            status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
            error={snapshotResource.error}
            subject="research context"
          />
        ) : matchedBranch ? (
          <MatchedBranchSection
            environmentId={environmentId}
            projectId={projectId}
            snapshot={snapshot}
            branch={matchedBranch}
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        ) : (
          <div className="flex flex-col gap-3">
            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              <p className="font-medium text-foreground">
                <T>No experiment branch linked to this thread</T>
              </p>
              <p className="mt-1 text-muted-foreground">
                <T>
                  This is a general thread in this project. Experiment branches started by workflows
                  attach their runs, locked eval specs, and metrics here automatically.
                </T>
              </p>
            </div>

            <div className="rounded-xl border border-border bg-card p-3.5">
              <ProjectContextSummary
                environmentId={environmentId}
                projectId={projectId}
                snapshot={snapshot}
              />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
