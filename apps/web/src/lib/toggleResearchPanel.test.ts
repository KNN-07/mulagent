import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { type ThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { toggleResearchPanel } from "./toggleResearchPanel";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));
const panelState = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);

beforeEach(() => {
  useRightPanelStore.setState({ byThreadKey: {} });
  useThreadPopoutStore.setState({ popouts: [] });
});

it("focuses Research behind the file and diff opened from it, and closes the panel once shown", () => {
  const panels = useRightPanelStore.getState();
  toggleResearchPanel(threadRef);
  panels.openFile(threadRef, "src/train.py");
  panels.open(threadRef, "diff");
  const tabs = ["research", "file:src/train.py", "diff"];
  expect(panelState().surfaces.map((surface) => surface.id)).toEqual(tabs);

  toggleResearchPanel(threadRef);
  expect(panelState()).toMatchObject({ isOpen: true, activeSurfaceId: "research" });
  toggleResearchPanel(threadRef);
  expect(panelState().isOpen).toBe(false);
  expect(panelState().surfaces.map((surface) => surface.id)).toEqual(tabs);
});

it("closes and reopens Research shown in a pop-out and keeps the conversation tab selected for its return", () => {
  const panels = useRightPanelStore.getState();
  panels.open(threadRef, "research");
  panels.openThread(threadRef, ThreadId.make("side-chat"));
  const popout = { key: scopedThreadKey(threadRef), threadRef, window: {} } as ThreadPopout;
  useThreadPopoutStore.setState({ popouts: [popout] });

  toggleResearchPanel(threadRef);

  expect(panelState()).toMatchObject({ isOpen: false, activeSurfaceId: "thread:side-chat" });
  toggleResearchPanel(threadRef);
  expect(panelState()).toMatchObject({ isOpen: true, activeSurfaceId: "thread:side-chat" });
});
