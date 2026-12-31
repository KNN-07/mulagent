import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  Gate,
  GateId,
  ResearchBranch,
  ResearchProject,
  Run,
} from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CpuIcon,
  FileCode2Icon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  LockIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Separator } from "~/components/ui/separator";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { BestSoFarChart } from "./BestSoFarChart";
import { latestMetricValueByRun } from "./chart.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import { LiveRunMonitor } from "./LiveRunMonitor";
import {
  deriveThreadLiveRuns,
  deriveThreadNeedsYou,
  isDormantResearchProject,
} from "./overview.logic";
import {
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  formatShortRelativeAge,
  resolveMetricPlaceholders,
  runVerdictLabel,
  runVerdictBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { ReviewChangesButton } from "./ReviewChangesButton";
import {
  getResearchClient,
  reportMutationError,
  useResearchActivity,
  useResearchBackends,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

const MAX_LIVE_RUNS = 2;
const MAX_RUN_ROWS = 8;
const MAX_LINEAGE_ROWS = 4;

type DetailsTab = "thread" | "project";

interface ThreadResearchRailProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
}

interface ResearchLocation {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

interface SnapshotSectionProps extends ResearchLocation {
  readonly snapshot: ResearchWorkspaceSnapshot;
  /** The thread's own branch, or null for a general thread of the project. */
  readonly branch: ResearchBranch | null;
}

function BranchName({ branch }: { readonly branch: ResearchBranch }) {
  return (
    <>
      {branch.label} · <bdi>{branch.title}</bdi>
    </>
  );
}

/** Says when an item came from a branch other than the thread's own, or from none. */
function OtherBranchNote({
  branch,
  own,
}: {
  readonly branch: ResearchBranch | null;
  readonly own: ResearchBranch | null;
}) {
  if (branch !== null && branch.id === own?.id) return null;
  return (
    <p className="truncate px-1 text-xs text-muted-foreground">
      {branch ? <BranchName branch={branch} /> : <T>Project-wide</T>}
    </p>
  );
}

function SectionHeader({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-muted-foreground">
      <h3 className="font-medium">{title}</h3>
      {children}
    </div>
  );
}

function ReviewCard({
  title,
  detail,
  link,
}: {
  readonly title: ReactNode;
  readonly detail: ReactNode;
  readonly link: ReactElement;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning-surface/60 p-3.5 text-xs">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <div className="font-medium text-foreground">{title}</div>
        <div className="mt-0.5 text-muted-foreground">{detail}</div>
      </div>
      <Button size="xs" variant="default" render={link}>
        <T>Review</T>
      </Button>
    </div>
  );
}

function GateItem({
  environmentId,
  projectId,
  snapshot,
  gate,
  branch,
  own,
}: ResearchLocation & {
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly gate: Gate;
  readonly branch: ResearchBranch | null;
  readonly own: ResearchBranch | null;
}) {
  const client = getResearchClient();
  // Approving spends a branch's compute, so it is not offered without naming the branch.
  if (gate.kind === "budget" && branch === null) {
    return (
      <ReviewCard
        title={gate.title}
        detail={
          <T>Could not tell which branch asks for this compute. Review it in the overview.</T>
        }
        link={
          <Link
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId }}
          />
        }
      />
    );
  }
  return (
    <>
      <OtherBranchNote branch={branch} own={own} />
      <DecisionQuestionCard
        gate={gate}
        snapshot={snapshot}
        environmentId={environmentId}
        compact
        onAnswer={async (optionIds, note) => {
          await client.answerGate(gate.id, optionIds, note, environmentId);
        }}
        onSkip={async () => {
          await client.skipGate(gate.id, environmentId);
        }}
      />
    </>
  );
}

