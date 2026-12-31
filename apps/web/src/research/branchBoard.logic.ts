import type {
  BranchId,
  ResearchActivity,
  ResearchSnapshot,
  ResearchRunId,
  Run,
  RunMetric,
  WorkflowNode,
} from "@t3tools/contracts/research";

const isWaiting = (node: WorkflowNode) =>
  node.status === "waiting-question" || node.status === "waiting-gate";

function runPriority(run: Run) {
  return run.status === "running" ? 2 : run.status === "queued" ? 1 : 0;
}

export function branchBoardRows(snapshot: ResearchSnapshot, agents: ResearchActivity["agents"]) {
  const sessions = new Map(snapshot.sessions?.map((session) => [session.nodeId, session.threadId]));
  const active = new Map<BranchId, WorkflowNode>();
  for (const node of snapshot.nodes) {
    if (
      node.branchId &&
      (isWaiting(node) || (node.status === "running" && !active.has(node.branchId)))
    ) {
      active.set(node.branchId, node);
    }
  }
  const latest = new Map<BranchId, Run>();
  for (const run of snapshot.runs) {
    const previous = latest.get(run.branchId);
    if (
      !previous ||
      runPriority(run) > runPriority(previous) ||
      (runPriority(run) === runPriority(previous) && run.number > previous.number)
    ) {
      latest.set(run.branchId, run);
    }
  }
  const metricNames = new Map(snapshot.branches.map((b) => [latest.get(b.id)?.id, b.spec?.metric]));
  const scores = new Map<ResearchRunId, RunMetric>();
  for (const row of snapshot.metrics) {
    if (
      row.split !== "holdout" ||
      row.name !== metricNames.get(row.runId) ||
      !Number.isFinite(row.value)
    )
      continue;
    if ((row.step ?? 0) >= (scores.get(row.runId)?.step ?? 0)) scores.set(row.runId, row);
  }
  const openGates = snapshot.gates.filter((gate) => gate.status === "open");
  return snapshot.branches.map((branch) => {
    const node = active.get(branch.id);
    const agent = agents?.find(
      (entry) =>
        entry.researchProjectId === snapshot.project.id &&
        (node ? entry.nodeId === node.id : entry.threadId === branch.threadId),
    );
    const threadId = node ? (sessions.get(node.id) ?? agent?.threadId) : branch.threadId;
    const gate =
      openGates.find((g) => g.id === agent?.gateId || (node && g.nodeId === node.id)) ??
      openGates.find((g) => g.branchId === branch.id);
    const finished =
      branch.status === "pruned" ||
      branch.status === "skipped" ||
      branch.status === "failed" ||
      branch.status === "done";
    const run = latest.get(branch.id);
    const queuedForDirector =
      !!snapshot.project.directorWorkers &&
      node?.agent === "experimenter" &&
      !node.direction &&
      !threadId;
    const group = finished
      ? "finished"
      : queuedForDirector ||
          gate ||
          branch.paused ||
          run?.status === "queued" ||
          (node && isWaiting(node))
        ? "waiting"
        : "running";
    const job =
      run?.status === "running"
        ? snapshot.jobs.find(
            (j) => j.runId === run.id && (run.jobId ? run.jobId === j.id : j.state === "running"),
          )
        : undefined;
    return {
      branch,
      node,
      threadId,
      gate: finished ? undefined : gate,
      group,
      run,
      model: agent?.model,
      step: job?.step ?? job?.live?.step,
      nonFinite: job?.live?.nonFinite || run?.stopReason === "non-finite",
      score: job?.live?.holdout ?? (run && scores.get(run.id)?.value),
    };
  });
}
