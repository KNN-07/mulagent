import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResearchProjectId } from "@t3tools/contracts/research";
import { part, plural, T, useGT } from "gt-react";
import { DownloadIcon, LibraryIcon, RefreshCwIcon, ShieldCheckIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";

import { useState } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";

import { LiteraturePanel } from "./LiteraturePanel";
import { ResearchBundleAction } from "./ResearchBundleAction";
import { OverleafSync } from "./OverleafSync";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { researchManuscript, renderReport } from "@t3tools/research-report";
import {
  downloadResearchFile,
  offlineReport,
  reportFrameSource,
  researchEvidence,
} from "./reportExport";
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
  const appearance = useRenderedAppearance();
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvId);
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    researchProjectId ??
    (projectId ? projectsResource.byT3ProjectId.get(projectId)?.id : null) ??
    null;

  const snapshotResource = useResearchSnapshot(environmentId, resolvedResearchId);
  const reportResource = useResearchReportHtml(environmentId, resolvedResearchId);

  const [showHistory, setShowHistory] = useState<{ id: string; show: boolean } | null>(null);
  const project = snapshotResource.data?.project;
  const key = `${environmentId}:${resolvedResearchId}`;
  const historical =
    project?.hasImportedEvidence && (showHistory?.id === key ? showHistory.show : !project.goal);
  const imported = useResearchSnapshot(environmentId, historical ? resolvedResearchId : null, true);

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

  const current = historical ? imported : snapshotResource;
  const projectTitle = current.data?.project.title ?? resolvedResearchId;
  const runCount = current.data?.runs.length ?? 0;
  const resource = historical ? imported : reportResource;
  const html =
    historical && imported.data
      ? renderReport(imported.data, imported.data.metrics, {
          runSpecHashes: new Map(
            imported.data.runs.flatMap((run) =>
              run.specHash ? [[run.id, run.specHash] as const] : [],
            ),
          ),
        })
      : historical
        ? null
        : reportResource.data;
  const evidence = current.status === "ready" ? current.data : null;
  if (html === null) {
    return (
      <ResearchStatePanel
        status={resource.status === "ready" ? "error" : resource.status}
        error={resource.error}
        subject="HTML report"
        onRetry={() =>
          historical
            ? setShowHistory({ id: key, show: false })
            : refreshResearchReport(environmentId, resolvedResearchId)
        }
      />
    );
  }

  // A report without a revision comes from an older server, which says nothing about its age.
  const outdated =
    !historical &&
    !reportResource.stale &&
    reportResource.snapshotRevision !== undefined &&
    snapshotResource.data?.revision !== undefined &&
    snapshotResource.data.revision > reportResource.snapshotRevision;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {!historical && reportResource.stale ? (
        <ResearchStaleBanner
          status={reportResource.status}
          onRetry={() => refreshResearchReport(environmentId, resolvedResearchId)}
        />
      ) : null}

      {outdated ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/40 py-1.5 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start) text-xs text-muted-foreground"
        >
          <span>
            <T>Newer project activity has landed since this report was rendered.</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => refreshResearchReport(environmentId, resolvedResearchId)}
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Refresh report</T>
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start) text-xs">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <ShieldCheckIcon aria-hidden="true" className="size-4 text-success" />
          <span className="max-sm:sr-only">
            {gt`Sandboxed HTML report generated from ${plural({ count: runCount }, { one: part`${{ count: runCount }} ledger run`, other: part`${{ count: runCount }} ledger runs` })}`}
          </span>
          <Badge size="sm" variant="outline">
            <T>scripts disabled</T>
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LiteraturePanel
            key={`literature:${key}`}
            environmentId={environmentId}
            savedPapers={current.data?.literature ?? []}
            trigger={
              <Button size="xs" variant="outline">
                <LibraryIcon aria-hidden="true" />
                <T>Literature</T>
              </Button>
            }
          />
          {project?.hasImportedEvidence ? (
            <Button
              size="xs"
              variant={historical ? "default" : "outline"}
              aria-pressed={!!historical}
              onClick={() => setShowHistory({ id: key, show: !historical })}
            >
              <T>Imported evidence</T>
            </Button>
          ) : null}
          {historical === !project?.goal || !project?.hasImportedEvidence ? (
            <ResearchBundleAction
              key={key}
              environmentId={environmentId}
              researchProjectId={resolvedResearchId}
            />
          ) : null}
          {!historical ? (
            <>
              <OverleafSync
                key={`${environmentId}:${resolvedResearchId}`}
                environmentId={environmentId}
                researchProjectId={resolvedResearchId}
              />
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => refreshResearchReport(environmentId, resolvedResearchId)}
              >
                <RefreshCwIcon aria-hidden="true" />
                <T>Refresh report</T>
              </Button>
            </>
          ) : null}
          <Popover>
            <PopoverTrigger render={<Button size="xs" variant="outline" />}>
              <DownloadIcon aria-hidden="true" />
              <T>Download</T>
            </PopoverTrigger>
            <PopoverPopup align="end" width="md">
              <div className="flex flex-col gap-3 text-xs">
                <PopoverTitle>
                  <T>Download research</T>
                </PopoverTitle>
                <p>
                  <T>
                    HTML saves the displayed report. JSON includes current plans, all runs, metrics,
                    sources and approved findings.
                  </T>
                </p>
                <p>
                  <T>
                    LaTeX starts a paper with approved findings, evidence tables and references.
                  </T>
                </p>
                <p className="text-muted-foreground">
                  <T>
                    Chats, commands and raw logs are excluded. Review project text before sharing.
                  </T>
                </p>
                <div className="grid gap-2">
                  <PopoverClose
                    render={<Button size="sm" variant="outline" />}
                    onClick={() => downloadResearchFile(projectTitle, "html", offlineReport(html))}
                  >
                    <T>Report (.html)</T>
                  </PopoverClose>
                  <PopoverClose
                    render={<Button size="sm" variant="outline" />}
                    disabled={!evidence}
                    onClick={() => {
                      if (!evidence) return;
                      const bundle = researchEvidence(evidence, new Date().toISOString());
                      downloadResearchFile(projectTitle, "json", JSON.stringify(bundle, null, 2));
                    }}
                  >
                    <T>Evidence (.json)</T>
                  </PopoverClose>
                  <PopoverClose
                    render={<Button size="sm" variant="outline" />}
                    disabled={!evidence}
                    onClick={() => {
                      if (evidence)
                        downloadResearchFile(projectTitle, "tex", researchManuscript(evidence));
                    }}
                  >
                    <T>Manuscript (.tex)</T>
                  </PopoverClose>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      </div>

      {historical ? (
        <p className="px-4 pt-3 text-xs text-muted-foreground">
          <T>
            The imported code is on the research-import branch. Inspect it before switching
            branches.
          </T>
        </p>
      ) : null}
      <div className="min-h-0 flex-1 bg-background py-4 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start)">
        <iframe
          title={gt`Research report for ${{ title: projectTitle }}`}
          srcDoc={reportFrameSource(html, appearance)}
          sandbox=""
          className="h-full w-full rounded-xl border border-border bg-card"
        />
      </div>
    </div>
  );
}
