// oxlint-disable effecttsgo/node-builtin-import -- Reopen a real SQLite file to exercise migration and restart semantics.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeWorkerThreads from "node:worker_threads";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { GateId, FindingId, ResearchProjectId } from "@t3tools/contracts/research";
import { expect, it } from "vite-plus/test";
import { ResearchLedger } from "./ledger.ts";
import { migrateLedger } from "./migrations.ts";
import { spec, run, branch, project } from "./fixtures.test-support.ts";
it("migrates once, enforces run provenance, and reopens complete report and decision records", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "research-ledger-"));
  const path = NodePath.join(dir, "ledger");
  let ledger = new ResearchLedger(path);
  try {
    ledger.putProject(project);
    ledger.putBranch(branch);
    const frozen = ledger.putSpec(project.id, branch.id, spec, project.createdAt);
    expect(
      ledger.putSpec(
        project.id,
        branch.id,
        { ...spec, resources: { gpus: 1, hours: 1 } },
        project.createdAt,
      ).specHash,
    ).toBe(frozen.specHash);
    expect(() => ledger.putRun(run, "missing")).toThrow();
    expect(ledger.snapshot(project.id).runs).toEqual([]);
    ledger.putRun(run, frozen.specHash);
    ledger.putCost(run.id, { tokens: 20, gpuHours: 1, usd: 2 });
    const metric = { runId: run.id, name: "loss", split: "holdout", step: 1, value: 3 } as const;
    ledger.addMetric(metric);
    ledger.addMetric({ ...metric, step: 0, value: 1 });
    const finding = {
      id: FindingId.make("finding"),
      researchProjectId: project.id,
      label: "result",
      scope: "toy",
      claim: "lower error",
      evidenceRunIds: [run.id],
      status: "draft",
      critic: [{ attack: "seed", response: "paired", landed: false }],
      caveats: [],
    } as const;
    ledger.putFinding(finding);
    const gate = ledger.openGate({
      id: GateId.make("gate"),
      researchProjectId: project.id,
      kind: "pick-ideas",
      title: "Pick",
      body: "Choose",
      options: [
        { id: "a", label: "A", recommended: true },
        { id: "b", label: "B", recommended: false },
      ],
      multiSelect: true,
      createdAt: project.createdAt,
    });
    expect(() =>
      ledger.answerGate(project.id, gate.id, { optionIds: ["c"] }, project.updatedAt),
    ).toThrow();
    ledger.answerGate(project.id, gate.id, { optionIds: ["b", "a"] }, project.updatedAt);
    expect(() => ledger.answerGate(project.id, gate.id, "skip", project.updatedAt)).toThrow();
    ledger.recordCorrection(project.id, "metric direction", "lower", project.updatedAt);
    ledger.close();
    ledger = new ResearchLedger(path);
    expect(ledger.snapshot(project.id)).toMatchObject({
      runs: [run],
      findings: [finding],
      gates: [{ status: "answered" }],
    });
    expect(ledger.metricSeries(run.id).map((m) => m.value)).toEqual([1, 3]);
    expect(ledger.bestMetric(project.id, branch.id, "loss", "holdout", false)).toEqual(metric);
    expect(
      ledger.bestMetric(ResearchProjectId.make("other"), branch.id, "loss", "holdout", false),
    ).toBeUndefined();
    expect(ledger.cost(run.id)).toEqual({ tokens: 20, gpuHours: 1, usd: 2 });
    expect(ledger.runSpec(run.id)).toEqual(frozen);
    expect(ledger.branchSpecs(project.id, branch.id)).toEqual([frozen]);
    expect(ledger.metricsForProject(project.id)).toHaveLength(2);
    const question = ledger.openGate({
      ...gate,
      id: GateId.make("question"),
      kind: "question",
      multiSelect: false,
      options: [gate.options[0]!],
    });
    expect(ledger.answerGate(project.id, question.id, "skip", project.updatedAt).status).toBe(
      "skipped",
    );
    expect(
      ledger
        .decisionsJsonl(project.id)
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s)),
    ).toMatchObject([
      { kind: "gate", prompt: gate, response: { optionIds: ["b", "a"] } },
      { kind: "correction", response: "lower" },
      { kind: "gate", response: "skip" },
    ]);
  } finally {
    ledger.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
it("leaves newer databases and failed migration transactions intact", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA user_version=50");
    expect(() => migrateLedger(db)).toThrow(/newer/);
    db.exec("PRAGMA user_version=0; CREATE TABLE findings(collision INTEGER)");
    expect(() => migrateLedger(db)).toThrow(/exists/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([
      { name: "findings" },
    ]);
  } finally {
    db.close();
  }
});

