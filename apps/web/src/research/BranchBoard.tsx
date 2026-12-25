import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ResearchActivity,
  ResearchProject,
  ResearchProjectId,
} from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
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

import { branchBoardRows } from "./branchBoard.logic";
import {
  BRANCH_STATUS_LABELS,
  INTEGRITY_VERDICT_LABELS,
  NODE_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  runVerdictLabel,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { useResearchSnapshot } from "./researchStore";

export function BranchBoard({
  environmentId,
  projects,
  agents,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly ResearchProject[];
  readonly agents: ResearchActivity["agents"];
}) {
  const gt = useGT();
  const firstBranch = agents?.find((agent) => agent.branchId);
  const [selected, setSelected] = useState<ResearchProjectId | null>(
    firstBranch?.researchProjectId ?? projects[0]?.id ?? null,
  );
  const [open, setOpen] = useState(!!firstBranch);
  const project = projects.find((p) => p.id === selected) ?? projects[0];
  const resource = useResearchSnapshot(environmentId, open && project ? project.id : null);
  if (!project) return null;
  const { projectId } = project;
  const rows = resource.data ? branchBoardRows(resource.data, agents) : [];
  return (
    <section
      aria-labelledby="branch-board-heading"
      className="rounded-xl border border-border bg-card text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <h2 id="branch-board-heading">
          <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? (
              <ChevronDownIcon aria-hidden="true" />
            ) : (
              <ChevronRightIcon aria-hidden="true" />
            )}
            <T>Branch board</T>
          </Button>
        </h2>
        {projects.length > 1 ? (
          <div className="min-w-0 max-w-60">
            <Select<ResearchProjectId>
              value={project.id}
              onValueChange={(id) => {
                if (id) {
                  setSelected(id);
                  setOpen(true);
                }
              }}
            >
              <SelectTrigger size="compact" aria-label={gt`Branch board project`}>
                <SelectValue>{project.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : (
          <Link
            className="truncate text-muted-foreground hover:underline"
            to="/research/env/$environmentId/projects/$projectId"
            params={{ environmentId, projectId }}
          >
            {project.title}
          </Link>
        )}
      </div>
      {open ? (
        !resource.data ? (
          <ResearchStatePanel
            status={resource.status === "ready" ? "missing" : resource.status}
            error={resource.error}
          />
        ) : (
          <>
            {resource.stale ? <ResearchStaleBanner status={resource.status} /> : null}
            {!rows.length ? (
              <p className="border-t border-border p-4 text-muted-foreground">
                <T>No experiment branches yet.</T>
              </p>
            ) : (
              <div className="grid max-h-96 divide-y divide-border overflow-y-auto border-t border-border @[44rem]:grid-cols-3 @[44rem]:divide-x @[44rem]:divide-y-0">
                {(["waiting", "running", "finished"] as const).map((group) => {
                  const lane = rows.filter((row) => row.group === group);
                  return (
                    <section key={group} className="min-w-0">
                      <h3 className="sticky top-0 flex items-center justify-between bg-card px-3 py-2 font-medium">
                        {group === "waiting" ? (
                          <T>Waiting</T>
                        ) : group === "running" ? (
                          <T>Running</T>
                        ) : (
                          <T>Finished</T>
                        )}
                        <span className="text-muted-foreground tabular-nums">{lane.length}</span>
                      </h3>
                      <ul className="divide-y divide-border/60 px-3">
                        {lane.map((row) => (
                          <BranchCard
                            key={row.branch.id}
                            row={row}
                            environmentId={environmentId}
                            projectId={projectId}
                          />
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )
      ) : null}
    </section>
  );
}

function BranchCard({
  row,
  environmentId,
  projectId,
}: {
  readonly row: ReturnType<typeof branchBoardRows>[number];
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const m = useMessages();
  const { branch, node, threadId, model, group, run, gate, step, nonFinite, score } = row;
  return (
    <li className="flex flex-col gap-1.5 pt-1.5 pb-3">
      <Link
        to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
        params={{ environmentId, projectId, branchId: branch.id }}
        className="truncate font-semibold hover:underline"
        title={branch.title}
      >
        {branch.label} · {branch.title}
      </Link>
      {node?.direction ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer font-medium">
            {node.direction.source === "model" ? (
              <T>Director assignment</T>
            ) : (
              <T>Fallback assignment</T>
            )}
          </summary>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{node.direction.brief}</p>
          {node.direction.evidenceRunIds.map((id) => (
            <Link
              key={id}
              to="/research/env/$environmentId/projects/$projectId/experiments"
              params={{ environmentId, projectId }}
              hash={`run-${id}`}
              className="block truncate underline"
            >
              {id}
            </Link>
          ))}
        </details>
      ) : null}
      {gate ? (
        <Link
          to="/research/env/$environmentId/projects/$projectId"
          params={{ environmentId, projectId }}
          className="line-clamp-2 text-warning-foreground hover:underline"
        >
          {gate.title}
        </Link>
      ) : branch.paused ||
        node?.status === "waiting-gate" ||
        node?.status === "waiting-question" ? (
        <span className="text-warning-foreground">
          {branch.paused ? <T>Paused</T> : node && m(NODE_STATUS_LABELS[node.status])}
        </span>
      ) : group === "finished" ? (
        <div>
          <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
            {m(BRANCH_STATUS_LABELS[branch.status])}
          </Badge>
        </div>
      ) : null}
      {run ? (
        <Link
          to="/research/env/$environmentId/projects/$projectId/experiments"
          params={{ environmentId, projectId }}
          hash={`run-${run.id}`}
          className="flex flex-wrap gap-x-2 text-muted-foreground tabular-nums hover:underline"
        >
          <span>
            #{run.number} · {runVerdictLabel(run, m)}
          </span>
          {nonFinite ? (
            <span className="text-warning-foreground">
              <T>Non-finite metric</T>
            </span>
          ) : null}
          {step !== undefined ? (
            <span>
              <T>Step</T> {step}
            </span>
          ) : null}
          {score !== undefined && branch.spec ? (
            <span className="wrap-anywhere font-mono">
              {branch.spec.metric} {formatMetricCompact(score, branch.spec.metric)}
            </span>
          ) : null}
          {run.status === "finished" ? (
            <span>{m(INTEGRITY_VERDICT_LABELS[run.integrity])}</span>
          ) : null}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="truncate text-muted-foreground">
          {[node?.agent, model].filter(Boolean).join(" · ")}
        </span>
        {threadId ? (
          <Link
            to="/$environmentId/$threadId"
            params={{ environmentId, threadId }}
            className="shrink-0 font-medium underline underline-offset-4"
          >
            <T>Open in chat</T>
          </Link>
        ) : null}
      </div>
    </li>
  );
}
