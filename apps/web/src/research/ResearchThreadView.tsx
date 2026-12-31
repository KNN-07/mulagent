import { ProjectThreadsLink } from "./ResearchThreadLinks";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BranchId, ResearchProjectId } from "@t3tools/contracts/research";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CpuIcon,
  FileTextIcon,
  GitBranchIcon,
  MinusCircleIcon,
  TerminalIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Separator } from "~/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { cn } from "~/lib/utils";
import { useNowMinute } from "~/hooks/useNowMinute";

import type { ResearchThreadEvent, ResearchWorkspaceSnapshot } from "./client";
import { isFindingReadyForReview } from "./overview.logic";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import { BRANCH_STATUS_LABELS, formatShortRelativeAge } from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { workedDuration } from "./snapshot.logic";
import {
  getResearchClient,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

interface ResearchThreadViewProps {
  readonly researchProjectId: ResearchProjectId;
}

function branchDotClass(status: ResearchWorkspaceSnapshot["branches"][number]["status"]): string {
  if (status === "running") return "bg-info";
  if (status === "promoted") return "bg-success";
  if (status === "pruned") return "border border-muted-foreground bg-transparent";
  if (status === "failed") return "bg-destructive";
  return "bg-muted-foreground";
}

type CommandRun = Extract<ResearchThreadEvent, { kind: "command-run" }>;
type CommandRunGroup = [CommandRun, ...CommandRun[]];

function groupCommandRuns(events: ReadonlyArray<ResearchThreadEvent>) {
  const rows: Array<Exclude<ResearchThreadEvent, CommandRun> | CommandRunGroup> = [];
  for (const event of events) {
    const last = rows.at(-1);
    if (event.kind !== "command-run") rows.push(event);
    else if (Array.isArray(last)) last.push(event);
    else rows.push([event]);
  }
  return rows;
}

function CommandRunRow({ run }: { readonly run: CommandRun }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>
        <T>Ran</T>
      </span>
      <code className="min-w-0 wrap-anywhere font-mono text-foreground">{run.command}</code>
      <span className="ml-auto shrink-0 font-mono tabular-nums">{run.durationLabel}</span>
    </div>
  );
}

