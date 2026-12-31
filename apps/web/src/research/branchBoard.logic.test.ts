import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { branchBoardRows } from "./branchBoard.logic";
import { createInitialSeedSnapshots } from "./fixtures/mockSeedData";

it("targets the waiting session and never redirects guidance to a previous branch owner", () => {
  const snapshot = createInitialSeedSnapshots()[0]!;
  const branch = { ...snapshot.branches[0]!, threadId: ThreadId.make("previous") };
  const node = snapshot.nodes.find((n) => n.branchId === branch.id && n.status === "running")!;
  const waiting = { ...node, status: "waiting-question" as const };
  const board = {
    ...snapshot,
    branches: [branch],
    nodes: [waiting],
    gates: [{ ...snapshot.gates[0]!, nodeId: node.id, status: "open" as const }],
  };
  expect(branchBoardRows(board, [])[0]?.threadId).toBeUndefined();
  const threadId = ThreadId.make("current");
  const [row] = branchBoardRows(
    {
      ...board,
      sessions: [{ nodeId: node.id, threadId }],
    },
    [],
  );
  expect(row).toMatchObject({ group: "waiting", threadId, gate: { id: board.gates[0]!.id } });
});

it("links a live result to its exact run and switches to the latest terminal verdict", () => {
  const snapshot = createInitialSeedSnapshots()[0]!;
  const run = snapshot.runs.find((run) => run.status === "running")!;
  const branch = snapshot.branches.find((branch) => branch.id === run.branchId)!;
  const job = snapshot.jobs.find((j) => j.runId === run.id)!;
  const board = {
    ...snapshot,
    branches: [branch],
    jobs: [{ ...job, live: { samples: 3, step: 8, holdout: 0.65, nonFinite: true } }],
  };
  expect(branchBoardRows(board, [])[0]).toMatchObject({
    group: "running",
    run: { id: run.id },
    step: 8,
    score: 0.65,
    nonFinite: true,
  });
  const budget = {
    ...snapshot.gates[0]!,
    kind: "budget" as const,
    status: "open" as const,
    nodeId: undefined,
    branchId: branch.id,
    runId: run.id,
  };
  expect(branchBoardRows({ ...board, gates: [budget] }, [])[0]).toMatchObject({
    group: "waiting",
    gate: { runId: run.id },
  });
  const last = snapshot.runs
    .filter((r) => r.branchId === branch.id && r.status === "finished")
    .sort((a, b) => b.number - a.number)[0]!;
  const [row] = branchBoardRows(
    {
      ...board,
      nodes: [],
      branches: [{ ...branch, status: "done" }],
      runs: snapshot.runs.filter((r) => r.id !== run.id).reverse(),
      metrics: [
        { runId: last.id, name: branch.spec!.metric, split: "holdout", step: 6, value: 0.81 },
        { runId: last.id, name: branch.spec!.metric, split: "holdout", step: 2, value: 0.32 },
        { runId: last.id, name: branch.spec!.metric, split: "train", step: 7, value: 0.98 },
      ],
    },
    [],
  );
  expect(row).toMatchObject({ group: "finished", run: { id: last.id }, score: 0.81 });
});