function NeedsYouSection({
  environmentId,
  projectId,
  snapshot,
  branch,
  gateId,
}: SnapshotSectionProps & { readonly gateId: GateId | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const items = deriveThreadNeedsYou(snapshot, { gateId, branchId: branch?.id ?? null });
  if (items.length === 0) return null;
  // The first question and the first claim review, so neither hides the other.
  const shown = items.filter(
    (item, index) => items.findIndex((other) => other.kind === item.kind) === index,
  );
  const others = items.length - shown.length;
  return (
    <section aria-label={gt`Needs you`} className="flex flex-col gap-1.5">
      {shown.map((item) => (
        <div key={item.id} className="flex flex-col gap-1.5">
          {item.kind === "gate-question" ? (
            <GateItem
              environmentId={environmentId}
              projectId={projectId}
              snapshot={snapshot}
              gate={item.gate}
              branch={item.branch}
              own={branch}
            />
          ) : (
            <>
              <OtherBranchNote branch={item.branch} own={branch} />
              <ReviewCard
                title={
                  <T>
                    Review gate · claim <Var>{item.finding.label}</Var>
                  </T>
                }
                detail={
                  <span className="line-clamp-2" dir="auto">
                    {resolveMetricPlaceholders(item.finding.claim, snapshot.metrics, m)}
                  </span>
                }
                link={
                  <Link
                    to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                    params={{ environmentId, projectId, findingId: item.finding.id }}
                  />
                }
              />
            </>
          )}
        </div>
      ))}
      {others > 0 ? (
        <Link
          to="/research/env/$environmentId/projects/$projectId"
          params={{ environmentId, projectId }}
          className="w-fit px-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {gt`${plural({ count: others }, { one: part`${{ count: others }} more decision waiting`, other: part`${{ count: others }} more decisions waiting` })}`}
        </Link>
      ) : null}
    </section>
  );
}

function LiveRunsSection({ environmentId, projectId, snapshot, branch }: SnapshotSectionProps) {
  const gt = useGT();
  const live = deriveThreadLiveRuns(snapshot, branch?.id ?? null);
  if (live.length === 0) return null;
  const others = live.length - MAX_LIVE_RUNS;
  return (
    <section aria-label={gt`Live runs`} className="flex flex-col gap-1.5">
      {live.slice(0, MAX_LIVE_RUNS).map((entry) => (
        <div key={entry.run.id} className="flex flex-col gap-1.5">
          <OtherBranchNote branch={entry.branch} own={branch} />
          <LiveRunMonitor
            environmentId={environmentId}
            snapshot={snapshot}
            branch={entry.branch}
            runs={[entry.run]}
          />
        </div>
      ))}
      {others > 0 ? (
        <Link
          to="/research/env/$environmentId/projects/$projectId/experiments"
          params={{ environmentId, projectId }}
          className="w-fit px-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {gt`${plural({ count: others }, { one: part`${{ count: others }} more active run`, other: part`${{ count: others }} more active runs` })}`}
        </Link>
      ) : null}
    </section>
  );
}

function PendingEditSection({
  environmentId,
  threadId,
  snapshot,
  branch,
  stale,
  onOpenDiff,
}: {
  readonly environmentId: EnvironmentId;
  /** The thread on screen. */
  readonly threadId: ThreadId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly stale: boolean;
  readonly onOpenDiff: (() => void) | undefined;
}) {
  const canOperate = useCanOperateResearch(environmentId) && !stale;
  const client = getResearchClient();
  const [resolving, setResolving] = useState(false);
  const pendingEdit = snapshot.pendingEdits?.[branch.id];
  if (!pendingEdit) return null;
  // Several threads can work on one branch, so the edit is often not this thread's.
  const editThreadId = pendingEdit.threadId ?? branch.threadId ?? threadId;

  const resolve = (action: "keep" | "undo") => {
    if (!canOperate || resolving) return;
    setResolving(true);
    void client.resolvePendingEdit(snapshot.project.id, branch.id, action, environmentId).then(
      () => setResolving(false),
      (error) => {
        reportMutationError(error);
        setResolving(false);
      },
    );
  };

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <GitCompareArrowsIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <T>Changes</T>
        </h3>
        <span className="font-mono tabular-nums">
          <span className="text-success-foreground">+{pendingEdit.additions}</span>{" "}
          <span className="text-destructive-foreground">−{pendingEdit.deletions}</span>
        </span>
      </div>
      {pendingEdit.summary ? (
        <p className="text-muted-foreground" dir={textDirection(pendingEdit.summary)}>
          {pendingEdit.summary}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {editThreadId !== threadId ? (
          <ReviewChangesButton
            environmentId={environmentId}
            threadId={editThreadId}
            checkpointId={pendingEdit.checkpointId}
          />
        ) : onOpenDiff ? (
          <ReviewChangesButton
            environmentId={environmentId}
            threadId={editThreadId}
            checkpointId={pendingEdit.checkpointId}
            onOpenDiff={onOpenDiff}
          />
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={!canOperate || resolving}
          onClick={() => resolve("undo")}
        >
          <T>Undo</T>
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={!canOperate || resolving}
          onClick={() => resolve("keep")}
        >
          <T>Keep</T>
        </Button>
      </div>
    </section>
  );
}

function RunsSection({
  environmentId,
  projectId,
  snapshot,
  branch,
  runs,
}: ResearchLocation & {
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly runs: ReadonlyArray<Run>;
}) {
  const m = useMessages();
  const referenceMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const { spec } = branch;
  const metricValues = spec
    ? latestMetricValueByRun(snapshot.metrics, spec.metric)
    : new Map<string, number>();
  return (
    <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3 text-xs">
      <SectionHeader title={<T>Runs</T>}>
        {runs.length > 0 ? (
          <Link
            to="/research/env/$environmentId/projects/$projectId/experiments"
            params={{ environmentId, projectId }}
            className="hover:text-foreground"
          >
            <T>View all</T>
          </Link>
        ) : null}
      </SectionHeader>
      {runs.length === 0 ? (
        <p className="py-1 text-muted-foreground">
          <T>No ledger runs logged for this branch yet.</T>
        </p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {runs.slice(0, MAX_RUN_ROWS).map((run) => (
            <li key={run.id}>
              <Link
                to="/research/env/$environmentId/projects/$projectId/experiments"
                params={{ environmentId, projectId }}
                hash={`run-${run.id}`}
                className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">
                    #{run.number} · <bdi>{run.change}</bdi>
                  </span>
                  <span className="block text-2xs text-muted-foreground tabular-nums">
                    {formatShortRelativeAge(run.createdAt, referenceMs) || "-"}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {metricValues.has(run.id) ? (
                    <span className="font-mono text-foreground tabular-nums">
                      {formatMetricCompact(metricValues.get(run.id), spec?.metric)}
                    </span>
                  ) : null}
                  <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                    {runVerdictLabel(run, m)}
                  </Badge>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LineageSection({ environmentId, projectId, snapshot, branch }: SnapshotSectionProps) {
  const m = useMessages();
  if (snapshot.branches.length === 0 || (branch && snapshot.branches.length === 1)) return null;
  // The thread's own branch stays listed however far down the project's order it is.
  const shown = new Set([
    ...snapshot.branches.slice(0, MAX_LINEAGE_ROWS),
    ...(branch ? [branch] : []),
  ]);
  return (
    <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3 text-xs">
      <SectionHeader title={<T>Lineage</T>}>
        <Link
          to="/research/env/$environmentId/projects/$projectId/lineage"
          params={{ environmentId, projectId }}
          className="hover:text-foreground"
        >
          <T>View all</T>
        </Link>
      </SectionHeader>
      <div className="-mx-2 flex flex-col">
        {[...shown].map((candidate) => (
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
            aria-current={candidate.id === branch?.id ? "true" : undefined}
            className={cn(
              "flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent/50",
              candidate.id === branch?.id && "bg-accent/60 font-medium",
            )}
          >
            <span className="min-w-0 truncate text-foreground">
              <BranchName branch={candidate} />
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground">
              {m(BRANCH_STATUS_LABELS[candidate.status])}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function BranchDetails({
  environmentId,
  snapshot,
  branch,
  runs,
  onOpenFile,
  onOpenDiff,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly runs: ReadonlyArray<Run>;
  readonly onOpenFile: ((relativePath: string) => void) | undefined;
  readonly onOpenDiff: (() => void) | undefined;
}) {
  const backendsResource = useResearchBackends(environmentId);
  const { spec } = branch;
  const backendId =
    runs.find((run) => run.backendId !== undefined)?.backendId ??
    snapshot.jobs.find((job) => runs.some((run) => run.id === job.runId))?.backendId;
  const backend = backendId
    ? (backendsResource.data ?? snapshot.backends).find((candidate) => candidate.id === backendId)
    : undefined;
  return (
    <div className="flex flex-col gap-2">
      {backend ? (
        <div className="flex items-center justify-between gap-2 text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-foreground">
            <CpuIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate" dir="ltr">
              {backend.label}
            </span>
          </span>
          {backend.accelerator ? (
            <span className="shrink-0 font-mono text-2xs">{backend.accelerator}</span>
          ) : null}
        </div>
      ) : null}

      {branch.gitBranch ? (
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-foreground">
          <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate" dir="ltr">
            {branch.gitBranch}
          </span>
        </span>
      ) : null}

      {spec?.lockedEval ? (
        <div className="flex items-center justify-between gap-2 font-mono">
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">
            <LockIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate" dir="ltr">
              {spec.lockedEval.path}
            </span>
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {spec.lockedEval.commit.slice(0, 7)}
          </span>
        </div>
      ) : null}

      {spec?.editable && spec.editable.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Editable files from spec</T>
          </span>
          <div className="-mx-2 flex flex-col">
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
                <span className="truncate" dir="ltr">
                  {filePath}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">
          <T>No editable file list frozen in this branch spec.</T>
        </p>
      )}

      {onOpenDiff ? (
        <div>
          <Button size="xs" variant="outline" onClick={onOpenDiff}>
            <GitCompareArrowsIcon aria-hidden="true" />
            <T>Inspect workspace changes</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function MatchedBranchSection({
  environmentId,
  projectId,
  threadId,
  snapshot,
  branch,
  live,
  stale,
  onOpenFile,
  onOpenDiff,
}: ResearchLocation & {
  readonly threadId: ThreadId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly live: ReactNode;
  readonly stale: boolean;
  readonly onOpenFile: ((relativePath: string) => void) | undefined;
  readonly onOpenDiff: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [detailsTab, setDetailsTab] = useState<DetailsTab>("thread");
  const runs = snapshot.runs
    .filter((run) => run.branchId === branch.id)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number);

  return (
    <>
      <div className="flex items-center justify-between gap-2 px-1 text-xs">
        <Link
          className="min-w-0 truncate font-semibold text-foreground hover:underline"
          to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
          params={{ environmentId, projectId, branchId: branch.id }}
          title={gt`Open branch workspace`}
        >
          <BranchName branch={branch} />
        </Link>
        <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
          {m(BRANCH_STATUS_LABELS[branch.status])}
        </Badge>
      </div>

      {live}

      <PendingEditSection
        environmentId={environmentId}
        threadId={threadId}
        snapshot={snapshot}
        branch={branch}
        stale={stale}
        onOpenDiff={onOpenDiff}
      />

      {branch.spec ? (
        <section className="rounded-xl border border-border bg-card p-3">
          <BestSoFarChart runs={runs} metrics={snapshot.metrics} spec={branch.spec} />
        </section>
      ) : null}

      <RunsSection
        environmentId={environmentId}
        projectId={projectId}
        snapshot={snapshot}
        branch={branch}
        runs={runs}
      />

      <LineageSection
        environmentId={environmentId}
        projectId={projectId}
        snapshot={snapshot}
        branch={branch}
      />

      <section className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3 text-xs">
        <ToggleGroup
          aria-label={gt`Research details`}
          value={[detailsTab]}
          onValueChange={(next) => {
            const first = next[0] as DetailsTab | undefined;
            if (first) setDetailsTab(first);
          }}
        >
          <Toggle value="thread">
            <T>This thread</T>
          </Toggle>
          <Toggle value="project">
            <T>Project</T>
          </Toggle>
        </ToggleGroup>
        {detailsTab === "thread" ? (
          <BranchDetails
            environmentId={environmentId}
            snapshot={snapshot}
            branch={branch}
            runs={runs}
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        ) : (
          <ProjectContextSummary
            environmentId={environmentId}
            projectId={projectId}
            project={snapshot.project}
          />
        )}
      </section>
    </>
  );
}

function ProjectContextSummary({
  environmentId,
  projectId,
  project,
}: ResearchLocation & { readonly project: ResearchProject }) {
  const dormant = isDormantResearchProject(project);
  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <div>
        <div className="font-medium text-foreground" dir={textDirection(project.title)}>
          {project.title}
        </div>
        <p className="mt-0.5 text-muted-foreground" dir={textDirection(project.goal)}>
          {dormant ? <T>Research question not set yet.</T> : project.goal}
        </p>
      </div>
      <div className="flex items-center justify-between text-muted-foreground tabular-nums">
        <span>
          <T>Budget spent</T>
        </span>
        <span className="font-mono text-foreground">
          {project.uncappedCompute ? (
            <T>
              <Var>{project.spent.gpuHours.toFixed(1)}</Var> GPU-h · uncapped
            </T>
          ) : (
            <T>
              <Var>{project.spent.gpuHours.toFixed(1)}</Var> / <Var>{project.budget.gpuHours}</Var>{" "}
              GPU-h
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
          <T>Log</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/research/env/$environmentId/projects/$projectId/threads"
              params={{ environmentId, projectId }}
            />
          }
        >
          <T>Threads</T>
        </Button>
      </div>
    </div>
  );
}

/** The thread's Research tab in the right panel, most urgent first. */
export function ThreadResearchRail({
  environmentId,
  projectId,
  threadId,
  onOpenFile,
  onOpenDiff,
}: ThreadResearchRailProps) {
  const gt = useGT();
  const projectsResource = useResearchProjects(environmentId);
  const researchProject = projectsResource.byT3ProjectId.get(projectId) ?? null;
  const activityResource = useResearchActivity(environmentId, { threadIds: [threadId] });
  const dormant = researchProject !== null && isDormantResearchProject(researchProject);
  const snapshotResource = useResearchSnapshot(
    environmentId,
    researchProject && !dormant ? researchProject.id : null,
  );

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
  // A stale snapshot can show a decision already answered elsewhere, or a run that has ended.
  const live =
    snapshot && !snapshotResource.stale ? (
      <>
        <NeedsYouSection
          environmentId={environmentId}
          projectId={projectId}
          snapshot={snapshot}
          branch={matchedBranch}
          gateId={threadActivity?.gateId}
        />
        <LiveRunsSection
          environmentId={environmentId}
          projectId={projectId}
          snapshot={snapshot}
          branch={matchedBranch}
        />
      </>
    ) : null;

  return (
    <section
      aria-label={gt`Research panel`}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}

      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3">
          {!researchProject && projectsResource.status !== "ready" ? (
            <ResearchStatePanel
              status={projectsResource.status}
              error={projectsResource.error}
              subject="research context"
            />
          ) : !researchProject ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              <T>No research in this project yet.</T>
            </p>
          ) : dormant ? (
            <section className="rounded-xl border border-border bg-card p-3">
              <ProjectContextSummary
                environmentId={environmentId}
                projectId={projectId}
                project={researchProject}
              />
            </section>
          ) : !snapshot ? (
            <ResearchStatePanel
              status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
              error={snapshotResource.error}
              subject="research context"
            />
          ) : matchedBranch ? (
            <MatchedBranchSection
              key={matchedBranch.id}
              environmentId={environmentId}
              projectId={projectId}
              threadId={threadId}
              snapshot={snapshot}
              branch={matchedBranch}
              live={live}
              stale={snapshotResource.stale}
              onOpenFile={onOpenFile}
              onOpenDiff={onOpenDiff}
            />
          ) : (
            <>
              {live}
              <LineageSection
                environmentId={environmentId}
                projectId={projectId}
                snapshot={snapshot}
                branch={null}
              />
              <section className="rounded-xl border border-border bg-card p-3">
                <ProjectContextSummary
                  environmentId={environmentId}
                  projectId={projectId}
                  project={snapshot.project}
                />
              </section>
              <p className="px-1 text-xs text-muted-foreground">
                <T>
                  This is a general thread in this project. Experiment branches started by workflows
                  attach their runs, locked eval specs, and metrics here automatically.
                </T>
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
