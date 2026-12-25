import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, Share2Icon, SquarePenIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  isActiveProject?: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (group: SidebarProjectSnapshot) => void;
  onOpenProject?: (group: SidebarProjectSnapshot) => void;
  onShareProject?: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, isActiveProject = false, hiddenThreads } = props;
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const hasCount = collapsed && hiddenThreads.length > 0;

  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <div
        data-project-folder={group.projectKey}
        className={cn(
          "relative flex h-8 w-full items-center gap-1 rounded-(--control-radius) pr-1 transition-colors data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70",
          isActiveProject
            ? "bg-sidebar-row-hover text-sidebar-foreground"
            : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          data-sidebar-row={rowId}
          aria-current={isActiveProject ? "page" : undefined}
          onClick={() => {
            if (props.onOpenProject) {
              props.onOpenProject(group);
            } else {
              props.onToggle(group);
            }
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu(
              group,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) pl-(--sidebar-row-content-inset) pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-hover/project-folder:pr-13.5 group-has-[[data-sidebar-action-for]:focus-visible]/project-folder:pr-13.5 pointer-coarse:pr-13.5"
        >
          <ProjectFavicon
            defer
            project={group}
            fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
            className="size-4 shrink-0"
          />
          <span
            dir={textDirection(group.displayName)}
            className={cn(
              "min-w-0 flex-1 truncate text-xs font-medium",
              isActiveProject ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
            )}
          >
            {group.displayName}
          </span>
          {dot ? (
            <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
              <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
            </span>
          ) : null}
          {hasCount ? (
            <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
              {hiddenThreads.length}
            </span>
          ) : null}
        </button>

        {/* Over the name's end while shown; the name button makes room for it. */}
        <span className="pointer-events-none absolute inset-y-0 right-7.5 flex items-center gap-0.5 opacity-0 group-hover/project-folder:pointer-events-auto group-hover/project-folder:opacity-100 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                data-sidebar-action-for={rowId}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New thread in ${{ project: group.displayName }}`}
                onClick={() => props.onNewThread(group)}
              />
            }
            label={
              <>
                <T>
                  New thread in <Var>{group.displayName}</Var>
                </T>
              </>
            }
          >
            <SquarePenIcon aria-hidden="true" />
          </SharedTooltipTrigger>
          {props.onShareProject ? (
            <SharedTooltipTrigger
              render={
                <Button
                  data-sidebar-action-for={rowId}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Share ${{ project: group.displayName }}`}
                  onClick={() => props.onShareProject?.(group)}
                />
              }
              label={gt`Copy project link`}
            >
              <Share2Icon aria-hidden="true" />
            </SharedTooltipTrigger>
          ) : null}
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? gt`Expand ${{ project: group.displayName }}`
              : gt`Collapse ${{ project: group.displayName }}`
          }
          onClick={() => props.onToggle(group)}
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={cn("size-3 transition-transform", collapsed && "-rotate-90")}
          />
        </Button>
      </div>
    </li>
  );
});
