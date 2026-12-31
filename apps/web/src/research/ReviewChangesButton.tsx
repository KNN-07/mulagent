import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { GitCompareArrowsIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { waitForThreadCheckpointRun } from "~/state/entities";
import { revealThreadPopout } from "~/threadPopoutStore";

/** Opens the Diff panel of the thread a pending edit came from. */
export function ReviewChangesButton({
  environmentId,
  threadId,
  checkpointId,
  onOpenDiff,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The checkpoint that recorded the edit. */
  readonly checkpointId: string | undefined;
  /** Opens the panel in place. Set only when `threadId` is the thread already on screen. */
  readonly onOpenDiff?: (() => void) | undefined;
}) {
  const target = scopeThreadRef(environmentId, threadId);
  const selectEdit = () => {
    const { selectLatestTurn, selectTurn } = useDiffPanelStore.getState();
    selectLatestTurn(target);
    if (checkpointId === undefined) return;
    // Later turns may have changed nothing, and a thread that was not open has no turns yet.
    void waitForThreadCheckpointRun(target, checkpointId).then((runId) => {
      const selection = selectThreadDiffPanelSelection(useDiffPanelStore.getState(), target);
      if (runId !== null && selection.kind === "latest-turn") selectTurn(target, runId);
    });
  };
  const label = (
    <>
      <GitCompareArrowsIcon aria-hidden="true" />
      <T>Review changes</T>
    </>
  );
  if (onOpenDiff) {
    return (
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          onOpenDiff();
          selectEdit();
        }}
      >
        {label}
      </Button>
    );
  }
  return (
    <Button
      size="xs"
      variant="outline"
      render={
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId }}
          onClick={(event) => {
            selectEdit();
            useRightPanelStore.getState().open(target, "diff");
            // This window has only a placeholder for a thread shown in its own window.
            if (revealThreadPopout(target)) event.preventDefault();
          }}
        />
      }
    >
      {label}
    </Button>
  );
}
