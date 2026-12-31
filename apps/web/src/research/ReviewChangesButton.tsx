import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { GitCompareArrowsIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";

/** Opens the Diff panel of the thread a pending edit came from. */
export function ReviewChangesButton({
  environmentId,
  threadId,
  onOpenDiff,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Opens the panel in place. Set only when `threadId` is the thread already on screen. */
  readonly onOpenDiff?: (() => void) | undefined;
}) {
  const target = scopeThreadRef(environmentId, threadId);
  // A pending edit is what the thread's newest checkpoint changed.
  const selectEdit = () => useDiffPanelStore.getState().selectLatestTurn(target);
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
          onClick={() => {
            selectEdit();
            useRightPanelStore.getState().open(target, "diff");
          }}
        />
      }
    >
      {label}
    </Button>
  );
}
