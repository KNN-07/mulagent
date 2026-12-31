import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../rightPanelStore";
import { isThreadPoppedOut } from "../threadPopoutStore";

/** Opens or focuses the thread's Research tab, or closes the panel while that tab is showing. */
export function toggleResearchPanel(ref: ScopedThreadRef): void {
  const { byThreadKey, open, show, close } = useRightPanelStore.getState();
  const hostRef = rightPanelHostRef(ref);
  const stored = selectThreadRightPanelState(byThreadKey, hostRef);
  // A pop-out can show Research while the stored selection is a conversation tab it hides.
  const shown = isThreadPoppedOut(hostRef) ? withoutConversationSurfaces(stored) : stored;
  if (shown.activeSurfaceId !== "research") open(ref, "research");
  else if (shown.isOpen) close(ref);
  else show(ref);
}
