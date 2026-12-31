import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Gate, ResearchActivity, Run } from "@t3tools/contracts/research";

type ThreadActivity = ResearchActivity["threads"][number];

export type ResearchThreadState =
  | "running"
  | "question"
  | "ready-review"
  | "done"
  | "failed"
  | "stopped";

export function researchThreadState(activity: ThreadActivity): ResearchThreadState {
  if (activity.gateKind === "claims") return "ready-review";
  if (
    activity.gateId ||
    activity.status === "waiting-gate" ||
    activity.status === "waiting-question"
  )
    return "question";
  switch (activity.status) {
    case "pending":
    case "running":
      return "running";
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "pruned":
    case "skipped":
      return "stopped";
  }
}

export function toggleResearchOption(
  selected: readonly string[],
  option: string,
  { multiSelect, selectionLimit }: Pick<Gate, "multiSelect" | "selectionLimit">,
): readonly string[] {
  if (!multiSelect) return [option];
  if (selected.includes(option)) return selected.filter((id) => id !== option);
  if (selectionLimit !== undefined && selected.length >= selectionLimit) return selected;
  return [...selected, option];
}

export function canApproveResearchFinding(
  evidence: readonly Run["id"][],
  runs: readonly Pick<Run, "id" | "status" | "integrity">[],
): boolean {
  return (
    evidence.length > 0 &&
    evidence.every((id) =>
      runs.some(
        (run) =>
          run.id === id &&
          run.status === "finished" &&
          (run.integrity === "trusted" || run.integrity === "preliminary"),
      ),
    )
  );
}

export function computeHoldOptions(gate: Pick<Gate, "options">) {
  return {
    approve: gate.options.find((option) => option.id === "proceed"),
    cancel: gate.options.find((option) => option.id === "stop"),
  };
}

export function batchResearchThreads(
  threads: readonly { readonly environmentId: EnvironmentId; readonly id: ThreadId }[],
) {
  const byEnvironment = new Map<EnvironmentId, Set<ThreadId>>();
  for (const { environmentId, id } of threads) {
    const ids = byEnvironment.get(environmentId) ?? new Set<ThreadId>();
    ids.add(id);
    byEnvironment.set(environmentId, ids);
  }
  return [...byEnvironment].flatMap(([environmentId, ids]) => {
    const threadIds = [...ids].sort();
    const batches = [];
    for (let offset = 0; offset < threadIds.length; offset += 100) {
      batches.push({ environmentId, input: { threadIds: threadIds.slice(offset, offset + 100) } });
    }
    return batches;
  });
}
