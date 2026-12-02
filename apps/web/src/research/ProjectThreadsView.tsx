import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MessageSquareTextIcon, PlusIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useProject, useThreadShellsForProjectRefs } from "~/state/entities";

import { formatShortRelativeAge, resolveResearchThreadSubtitle } from "./researchPresentation";
import { collectVisibleThreadIdsForEnvironment, useResearchActivity } from "./researchStore";

interface ProjectThreadsViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function ProjectThreadsView({ environmentId, projectId }: ProjectThreadsViewProps) {
  const gt = useGT();
  const m = useMessages();
  const handleNewThread = useNewThreadHandler();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const allThreads = useThreadShellsForProjectRefs([projectRef]);
  const visibleThreads = [...allThreads]
    .filter((thread) => thread.archivedAt == null)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  const threadIds = collectVisibleThreadIdsForEnvironment(visibleThreads, environmentId);
  const activityResource = useResearchActivity(environmentId, { threadIds, includeWorked: true });
  const activityByThreadId = new Map(
    (activityResource.data?.threads ?? []).map((entry) => [entry.threadId, entry] as const),
  );
  const nowMinute = useNowMinute();
  const referenceMs = visibleThreads[0]
    ? Date.parse(visibleThreads[0].updatedAt)
    : Date.parse(`${nowMinute}:00.000Z`);

  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pt-4 pb-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-foreground">
              <T>Threads</T>
            </h1>
            <p className="text-xs text-muted-foreground">
              {project
                ? gt("All non-archived conversations in {project}.", {
                    project: project.title,
                  })
                : gt("All non-archived conversations in this project.")}
            </p>
          </div>
          <Button
            size="sm"
            variant="default"
            onClick={() => {
              void handleNewThread(projectRef);
            }}
          >
            <PlusIcon aria-hidden="true" />
            <T>New thread</T>
          </Button>
        </div>

        {visibleThreads.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card p-8 text-center">
            <MessageSquareTextIcon aria-hidden="true" className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">
              <T>No threads in this project yet</T>
            </p>
            <p className="text-xs text-muted-foreground">
              <T>Start a thread to run experiments, inspect code, or work with an agent.</T>
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void handleNewThread(projectRef);
              }}
            >
              <PlusIcon aria-hidden="true" />
              <T>Start a thread</T>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
            {visibleThreads.map((thread) => {
              const activity = activityByThreadId.get(thread.id);
              const subtitle = resolveResearchThreadSubtitle(activity, m);
              const workStart = Date.parse(activity?.workStartedAt ?? "");
              const workEnd = activity?.workEndedAt
                ? Date.parse(activity.workEndedAt)
                : activity?.status === "running"
                  ? Date.parse(`${nowMinute}:00.000Z`)
                  : workStart;
              return (
                <Link
                  key={thread.id}
                  to="/$environmentId/$threadId"
                  params={{ environmentId: thread.environmentId, threadId: thread.id }}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-accent/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-foreground">{thread.title}</span>
                      {thread.branch ? (
                        <Badge size="sm" variant="outline">
                          {thread.branch}
                        </Badge>
                      ) : null}
                    </div>
                    {subtitle ? (
                      <div
                        className={
                          subtitle.tone === "warning"
                            ? "mt-0.5 truncate text-xs text-warning-foreground"
                            : subtitle.tone === "success"
                              ? "mt-0.5 truncate text-xs text-success-foreground"
                              : subtitle.tone === "info"
                                ? "mt-0.5 truncate text-xs text-info-foreground"
                                : "mt-0.5 truncate text-xs text-muted-foreground"
                        }
                      >
                        {subtitle.text}
                      </div>
                    ) : null}
                    {Number.isFinite(workEnd - workStart) ? (
                      <div className="text-xs text-muted-foreground">
                        {gt("Worked for {duration}", {
                          duration: formatDuration(workEnd - workStart, m),
                        })}
                      </div>
                    ) : null}
                  </div>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                    {formatShortRelativeAge(thread.updatedAt, referenceMs) || "-"}
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
