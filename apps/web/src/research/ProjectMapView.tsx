import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ResearchProjectId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ArrowUpIcon, ChevronRightIcon, MessageSquareTextIcon } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadShellsForProjectRefs } from "~/state/entities";

import type { ResearchWorkspaceSnapshot } from "./client";
import { DecisionQuestionCard } from "./DecisionQuestionCard";
import {
  buildResearchMap,
  mapEdgeBezierPath,
  resolveSelectedMapNodeId,
  type MapFilterMode,
  type MapVisualTone,
  type ResearchMapNode,
} from "./map.logic";
import { isDormantResearchProject } from "./overview.logic";
import { formatShortRelativeAge } from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  getResearchClient,
  reportMutationError,
  useResearchProjects,
  useResearchSnapshot,
} from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

interface ProjectMapViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly explicitResearchProjectId?: ResearchProjectId;
}

const TONE_SVG_CLASS: Record<MapVisualTone, string> = {
  supported: "text-success",
  running: "text-info",
  waiting: "text-warning",
  rejected: "text-destructive",
  planned: "text-muted-foreground",
  claim: "text-success",
};

const TONE_BADGE_VARIANT: Record<
  MapVisualTone,
  "success" | "info" | "warning" | "error" | "outline"
> = {
  supported: "success",
  running: "info",
  waiting: "warning",
  rejected: "error",
  planned: "outline",
  claim: "success",
};