it("keeps v1 identities and evidence and attaches a new T3 project once across connections", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "research-ledger-"));
  const path = NodePath.join(dir, "ledger");
  try {
    const db = new NodeSqlite.DatabaseSync(path);
    const initial = new ResearchLedger(db);
    initial.putProject(project);
    initial.putBranch(branch);
    initial.putRun(run);
    initial.addMetric({ runId: run.id, name: "score", value: 2 });
    db.exec("DROP INDEX projects_by_t3_id; PRAGMA user_version=1");
    initial.close();

    const first = new ResearchLedger(path);
    const second = new ResearchLedger(path);
    try {
      expect(first.ensureProject(project.projectId, "Ignored", project.createdAt)).toEqual({
        project,
        inserted: false,
      });
      expect(first.snapshot(project.id)).toMatchObject({
        branches: [branch],
        runs: [run],
        metrics: [{ runId: run.id, value: 2 }],
      });
      const id = ProjectId.make("new-t3-project");
      const draft = first.ensureProject(id, "Existing workspace", project.createdAt);
      expect(draft).toMatchObject({
        inserted: true,
        project: { projectId: id, goal: "", budget: { gpuHours: 40, usd: 150, llmUsdPerWeek: 45 } },
      });
      expect(second.ensureProject(id, "Concurrent attachment", project.createdAt)).toEqual({
        project: draft.project,
        inserted: false,
      });
      expect(first.projectByT3Id(id)).toEqual(draft.project);
      const raceId = ProjectId.make("competing-attachments");
      const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
      const compete = (title: string) =>
        new Promise<ReturnType<ResearchLedger["ensureProject"]>>((resolve, reject) => {
          const worker = new NodeWorkerThreads.Worker(
            `
          const { parentPort, workerData } = require("node:worker_threads");
          (async () => {
            const { ResearchLedger } = await import(workerData.module);
            const ledger = new ResearchLedger(workerData.path);
            let attached;
            try {
              const barrier = new Int32Array(workerData.barrier);
              if (Atomics.add(barrier, 0, 1) === 0) Atomics.wait(barrier, 0, 1, 5000);
              else Atomics.notify(barrier, 0);
              attached = ledger.ensureProject(workerData.id, workerData.title, workerData.at);
            } finally {
              ledger.close();
            }
            parentPort.postMessage(attached);
          })().catch((error) => { throw error; });
        `,
            {
              eval: true,
              workerData: {
                path,
                barrier,
                title,
                id: raceId,
                at: project.createdAt,
                module: new URL("./ledger.ts", import.meta.url).href,
              },
            },
          );
          worker.once("message", resolve);
          worker.once("error", reject);
        });
      const contenders = await Promise.all([compete("First caller"), compete("Second caller")]);
      expect(contenders.filter((result) => result.inserted)).toHaveLength(1);
      expect(contenders[0].project).toEqual(contenders[1].project);
      expect(first.projectByT3Id(raceId)).toEqual(contenders[0].project);
    } finally {
      second.close();
      first.close();
    }
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("reports the duplicate T3 mapping and leaves v1 history intact", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  const ledger = new ResearchLedger(db);
  try {
    db.exec("DROP INDEX projects_by_t3_id; PRAGMA user_version=1");
    const duplicateId = ResearchProjectId.make("duplicate");
    ledger.putProject(project);
    ledger.putProject({ ...project, id: duplicateId });
    ledger.putBranch(branch);
    expect(() => migrateLedger(db)).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(
          new RegExp(
            `${project.projectId}.*(?:${project.id}.*${duplicateId}|${duplicateId}.*${project.id})`,
          ),
        ),
      }),
    );
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
    expect(ledger.projects()).toHaveLength(2);
    expect(ledger.snapshot(project.id).branches).toEqual([branch]);
  } finally {
    ledger.close();
  }
});
