import type { EnvironmentId, ProjectId, ResearchProjectId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { RefreshCwIcon, ShieldCheckIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  refreshResearchReport,
  useResearchProjects,
  useResearchReportHtml,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

interface ReportViewProps {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly researchProjectId?: ResearchProjectId;
}

export function ReportView({
  environmentId: explicitEnvId,
  projectId,
  researchProjectId,
}: ReportViewProps) {
  const gt = useGT();
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvId);
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    researchProjectId ??
    (projectId ? projectsResource.byT3ProjectId.get(projectId)?.id : null) ??
    null;

  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);
  const reportResource = useResearchReportHtml(environmentId, resolvedResearchId);

  if (!environmentId) {
    return <ResearchStatePanel status="disconnected" subject="HTML report" />;
  }

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="HTML report"
      />
    );
  }

  if (!resolvedResearchId) {
    return <ResearchStatePanel status="missing" subject="HTML report" />;
  }

  const projectTitle = snapshotResource.data?.project.title ?? resolvedResearchId;
  const runCount = snapshotResource.data?.runs.length ?? 0;

  if (reportResource.data === null) {
    return (
      <ResearchStatePanel
        status={reportResource.status === "ready" ? "error" : reportResource.status}
        error={reportResource.error}
        subject="HTML report"
        onRetry={() => refreshResearchReport(environmentId, resolvedResearchId)}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {reportResource.stale ? (
        <ResearchStaleBanner
          status={reportResource.status}
          onRetry={() => refreshResearchReport(environmentId, resolvedResearchId)}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <ShieldCheckIcon aria-hidden="true" className="size-4 text-success" />
          <span>
            <T>
              Sandboxed HTML report generated from <Var>{runCount}</Var> ledger runs
            </T>
          </span>
          <Badge size="sm" variant="outline">
            <T>scripts disabled</T>
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => refreshResearchReport(environmentId, resolvedResearchId)}
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Refresh report</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            render={
              projectId ? (
                <Link
                  to="/research/env/$environmentId/projects/$projectId"
                  params={{ environmentId, projectId }}
                />
              ) : (
                <Link
                  to="/research/$researchProjectId"
                  params={{ researchProjectId: resolvedResearchId }}
                />
              )
            }
          >
            <T>Back to overview</T>
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 bg-background p-3 sm:p-4">
        <iframe
          title={gt("Research report for {title}", { title: projectTitle })}
          srcDoc={reportResource.data}
          sandbox=""
          className="h-full w-full rounded-xl border border-border bg-card"
        />
      </div>
    </div>
  );
}