function CommandRuns({ runs }: { readonly runs: CommandRunGroup }) {
  const gt = useGT();
  if (runs.length === 1) return <CommandRunRow run={runs[0]} />;
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-fit items-center gap-2 rounded-md text-xs text-muted-foreground hover:text-foreground">
        <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {gt`${plural({ count: runs.length }, { one: part`Ran ${{ count: runs.length }} command`, other: part`Ran ${{ count: runs.length }} commands` })}`}
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 group-data-panel-open:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="flex flex-col gap-3 pt-3 pl-5.5">
          {runs.map((run) => (
            <CommandRunRow key={run.id} run={run} />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ThreadBody({
  snapshot,
  environmentId,
}: {
  environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const gt = useGT();
  const m = useMessages();
  const client = getResearchClient();
  const projectId = snapshot.project.projectId;
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);
  const workedLabel = snapshot.sessions
    ? formatDuration(workedDuration(snapshot, referenceMs), m)
    : snapshot.workedDurationLabel;

  const activeBranches = snapshot.branches.filter((branch) => branch.status === "running");
  const primaryBackend = snapshot.backends[0];
  const gpusInUse =
    primaryBackend?.gpusFree === undefined
      ? "–"
      : Math.max(0, primaryBackend.gpusTotal - primaryBackend.gpusFree);
  const reviewableFinding = snapshot.findings.find(isFindingReadyForReview);
  const questionGates = snapshot.gates.filter(
    (gate) => gate.kind !== "claims" || !reviewableFinding,
  );

  return (
    <div className="@container topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <WorkspacePageContainer width="workspace">
        <div className="grid grid-cols-1 items-start gap-x-8 gap-y-6 @[56rem]:grid-cols-[minmax(0,1fr)_18rem] @[80rem]:grid-cols-[minmax(0,54rem)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex items-center justify-between">
              <h1 className="text-base font-semibold">
                <T>Research activity</T>
              </h1>
              <ProjectThreadsLink environmentId={environmentId} projectId={projectId} />
            </div>
            <div className="flex flex-col gap-4">
              <div className="border-b border-border pb-2.5 text-xs text-muted-foreground">
                <T>
                  Worked for <Var>{workedLabel}</Var>
                </T>
              </div>

              <Link
                to="/research/env/$environmentId/projects/$projectId/lineage"
                params={{ environmentId, projectId }}
                className="flex flex-wrap items-center gap-2.5 rounded-lg px-1 py-1 text-sm hover:bg-accent/50"
              >
                <GitBranchIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                <span className="font-medium text-foreground">
                  {gt`${plural({ count: snapshot.branches.length }, { one: part`${{ count: snapshot.branches.length }} branch`, other: part`${{ count: snapshot.branches.length }} branches` })}`}
                </span>
                {activeBranches.length > 0 ? (
                  <span className="text-info-foreground">
                    <T>
                      <Var>{activeBranches.length}</Var> working
                    </T>
                  </span>
                ) : null}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {gt`${plural({ count: snapshot.runs.length }, { one: part`${{ count: snapshot.runs.length }} run`, other: part`${{ count: snapshot.runs.length }} runs` })}`}
                </span>
              </Link>

              <div className="flex flex-col gap-3">
                {groupCommandRuns(snapshot.threadEvents).map((event) => {
                  if (Array.isArray(event)) return <CommandRuns key={event[0].id} runs={event} />;

                  if (event.kind === "user-message") {
                    return (
                      <div
                        key={event.id}
                        className="max-w-xl self-end rounded-2xl bg-message px-4 py-2.5 text-sm text-message-foreground"
                      >
                        {event.text}
                      </div>
                    );
                  }

                  if (event.kind === "agent-message") {
                    return (
                      <p
                        key={event.id}
                        className="max-w-[75ch] text-sm leading-relaxed text-foreground"
                      >
                        {event.text}{" "}
                        {event.relatedFindingId ? (
                          <Link
                            to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                            params={{
                              environmentId,
                              projectId,
                              findingId: event.relatedFindingId,
                            }}
                            className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
                          >
                            <T>Review it</T>
                          </Link>
                        ) : null}
                      </p>
                    );
                  }

                  if (event.kind === "file-edit") {
                    return (
                      <div
                        key={event.id}
                        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                      >
                        <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
                        <span>
                          <T>Edited</T>
                        </span>
                        <code className="font-mono text-foreground">{event.path}</code>
                        <span className="font-mono text-diff-addition-foreground tabular-nums">
                          +{event.additions}
                        </span>
                        <span className="font-mono text-diff-deletion-foreground tabular-nums">
                          -{event.deletions}
                        </span>
                      </div>
                    );
                  }

                  if (event.kind === "lean-proved") {
                    return (
                      <div
                        key={event.id}
                        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                      >
                        <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
                        <span>
                          <T>Proved</T>
                        </span>
                        <code className="font-mono text-foreground">{event.claimName}</code>
                        <span>
                          <T>in Lean</T>
                        </span>
                        <span className="ml-auto font-mono tabular-nums">
                          {event.durationLabel}
                        </span>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={event.id}
                      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                    >
                      <MinusCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />
                      <span>
                        <T>Pruned</T>
                      </span>
                      <span className="text-foreground">{event.branchLabel}</span>
                      <span>· {event.detail}</span>
                    </div>
                  );
                })}
              </div>

              {questionGates.map((gate) => (
                <DecisionQuestionCard
                  key={gate.id}
                  gate={gate}
                  snapshot={snapshot}
                  environmentId={environmentId}
                  onAnswer={async (optionIds, note) => {
                    await client.answerGate(gate.id, optionIds, note, environmentId);
                  }}
                  onSkip={async () => {
                    await client.skipGate(gate.id, environmentId);
                  }}
                />
              ))}
            </div>
          </div>

          <aside
            aria-label={gt`Research context`}
            className="flex min-w-0 flex-col gap-4 @[56rem]:sticky @[56rem]:top-6"
          >
            <div className="flex max-w-lg flex-col gap-1 rounded-xl border border-border bg-card p-2 text-sm">
              {primaryBackend ? (
                <div className="flex items-center gap-2.5 px-2.5 py-2">
                  <CpuIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-foreground">{primaryBackend.label}</span>
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                    <T>
                      <Var>{gpusInUse}</Var>/<Var>{primaryBackend.gpusTotal}</Var> GPU
                    </T>
                  </span>
                </div>
              ) : null}

              <div className="flex items-center gap-2.5 px-2.5 py-2">
                <GitBranchIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="truncate text-foreground">{snapshot.project.workflow}</span>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {snapshot.workflowStepCompleted}/{snapshot.workflowStepTotal}
                </span>
              </div>

              <div className="flex items-center gap-2.5 px-2.5 py-2">
                <FileTextIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="text-foreground">
                  <T>Ledger</T>
                </span>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {gt`${plural({ count: snapshot.runs.length }, { one: part`${{ count: snapshot.runs.length }} run`, other: part`${{ count: snapshot.runs.length }} runs` })}`}
                </span>
              </div>

              <Separator className="my-1" />

              <Link
                to="/research/env/$environmentId/projects/$projectId/lineage"
                params={{ environmentId, projectId }}
                className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                <span>
                  <T>
                    Lineage · <Var>{activeBranches.length}</Var> running
                  </T>
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <T>Open graph</T>
                  <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                </span>
              </Link>

              <div className="flex flex-col gap-0.5">
                {snapshot.branches.map((branch) => {
                  const branchNodes = snapshot.nodes.filter((node) => node.branchId === branch.id);
                  const latestNode = branchNodes.at(-1);
                  const rightMeta =
                    branch.status === "running"
                      ? formatShortRelativeAge(latestNode?.startedAt, referenceMs)
                      : m(BRANCH_STATUS_LABELS[branch.status]);
                  return (
                    <Link
                      key={branch.id}
                      to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                      params={{
                        environmentId,
                        projectId,
                        branchId: branch.id as BranchId,
                      }}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm hover:bg-accent/50",
                        branch.status === "pruned" ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          branchDotClass(branch.status),
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {branch.label} · {branch.title}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {rightMeta}
                      </span>
                    </Link>
                  );
                })}
              </div>

              <Separator className="my-1" />

              <div className="flex flex-col gap-1 p-1">
                {reviewableFinding ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    render={
                      <Link
                        to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                        params={{
                          environmentId,
                          projectId,
                          findingId: reviewableFinding.id,
                        }}
                      />
                    }
                  >
                    <T>
                      Review claim <Var>{reviewableFinding.label}</Var>
                    </T>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost-muted"
                  className="w-full"
                  render={
                    <Link
                      to="/research/env/$environmentId/projects/$projectId/report"
                      params={{ environmentId, projectId }}
                    />
                  }
                >
                  <T>Open HTML report</T>
                </Button>
              </div>
            </div>
            {snapshot.comparisons.map((comparison) => (
              <div
                key={comparison.branchId ?? comparison.axis}
                className="rounded-xl border border-border bg-card p-3"
              >
                <p className="px-2 text-xs text-muted-foreground">
                  {snapshot.branches.find((branch) => branch.id === comparison.branchId)?.title}
                </p>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{comparison.axis}</TableHead>
                      <TableHead className="text-right">{comparison.metric}</TableHead>
                      <TableHead className="text-right">
                        <T>Baseline</T>
                      </TableHead>
                      <TableHead className="text-right">
                        <T>Difference</T>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {comparison.rows.map((row) => (
                      <TableRow key={row.axisValue}>
                        <TableCell>
                          <span className="font-mono tabular-nums">{row.axisValue}</span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono tabular-nums">
                            {row.treatmentValue.toLocaleString(undefined, {
                              maximumFractionDigits: 4,
                            })}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono tabular-nums">
                            {row.baselineValue.toLocaleString(undefined, {
                              maximumFractionDigits: 4,
                            })}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono tabular-nums">
                            {(row.treatmentValue - row.baselineValue).toLocaleString(undefined, {
                              maximumFractionDigits: 4,
                              signDisplay: "exceptZero",
                            })}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ))}
          </aside>
        </div>
      </WorkspacePageContainer>
    </div>
  );
}

export function ResearchThreadView({ researchProjectId }: ResearchThreadViewProps) {
  const environmentId = useResolvedResearchEnvironmentId();
  const resource = useResearchSnapshot(environmentId, researchProjectId);

  if (!environmentId || !resource.data) {
    return (
      <ResearchStatePanel
        status={resource.status === "ready" ? "missing" : resource.status}
        error={resource.error}
        subject="research thread"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {resource.stale ? <ResearchStaleBanner status={resource.status} /> : null}
      <ThreadBody
        environmentId={environmentId}
        key={resource.data.project.id}
        snapshot={resource.data}
      />
    </div>
  );
}