function ProjectMapBody({
  environmentId,
  projectId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ResearchWorkspaceSnapshot;
}) {
  const gt = useGT();
  const canOperate = useCanOperateResearch(environmentId);
  const client = getResearchClient();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const projectThreads = useThreadShellsForProjectRefs([projectRef]).filter(
    (thread) => thread.archivedAt == null,
  );

  const [filter, setFilter] = useState<MapFilterMode>("all");
  const [requestedNodeId, setRequestedNodeId] = useState<string | null>(null);
  const [proposal, setProposal] = useState("");
  const [sending, setSending] = useState(false);

  const mapModel = buildResearchMap(snapshot, filter);
  const selectedId = resolveSelectedMapNodeId(mapModel.nodes, requestedNodeId);
  const selectedNode: ResearchMapNode | null =
    mapModel.nodes.find((node) => node.id === selectedId) ?? null;

  const nodeById = new Map(mapModel.nodes.map((node) => [node.id, node] as const));
  const selectedGate = selectedNode?.gateId
    ? (snapshot.gates.find((gate) => gate.id === selectedNode.gateId) ?? null)
    : null;
  const selectedBranch = selectedNode?.branchId
    ? (snapshot.branches.find((branch) => branch.id === selectedNode.branchId) ?? null)
    : null;
  const selectedFinding = selectedNode?.findingId
    ? (snapshot.findings.find((finding) => finding.id === selectedNode.findingId) ?? null)
    : null;
  const dormant = isDormantResearchProject(snapshot.project);
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(snapshot.project.updatedAt) || Date.parse(`${nowMinute}:00.000Z`);

  const handleNodeKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = mapModel.nodes[(index + 1) % mapModel.nodes.length];
      if (next) setRequestedNodeId(next.id);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prev = mapModel.nodes[(index - 1 + mapModel.nodes.length) % mapModel.nodes.length];
      if (prev) setRequestedNodeId(prev.id);
    }
  };

  const handleComposerSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = proposal.trim();
    if (!canOperate || !trimmed || sending) return;
    setSending(true);
    const op = dormant
      ? client.activateProject(environmentId, snapshot.project.id, trimmed).then(() => undefined)
      : client.postMessage(snapshot.project.id, trimmed, selectedNode?.branchId, environmentId);
    void op.then(
      () => {
        setProposal("");
        setSending(false);
      },
      (error) => {
        reportMutationError(error);
        setSending(false);
      },
    );
  };

  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 pt-4 pb-8 sm:px-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <section
            aria-labelledby="research-map-heading"
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <h1 id="research-map-heading" className="text-sm font-semibold text-foreground">
                  <T>Research map</T>
                </h1>
                <span className="text-xs text-muted-foreground tabular-nums">
                  <T>
                    <Var>{mapModel.counts.hypotheses}</Var> hypotheses ·{" "}
                    <Var>{mapModel.counts.claimsHold}</Var> claims hold ·{" "}
                    <Var>{mapModel.counts.rejected}</Var> rejected ·{" "}
                    <Var>{mapModel.counts.running}</Var> running
                  </T>
                </span>
              </div>

              <ToggleGroup
                aria-label={gt("Filter map nodes")}
                value={[filter]}
                onValueChange={(next) => {
                  const first = next[0];
                  if (first === "all" || first === "open" || first === "claims") {
                    setFilter(first);
                  }
                }}
              >
                <Toggle value="all">
                  <T>All</T>
                </Toggle>
                <Toggle value="open">
                  <T>Open</T>
                </Toggle>
                <Toggle value="claims">
                  <T>Claims</T>
                </Toggle>
              </ToggleGroup>
            </div>

            <div className="overflow-x-auto bg-background/60 p-4">
              <svg
                viewBox={`0 0 ${mapModel.width} ${mapModel.height}`}
                className="block min-w-[680px] w-full"
                role="group"
                aria-label={gt("Research hypothesis and evidence map")}
              >
                {mapModel.edges.map((edge) => {
                  const from = nodeById.get(edge.fromId);
                  const to = nodeById.get(edge.toId);
                  if (!from || !to) return null;
                  return (
                    <path
                      key={edge.id}
                      d={mapEdgeBezierPath(from, to)}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.75}
                      strokeDasharray={edge.dashed ? "5 5" : undefined}
                      className={cn(TONE_SVG_CLASS[edge.tone], "opacity-75")}
                    />
                  );
                })}

                {mapModel.nodes.map((node, index) => {
                  const isSelected = node.id === selectedNode?.id;
                  const shortLabel =
                    node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label;
                  const shortSub =
                    node.subtitle.length > 32 ? `${node.subtitle.slice(0, 31)}…` : node.subtitle;

                  return (
                    <g
                      key={node.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      aria-label={`${node.label} (${node.statusText})`}
                      className="cursor-pointer outline-none"
                      onClick={() => setRequestedNodeId(node.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setRequestedNodeId(node.id);
                          return;
                        }
                        handleNodeKeyDown(event, index);
                      }}
                    >
                      {isSelected || node.tone === "waiting" ? (
                        <circle
                          cx={node.x}
                          cy={node.y}
                          r={isSelected ? 14 : 12}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.5}
                          className={cn(TONE_SVG_CLASS[node.tone], "opacity-50")}
                        />
                      ) : null}

                      {node.kind === "claim" ? (
                        <polygon
                          points={`${node.x},${node.y - 8} ${node.x + 8},${node.y} ${node.x},${node.y + 8} ${node.x - 8},${node.y}`}
                          fill="currentColor"
                          className={TONE_SVG_CLASS[node.tone]}
                        />
                      ) : (
                        <circle
                          cx={node.x}
                          cy={node.y}
                          r={node.kind === "question" ? 7 : 5.5}
                          fill={
                            node.tone === "planned" || node.tone === "rejected"
                              ? "var(--background)"
                              : "currentColor"
                          }
                          stroke="currentColor"
                          strokeWidth={2}
                          strokeDasharray={
                            node.tone === "planned" || node.tone === "rejected" ? "3 2" : undefined
                          }
                          className={
                            node.kind === "question" ? "text-foreground" : TONE_SVG_CLASS[node.tone]
                          }
                        />
                      )}

                      <text
                        x={node.x}
                        y={node.y - 16}
                        textAnchor="middle"
                        fontSize="11.5"
                        fontWeight={isSelected ? "600" : "500"}
                        fill="currentColor"
                        className="text-foreground"
                      >
                        {shortLabel}
                      </text>
                      <text
                        x={node.x}
                        y={node.y + 22}
                        textAnchor="middle"
                        fontSize="10"
                        fill="currentColor"
                        className={
                          node.tone === "waiting"
                            ? "text-warning-foreground"
                            : node.tone === "rejected"
                              ? "text-destructive-foreground"
                              : "text-muted-foreground"
                        }
                      >
                        {shortSub}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                  <T>supported</T>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2 rounded-full bg-info" />
                  <T>running</T>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
                  <T>waiting</T>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full border border-dashed border-destructive"
                  />
                  <T>rejected</T>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full border border-dashed border-muted-foreground"
                  />
                  <T>planned</T>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2 rotate-45 bg-success" />
                  <T>claim</T>
                </span>
              </div>
              <span>
                <T>Click a node to steer it</T>
              </span>
            </div>
          </section>

          <form
            onSubmit={handleComposerSubmit}
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5"
          >
            <Label htmlFor="map-composer-input" className="sr-only">
              <T>Ask about project or propose a hypothesis</T>
            </Label>
            <input
              id="map-composer-input"
              type="text"
              value={proposal}
              onChange={(event) => setProposal(event.target.value)}
              disabled={!canOperate || sending}
              placeholder={
                dormant
                  ? gt("Enter your research question to start research…")
                  : gt("Ask about {project}, or propose a hypothesis to test", {
                      project: snapshot.project.title,
                    })
              }
              className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                {selectedNode ? (
                  <Badge size="sm" variant="secondary">
                    {selectedNode.label.slice(0, 40)}
                  </Badge>
                ) : null}
                <span>
                  <T>Proposals post guidance to the selected branch or project.</T>
                </span>
              </div>
              <Button
                type="submit"
                size="icon-sm-pill"
                variant="default"
                aria-label={gt("Send message")}
                disabled={!canOperate || sending || proposal.trim().length === 0}
              >
                <ArrowUpIcon aria-hidden="true" />
              </Button>
            </div>
          </form>
        </div>

        <aside
          aria-label={gt("Selected node inspector and project threads")}
          className="flex w-full shrink-0 flex-col gap-4 lg:sticky lg:top-4 lg:w-80"
        >
          {selectedNode ? (
            <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium capitalize text-muted-foreground">
                  {selectedNode.kind}
                </span>
                <Badge size="sm" variant={TONE_BADGE_VARIANT[selectedNode.tone]}>
                  {selectedNode.statusText}
                </Badge>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">{selectedNode.label}</h2>
                {selectedNode.subtitle ? (
                  <p className="mt-1 text-xs text-muted-foreground">{selectedNode.subtitle}</p>
                ) : null}
              </div>

              {selectedNode.linkedRunIds.length > 0 ? (
                <div className="text-xs text-muted-foreground tabular-nums">
                  <T>
                    Linked runs: <Var>{selectedNode.linkedRunIds.length}</Var>
                  </T>
                </div>
              ) : null}

              {selectedGate ? (
                <DecisionQuestionCard
                  key={selectedGate.id}
                  gate={selectedGate}
                  environmentId={environmentId}
                  compact
                  onAnswer={async (optionIds, note) => {
                    await client.answerGate(selectedGate.id, optionIds, note, environmentId);
                  }}
                  onSkip={async () => {
                    await client.skipGate(selectedGate.id, environmentId);
                  }}
                />
              ) : null}

              {selectedFinding ? (
                <Button
                  size="sm"
                  variant="outline"
                  render={
                    <Link
                      to="/research/env/$environmentId/projects/$projectId/gates/$findingId"
                      params={{ environmentId, projectId, findingId: selectedFinding.id }}
                    />
                  }
                >
                  <T>Open gate review</T>
                </Button>
              ) : null}

              {selectedBranch?.threadId ? (
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: selectedBranch.threadId }}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent/50"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <MessageSquareTextIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">{selectedBranch.title}</span>
                  </span>
                  <ChevronRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Link>
              ) : selectedBranch ? (
                <Button
                  size="sm"
                  variant="outline"
                  render={
                    <Link
                      to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                      params={{ environmentId, projectId, branchId: selectedBranch.id }}
                    />
                  }
                >
                  <T>Open branch workspace</T>
                </Button>
              ) : null}
            </section>
          ) : null}

          <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2 text-xs">
              <h2 className="font-medium text-muted-foreground">
                <T>Threads in this project</T>
              </h2>
              <span className="text-muted-foreground tabular-nums">{projectThreads.length}</span>
            </div>

            {projectThreads.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                <T>No threads in this project yet.</T>
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {projectThreads.slice(0, 8).map((thread) => (
                  <Link
                    key={thread.id}
                    to="/$environmentId/$threadId"
                    params={{ environmentId: thread.environmentId, threadId: thread.id }}
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors hover:bg-accent/50"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {thread.title}
                    </span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatShortRelativeAge(thread.updatedAt, referenceMs)}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

export function ProjectMapView({
  environmentId,
  projectId,
  explicitResearchProjectId,
}: ProjectMapViewProps) {
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    explicitResearchProjectId ?? projectsResource.byT3ProjectId.get(projectId)?.id ?? null;
  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="research map"
      />
    );
  }

  if (!snapshotResource.data) {
    return (
      <ResearchStatePanel
        status={snapshotResource.status === "ready" ? "missing" : snapshotResource.status}
        error={snapshotResource.error}
        subject="research map"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {snapshotResource.stale ? <ResearchStaleBanner status={snapshotResource.status} /> : null}
      <ProjectMapBody
        environmentId={environmentId}
        projectId={projectId}
        snapshot={snapshotResource.data}
      />
    </div>
  );
}
