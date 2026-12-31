import { useEffect, useEffectEvent, useState } from "react";

import { errorMessage } from "./researchStore";

/**
 * Loads a value on mount and again whenever `key` changes, keeping the last value on screen while
 * the next one loads. Give a component that switches subject a React `key`, or it shows the old
 * subject's value until the new one arrives.
 */
export function useLoaded<Value>(key: string, load: () => Promise<Value>, enabled = true) {
  const [state, setState] = useState<{
    readonly key: string;
    readonly data: Value | null;
    readonly error: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const request = `${key}:${attempt}`;
  const run = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the value from the research server and drops an answer that a newer request replaced
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void run().then(
      (data) => {
        if (current) setState({ key: request, data, error: null });
      },
      (error: unknown) => {
        if (current) {
          setState((previous) => ({
            key: request,
            data: previous?.data ?? null,
            error: errorMessage(error),
          }));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [enabled, request]);
  const settled = state?.key === request;
  return {
    data: state?.data ?? null,
    error: settled ? state.error : null,
    pending: enabled && !settled,
    reload: () => setAttempt((count) => count + 1),
  };
}
