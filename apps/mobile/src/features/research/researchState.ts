import { useAtomValue } from "@effect/atom-react";
import {
  batchResearchThreads,
  type ResearchThreadState,
} from "@t3tools/client-runtime/state/research";
import { createResearchRpcClient } from "@t3tools/client-runtime/state/research-rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";

export const researchRpc = createResearchRpcClient(connectionAtomRuntime, appAtomRegistry);

const researchActivityBatches = Atom.make((get) => {
  const byEnvironment = new Map<
    EnvironmentId,
    Map<ThreadId, ReturnType<typeof researchRpc.researchActivityAtomFamily>>
  >();
  for (const batch of batchResearchThreads(get(steadyNavigationThreadShellsAtom))) {
    const source = researchRpc.researchActivityAtomFamily(batch);
    const byThread = byEnvironment.get(batch.environmentId) ?? new Map();
    for (const threadId of batch.input.threadIds) byThread.set(threadId, source);
    byEnvironment.set(batch.environmentId, byThread);
  }
  return byEnvironment;
});

const researchThreadActivity = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) => {
    const source =
      get(researchActivityBatches).get(environmentId)?.get(threadId) ??
      researchRpc.researchActivityAtomFamily({ environmentId, input: { threadIds: [threadId] } });
    const state = get(source);
    return AsyncResult.isSuccess(state)
      ? state.value.threads.find((activity) => activity.threadId === threadId)
      : undefined;
  });
});

const noResearchThreadActivity = Atom.make(undefined);

export function useResearchThreadActivity(environmentId?: EnvironmentId, threadId?: ThreadId) {
  return useAtomValue(
    environmentId && threadId
      ? researchThreadActivity(JSON.stringify([environmentId, threadId]))
      : noResearchThreadActivity,
  );
}

export function useResearchThreadLabels(): Record<ResearchThreadState, string> {
  const gt = useGT();
  return {
    running: gt({ context: "research thread status" })`Running`,
    question: gt`Waiting on a question`,
    "ready-review": gt`Ready for review`,
    done: gt({ context: "research thread status" })`Done`,
    failed: gt({ context: "research thread status" })`Failed`,
    stopped: gt({ context: "research thread status" })`Stopped`,
  };
}
