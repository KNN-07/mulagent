import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BranchId, ResearchProjectId } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { FileTextIcon, GitForkIcon, MessageSquareTextIcon, MinusCircleIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Separator } from "~/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { isDormantResearchProject, isFindingReadyForReview } from "./overview.logic";
import type { ResearchWorkspaceSnapshot } from "./client";
import {
  buildLineageGraph,
  computeBranchStats,
  resolveSelectedBranchId,
  type LineageTone,
} from "./lineage.logic";
import {
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  formatMetricDelta,
  formatShortRelativeAge,
  LINEAGE_LANE_BG,
  NODE_STATUS_LABELS,
  nodeStatusBadgeVariant,
  SCALE_RUNG_LABELS,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  errorMessage as describeError,
  getResearchClient,
  reportMutationError,
  useResearchProjects,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";
import { WorkflowYamlCodeEditor, WorkflowYamlDiffPreview } from "./WorkflowYamlWidgets";

interface LineageViewProps {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly researchProjectId?: ResearchProjectId;
}

type LineageDisplayMode = "graph" | "list" | "yaml";

const LANE_START_X = 14;
const LANE_STEP_X = 20;
const ROW_SVG_HEIGHT = 52;
const NODE_CENTER_Y = 26;
const ROW_CONTENT =
  "flex min-w-0 flex-1 flex-col py-1.5 @[80rem]:flex-row @[80rem]:items-baseline @[80rem]:gap-4";

const LANE_STROKE_CLASS: Record<LineageTone, string> = {
  main: "text-muted-foreground",
  info: "text-info",
  guest: "text-guest",
  muted: "text-muted-foreground/50",
  success: "text-success",
  warning: "text-warning",
};

type WorkflowPanelMode = "view" | "edit" | "revise";

function WorkflowYamlPanel({
  environmentId,
  snapshot,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const client = getResearchClient();

  const [panelMode, setPanelMode] = useState<WorkflowPanelMode>("view");
  const [yamlDraft, setYamlDraft] = useState("");
  const [revisePrompt, setRevisePrompt] = useState("");
  const [proposedSource, setProposedSource] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const generationSeqRef = useRef(0);

  const cancelGeneration = () => {
    generationSeqRef.current += 1;
    setGenerating(false);
  };

  const resetToView = () => {
    cancelGeneration();
    setPanelMode("view");
    setProposedSource(null);
    setRevisePrompt("");
    setErrorMessage(null);
  };

  const enterEdit = () => {
    cancelGeneration();
    setYamlDraft(snapshot.workflowYaml);
    setProposedSource(null);
    setErrorMessage(null);
    setPanelMode("edit");
  };

  const enterRevise = () => {
    cancelGeneration();
    setRevisePrompt("");
    setProposedSource(null);
    setErrorMessage(null);
    setPanelMode("revise");
  };

  const handleSave = (source: string) => {
    if (!canOperate || saving || !source.trim()) return;
    setSaving(true);
    setErrorMessage(null);
    void client.updateWorkflow(snapshot.project.id, source, environmentId).then(
      () => {
        setSaving(false);
        resetToView();
      },
      (error) => {
        setErrorMessage(describeError(error));
        setSaving(false);
      },
    );
  };

  const handleGenerateRevision = () => {
    const trimmedPrompt = revisePrompt.trim();
    if (!canOperate || saving || !trimmedPrompt) return;
    const seq = generationSeqRef.current + 1;
    generationSeqRef.current = seq;
    setGenerating(true);
    setErrorMessage(null);
    const currentSource = (proposedSource ?? snapshot.workflowYaml).trim() || undefined;
    void client
      .generateWorkflow(
        currentSource ? { prompt: trimmedPrompt, currentSource } : { prompt: trimmedPrompt },
        environmentId,
      )
      .then(
        (result) => {
          if (generationSeqRef.current !== seq) return;
          setProposedSource(result.source);
          setRevisePrompt("");
          setGenerating(false);
        },
        (error) => {
          if (generationSeqRef.current !== seq) return;
          setErrorMessage(describeError(error));
          setGenerating(false);
        },
      );
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
          {snapshot.project.workflow}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          {panelMode === "view" ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canOperate}
                onClick={enterRevise}
              >
                <T>Revise with prompt</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canOperate}
                onClick={enterEdit}
              >
                <T>Edit</T>
              </Button>
            </>
          ) : panelMode === "edit" ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={saving}
                onClick={resetToView}
              >
                <T>Cancel</T>
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!canOperate || saving || yamlDraft.trim().length === 0}
                onClick={() => handleSave(yamlDraft)}
              >
                {saving ? <T>Saving…</T> : <T>Save</T>}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={saving}
              onClick={resetToView}
            >
              <T>Cancel</T>
            </Button>
          )}
        </div>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {errorMessage}
        </p>
      ) : null}

      {panelMode === "view" ? (
        snapshot.workflowYaml ? (
          <>
            <div className="rounded-lg border border-border bg-code p-3.5">
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-foreground">
                {snapshot.workflowYaml}
              </pre>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>No workflow YAML stored on this snapshot.</T>
          </p>
        )
      ) : panelMode === "edit" ? (
        <WorkflowYamlCodeEditor
          aria-label={gt`Workflow YAML`}
          rows={14}
          value={yamlDraft}
          onChange={(event) => setYamlDraft(event.target.value)}
          disabled={saving}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lineage-workflow-revise-prompt">
              <T>Revision prompt</T>
            </Label>
            <Textarea
              id="lineage-workflow-revise-prompt"
              rows={2}
              value={revisePrompt}
              onChange={(event) => setRevisePrompt(event.target.value)}
              disabled={!canOperate || saving || generating}
              placeholder={gt`Describe how to revise the remaining workflow steps, e.g. add a critic check before report`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canOperate || saving || generating || revisePrompt.trim().length === 0}
              onClick={handleGenerateRevision}
            >
              {proposedSource !== null ? <T>Revise</T> : <T>Generate revision</T>}
            </Button>
            {generating ? (
              <>
                <span className="text-xs text-muted-foreground" role="status">
                  <T>Generating revision…</T>
                </span>
                <Button type="button" size="xs" variant="ghost-muted" onClick={cancelGeneration}>
                  <T>Cancel</T>
                </Button>
              </>
            ) : null}
          </div>

          {proposedSource !== null ? (
            <div className="flex flex-col gap-3">
              <WorkflowYamlDiffPreview before={snapshot.workflowYaml} after={proposedSource} />
              <div className="flex flex-col gap-2">
                <Label htmlFor="lineage-workflow-proposed-yaml">
                  <T>Proposed workflow YAML</T>
                </Label>
                <WorkflowYamlCodeEditor
                  id="lineage-workflow-proposed-yaml"
                  rows={10}
                  value={proposedSource}
                  onChange={(event) => setProposedSource(event.target.value)}
                  disabled={saving || generating}
                />
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={saving || generating}
                  onClick={() => {
                    setProposedSource(null);
                    setErrorMessage(null);
                  }}
                >
                  <T>Discard</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={
                    !canOperate || saving || generating || proposedSource.trim().length === 0
                  }
                  onClick={() => handleSave(proposedSource)}
                >
                  {saving ? <T>Applying…</T> : <T>Apply</T>}
                </Button>
              </div>
            </div>
          ) : snapshot.workflowYaml ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">
                <T>Current workflow</T>
              </span>
              <div className="rounded-lg border border-border bg-code p-3.5">
                <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-foreground">
                  {snapshot.workflowYaml}
                </pre>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function LineageBody({
  environmentId,
  projectId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | undefined;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();

  const [mode, setMode] = useState<LineageDisplayMode>("graph");
  const [requestedBranchId, setRequestedBranchId] = useState<BranchId | null>(
    snapshot.branches[0]?.id ?? null,
  );
  const [mutating, setMutating] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<{ branchId: BranchId; value: string } | null>(null);

  const nowMinute = useNowMinute();
  const { lanes, rows } = buildLineageGraph(snapshot.nodes, snapshot.branches);
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  const resolvedBranchId = resolveSelectedBranchId(snapshot.branches, requestedBranchId);
  const selectedBranch = resolvedBranchId
    ? (snapshot.branches.find((candidate) => candidate.id === resolvedBranchId) ?? null)
    : null;

  const killRule = selectedBranch?.killRule ?? selectedBranch?.spec?.stopRule;
  const editingRule = ruleDraft?.branchId === selectedBranch?.id ? ruleDraft : null;
  const selectedBranchStats = selectedBranch
    ? computeBranchStats(
        selectedBranch,
        snapshot.runs,
        snapshot.metrics,
        selectedBranch.spec,
        snapshot.backends,
      )
    : null;

  const selectedBranchLane = selectedBranch
    ? lanes.find((lane) => lane.branchId === selectedBranch.id)
    : undefined;

  const gutterWidth = Math.max(44, LANE_START_X * 2 + Math.max(0, lanes.length - 1) * LANE_STEP_X);
  const laneX = (index: number) => `${((LANE_START_X + index * LANE_STEP_X) / gutterWidth) * 100}%`;
  const defaultFindingId = snapshot.findings.find(isFindingReadyForReview)?.id;
  const sessionByNode = new Map(
    snapshot.sessions?.map((session) => [session.nodeId, session.threadId]),
  );
  const gateByNode = new Map(
    snapshot.gates
      .filter((gate) => gate.status === "open" && gate.nodeId)
      .map((gate) => [gate.nodeId, gate]),
  );

  const saveKillRule = (branchId: BranchId, rule: string | null) => {
    if (!canOperate || mutating) return;
    setMutating(true);
    void client.setKillRule(snapshot.project.id, branchId, rule, environmentId).then(
      () => {
        setRuleDraft(null);
        setMutating(false);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const handleFork = () => {
    if (!canOperate || !selectedBranch?.spec?.frozenAt || mutating) return;
    setMutating(true);
    void client.forkBranch(selectedBranch.id, undefined, environmentId).then(
      (forked) => {
        setRequestedBranchId(forked.id);
        setMutating(false);
      },
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  const handlePrune = () => {
    if (!canOperate || !selectedBranch || selectedBranch.status === "pruned" || mutating) return;
    setMutating(true);
    void client.pruneBranch(selectedBranch.id, undefined, environmentId).then(
      () => setMutating(false),
      (error) => {
        reportMutationError(error);
        setMutating(false);
      },
    );
  };

  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
      <WorkspacePageContainer width="workspace" className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
            {lanes.map((lane) => {
              const isSelected = lane.branchId !== null && lane.branchId === selectedBranch?.id;
              return (
                <button
                  key={lane.id}
                  type="button"
                  disabled={lane.branchId === null}
                  onClick={() => {
                    if (lane.branchId !== null) setRequestedBranchId(lane.branchId);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 transition-colors",
                    lane.branchId !== null && "cursor-pointer hover:text-foreground",
                    isSelected
                      ? "border-border bg-accent font-medium text-foreground"
                      : "border-transparent",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn("h-0.5 w-3 rounded-full", LINEAGE_LANE_BG[lane.tone])}
                  />
                  <span>{lane.title ? `${lane.label} ${lane.title}` : lane.label}</span>
                </button>
              );
            })}
          </div>

          <ToggleGroup
            aria-label={gt`Lineage display mode`}
            value={[mode]}
            onValueChange={(next) => {
              const first = next[0];
              if (first === "graph" || first === "list" || first === "yaml") {
                setMode(first);
              }
            }}
          >
            <Toggle value="graph">
              <T>Graph</T>
            </Toggle>
            <Toggle value="list">
              <T>List</T>
            </Toggle>
            <Toggle value="yaml">{"YAML"}</Toggle>
          </ToggleGroup>
        </div>

        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1">
            {mode === "graph" ? (
              rows.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                  <T>No workflow nodes recorded in lineage yet.</T>
                </div>
              ) : (
                <ol className="m-0 flex list-none flex-col p-0">
                  {rows.map((row) => {
                    const isBranchSelected =
                      row.node.branchId !== undefined && row.node.branchId === selectedBranch?.id;
                    const isPruned = row.node.status === "pruned";
                    const gate = gateByNode.get(row.node.id);
                    const threadId = sessionByNode.get(row.node.id);
                    const content = (
                      <>
                        <span
                          className={cn(
                            "truncate text-sm font-medium @[80rem]:w-96 @[80rem]:shrink-0",
                            isPruned ? "text-muted-foreground line-through" : "text-foreground",
                          )}
                        >
                          {row.node.title}
                        </span>
                        {row.node.summary ? (
                          <span className="truncate text-xs text-muted-foreground">
                            {row.node.summary}
                          </span>
                        ) : null}
                      </>
                    );
                    const nodeX = laneX(row.laneIndex);
                    const bridgeY =
                      row.bridgeSpan?.kind === "merge" ? NODE_CENTER_Y + 10 : NODE_CENTER_Y;

                    return (
                      <li key={row.node.id} className="m-0 p-0">
                        <div
                          className={cn(
                            "flex min-h-13 items-center gap-1.5 rounded-lg pr-1 transition-colors sm:gap-3 sm:pr-2",
                            isBranchSelected ? "bg-accent/55" : "hover:bg-accent/30",
                            isPruned && "text-muted-foreground",
                          )}
                        >
                          <svg
                            width={gutterWidth}
                            height={ROW_SVG_HEIGHT}
                            aria-hidden="true"
                            className="shrink-0 max-sm:max-w-12 max-sm:[&_circle]:[r:3px] max-sm:[&_line]:stroke-1"
                          >
                            {row.bridgeSpan ? (
                              <line
                                x1={laneX(row.bridgeSpan.fromLane)}
                                y1={bridgeY}
                                x2={laneX(row.bridgeSpan.toLane)}
                                y2={bridgeY}
                                stroke="currentColor"
                                strokeWidth={2}
                                className="text-border"
                              />
                            ) : null}

                            {row.activeLanes.map((segment) => {
                              const x = laneX(segment.laneIndex);
                              const isMergeChild =
                                row.bridgeSpan?.kind === "merge" && segment.laneIndex > 0;
                              const y1 = segment.top ? 0 : isMergeChild ? bridgeY : NODE_CENTER_Y;
                              const y2 = segment.bottom ? ROW_SVG_HEIGHT : NODE_CENTER_Y;
                              return (
                                <line
                                  key={segment.laneIndex}
                                  x1={x}
                                  y1={y1}
                                  x2={x}
                                  y2={y2}
                                  stroke="currentColor"
                                  strokeWidth={2}
                                  className={LANE_STROKE_CLASS[segment.tone]}
                                />
                              );
                            })}

                            <circle
                              cx={nodeX}
                              cy={NODE_CENTER_Y}
                              r={row.marker === "hollow" && row.laneIndex === 0 ? 4 : 5}
                              stroke="currentColor"
                              strokeWidth={2}
                              fill={row.marker === "filled" ? "currentColor" : "var(--background)"}
                              className={
                                row.marker === "warning"
                                  ? "text-warning"
                                  : row.marker === "pruned"
                                    ? "text-muted-foreground"
                                    : LANE_STROKE_CLASS[row.tone]
                              }
                            />
                          </svg>

                          {row.node.branchId ? (
                            <button
                              type="button"
                              onClick={() => setRequestedBranchId(row.node.branchId ?? null)}
                              className={cn(ROW_CONTENT, "cursor-pointer text-left")}
                            >
                              {content}
                            </button>
                          ) : threadId ? (
                            <Link
                              to="/$environmentId/$threadId"
                              params={{ environmentId, threadId }}
                              className={cn(ROW_CONTENT, "hover:underline")}
                            >
                              {content}
                            </Link>
                          ) : (
                            <div className={ROW_CONTENT}>{content}</div>
                          )}

                          {gate?.kind === "claims" && defaultFindingId ? (
                            <Button
                              size="xs"
                              variant="warning-outline"
                              render={
                                projectId ? (
                                  <Link
                                    to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                                    params={{
                                      environmentId,
                                      projectId,
                                      findingId: defaultFindingId,
                                    }}
                                  />
                                ) : (
                                  <Link
                                    to="/research/$researchProjectId/gates/$findingId"
                                    params={{
                                      researchProjectId: snapshot.project.id,
                                      findingId: defaultFindingId,
                                    }}
                                  />
                                )
                              }
                            >
                              <T>Review gate</T>
                            </Button>
                          ) : gate ? (
                            <Button
                              size="xs"
                              variant="warning-outline"
                              render={
                                <Link
                                  to="/research/env/$environmentId/projects/$projectId"
                                  params={{ environmentId, projectId: snapshot.project.projectId }}
                                />
                              }
                            >
                              <T>Answer</T>
                            </Button>
                          ) : row.node.status === "waiting-question" ? (
                            <span className="shrink-0 font-mono text-xs text-warning-foreground">
                              <T>waiting</T>
                            </span>
                          ) : row.node.verdict ? (
                            <span
                              className={cn(
                                "shrink-0 font-mono text-xs tabular-nums",
                                row.node.verdict.includes("keep")
                                  ? "text-success-foreground"
                                  : row.node.verdict.includes("crash") ||
                                      row.node.verdict.includes("fail")
                                    ? "text-destructive-foreground"
                                    : "text-muted-foreground",
                              )}
                            >
                              {row.node.verdict}
                            </span>
                          ) : null}

                          <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums max-sm:hidden">
                            {formatShortRelativeAge(
                              row.node.endedAt ?? row.node.startedAt,
                              referenceMs,
                            ) || "-"}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )
            ) : mode === "list" ? (
              <div className="rounded-xl border border-border bg-card p-3">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <T>Node</T>
                      </TableHead>
                      <TableHead>
                        <T>Branch</T>
                      </TableHead>
                      <TableHead>
                        <T>Status</T>
                      </TableHead>
                      <TableHead className="text-right">
                        <T>Verdict</T>
                      </TableHead>
                      <TableHead className="text-right">
                        <T>Age</T>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => {
                      const branch = snapshot.branches.find(
                        (candidate) => candidate.id === row.node.branchId,
                      );
                      const node = (
                        <>
                          <span className="block font-medium text-foreground">
                            {row.node.title}
                          </span>
                          {row.node.summary ? (
                            <span className="block text-muted-foreground">{row.node.summary}</span>
                          ) : null}
                        </>
                      );
                      return (
                        <TableRow
                          key={row.node.id}
                          data-state={
                            branch && branch.id === selectedBranch?.id ? "selected" : undefined
                          }
                          onClick={() => {
                            if (branch) setRequestedBranchId(branch.id);
                          }}
                        >
                          <TableCell className="whitespace-normal">
                            {branch ? (
                              <button
                                type="button"
                                aria-pressed={branch.id === selectedBranch?.id}
                                className="w-full cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                {node}
                              </button>
                            ) : (
                              node
                            )}
                          </TableCell>
                          <TableCell>
                            {branch ? `${branch.label} · ${branch.title}` : "main"}
                          </TableCell>
                          <TableCell>
                            <Badge size="sm" variant={nodeStatusBadgeVariant(row.node.status)}>
                              {m(NODE_STATUS_LABELS[row.node.status])}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <span className="font-mono tabular-nums">
                              {row.node.verdict ?? "-"}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            <span className="text-muted-foreground tabular-nums">
                              {formatShortRelativeAge(
                                row.node.endedAt ?? row.node.startedAt,
                                referenceMs,
                              ) || "-"}
                            </span>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <WorkflowYamlPanel
                environmentId={environmentId}
                snapshot={snapshot}
                canOperate={canOperate && !isDormantResearchProject(snapshot.project)}
              />
            )}
          </div>

          {selectedBranch && selectedBranchStats ? (
            <aside
              aria-label={gt`Selected branch details`}
              className="w-full shrink-0 lg:sticky lg:top-4 lg:w-80"
            >
              <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-2 text-sm">
                <div className="flex items-center gap-2.5 px-2.5 py-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      LINEAGE_LANE_BG[selectedBranchLane?.tone ?? "info"],
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {selectedBranch.label} · {selectedBranch.title}
                  </span>
                  <Badge size="sm" variant={branchStatusBadgeVariant(selectedBranch.status)}>
                    {m(BRANCH_STATUS_LABELS[selectedBranch.status])}
                  </Badge>
                </div>

                <div
                  aria-label={gt`Scale ladder rungs`}
                  className="grid grid-cols-3 gap-1.5 px-2.5 pt-1 pb-2 text-center text-xs"
                >
                  {selectedBranchStats.rungs.map((item) => (
                    <div
                      key={item.rung}
                      className={cn(
                        "rounded-md bg-secondary px-2 py-1.5 font-medium",
                        item.state === "passed" && "text-success-foreground",
                        item.state === "active" && "text-info-foreground",
                        item.state === "pruned" && "text-destructive-foreground line-through",
                        item.state === "pending" && "text-muted-foreground",
                      )}
                    >
                      {m(SCALE_RUNG_LABELS[item.rung])}
                    </div>
                  ))}
                </div>

                <dl className="m-0 flex flex-col gap-1 px-2.5 py-1 text-xs">
                  <div className="flex items-center justify-between gap-2 py-1">
                    <dt className="text-muted-foreground">
                      <T>Best</T>
                    </dt>
                    <dd className="m-0 font-mono text-foreground tabular-nums">
                      {formatMetricCompact(
                        selectedBranchStats.bestMetric,
                        selectedBranchStats.metricName ?? undefined,
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-1">
                    <dt className="text-muted-foreground">
                      <T>Runs</T>
                    </dt>
                    <dd className="m-0 text-right text-foreground tabular-nums">
                      <T>
                        <Var>{selectedBranchStats.totalRuns}</Var> ·{" "}
                        <Var>{selectedBranchStats.keptRuns}</Var> kept ·{" "}
                        <Var>{selectedBranchStats.discardedRuns}</Var> discarded ·{" "}
                        <Var>{selectedBranchStats.crashedRuns}</Var> crashed
                      </T>
                    </dd>
                  </div>
                  {selectedBranchStats.deltaVsBaseline !== null ? (
                    <div className="flex items-center justify-between gap-2 py-1">
                      <dt className="text-muted-foreground">
                        <T>vs. baseline</T>
                      </dt>
                      <dd className="m-0 font-mono text-foreground tabular-nums">
                        {formatMetricDelta(
                          selectedBranchStats.deltaVsBaseline,
                          selectedBranchStats.metricName ?? undefined,
                        )}
                      </dd>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 py-1">
                    <dt className="text-muted-foreground">
                      <T>Budget</T>
                    </dt>
                    <dd className="m-0 text-foreground tabular-nums">
                      {snapshot.project.uncappedCompute ? (
                        <T>
                          <Var>{selectedBranch.spentGpuHours.toFixed(1)}</Var> GPU-h · uncapped
                        </T>
                      ) : (
                        <T>
                          <Var>{selectedBranch.spentGpuHours.toFixed(1)}</Var> /{" "}
                          <Var>{selectedBranch.budgetGpuHours}</Var> GPU-h
                        </T>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-1">
                    <dt className="text-muted-foreground">
                      <T>Backend</T>
                    </dt>
                    <dd className="m-0 font-mono text-foreground">
                      {selectedBranchStats.backendLabel}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-2 py-1">
                    <dt className="text-muted-foreground">
                      <T>Kill rule</T>
                    </dt>
                    <dd className="m-0 flex flex-wrap items-center justify-between gap-2 text-foreground">
                      {editingRule ? (
                        <form
                          className="flex w-full flex-wrap gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const rule = editingRule.value.trim();
                            if (rule) saveKillRule(selectedBranch.id, rule);
                          }}
                        >
                          <Input
                            aria-label={gt`Kill rule`}
                            value={editingRule.value}
                            maxLength={1000}
                            disabled={mutating}
                            onChange={(event) =>
                              setRuleDraft({
                                branchId: selectedBranch.id,
                                value: event.target.value,
                              })
                            }
                          />
                          <Button
                            type="submit"
                            size="xs"
                            disabled={!canOperate || mutating || !editingRule.value.trim()}
                          >
                            <T>Save</T>
                          </Button>
                          {selectedBranch.killRule ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost-muted"
                              disabled={!canOperate || mutating}
                              onClick={() => saveKillRule(selectedBranch.id, null)}
                            >
                              <T>Reset</T>
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost-muted"
                            disabled={mutating}
                            onClick={() => setRuleDraft(null)}
                          >
                            <T>Cancel</T>
                          </Button>
                        </form>
                      ) : (
                        <>
                          <span className="min-w-0 break-words">
                            {killRule || <T>No kill rule set</T>}
                          </span>
                          {canOperate ? (
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={mutating}
                              onClick={() =>
                                setRuleDraft({ branchId: selectedBranch.id, value: killRule ?? "" })
                              }
                            >
                              <T>Edit kill rule</T>
                            </Button>
                          ) : null}
                        </>
                      )}
                    </dd>
                  </div>
                </dl>

                <Separator className="my-1.5" />

                <div className="flex flex-col gap-1 p-1">
                  {selectedBranch.threadId ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full justify-start"
                      render={
                        <Link
                          to="/$environmentId/$threadId"
                          params={{ environmentId, threadId: selectedBranch.threadId }}
                        />
                      }
                    >
                      <MessageSquareTextIcon aria-hidden="true" />
                      <T>Open thread</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    render={
                      projectId ? (
                        <Link
                          to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                          params={{
                            environmentId,
                            projectId,
                            branchId: selectedBranch.id,
                          }}
                        />
                      ) : (
                        <Link
                          to="/research/$researchProjectId/branches/$branchId"
                          params={{
                            researchProjectId: snapshot.project.id,
                            branchId: selectedBranch.id,
                          }}
                        />
                      )
                    }
                  >
                    <FileTextIcon aria-hidden="true" />
                    <T>Open workspace</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    disabled={!canOperate || mutating || !selectedBranch.spec?.frozenAt}
                    onClick={handleFork}
                  >
                    <GitForkIcon aria-hidden="true" />
                    <T>Fork a branch from here</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost-destructive"
                    className="w-full justify-start"
                    disabled={!canOperate || mutating || selectedBranch.status === "pruned"}
                    onClick={handlePrune}
                  >
                    <MinusCircleIcon aria-hidden="true" />
                    <T>Prune branch</T>
                  </Button>
                </div>
              </div>
            </aside>
          ) : null}
        </div>
      </WorkspacePageContainer>
    </div>
  );
}

export function LineageView({
  environmentId: explicitEnvId,
  projectId,
  researchProjectId,
}: LineageViewProps) {
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvId);
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    researchProjectId ??
    (projectId ? projectsResource.byT3ProjectId.get(projectId)?.id : null) ??
    null;
  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!environmentId) {
    return <ResearchStatePanel status="disconnected" subject="branch lineage" />;
  }

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="branch lineage"
      />
    );
  }

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
        subject="branch lineage"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}
      <LineageBody
        key={JSON.stringify([environmentId, snapshotResource.data.project.id])}
        environmentId={environmentId}
        projectId={projectId}
        snapshot={snapshotResource.data}
      />
    </div>
  );
}
