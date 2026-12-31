import * as NodeSqlite from "node:sqlite";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ResearchBranch,
  type BranchId,
  type ResearchActivityQuery,
  type ResearchProjectId,
  type ResearchProject,
  WorkflowNodeId,
  ResearchSnapshot,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { parseKillRule, ResearchLedger } from "@t3tools/research-core";
import { mergePapers, type Paper } from "@t3tools/research-agents/papers";
import { ServerConfig } from "../config.ts";
import type { ProjectRow } from "../orchestration-v2/ProjectStore.ts";
import { activityHourMs, makeActivityQuery } from "./activity.ts";

const isResearchOperationError = Schema.is(ResearchOperationError);
const decodeBranch = Schema.decodeUnknownSync(ResearchBranch);
const decodeEvidence = Schema.decodeUnknownSync(Schema.fromJsonString(ResearchSnapshot));

const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const { db, ledger } = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const db = new NodeSqlite.DatabaseSync(path.join(config.stateDir, "research.sqlite"));
      return { db, ledger: new ResearchLedger(db) };
    }),
    ({ ledger }) => Effect.sync(() => ledger.close()),
  );
  db.exec(`CREATE TABLE IF NOT EXISTS research_sessions(node TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), thread TEXT UNIQUE NOT NULL, workspace TEXT, launched INTEGER DEFAULT 0, started_at TEXT);
 CREATE TABLE IF NOT EXISTS research_job_inputs(run TEXT PRIMARY KEY REFERENCES runs(id), digest TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', artifacts TEXT NOT NULL DEFAULT '[]', ticket TEXT, finish TEXT);
 CREATE TABLE IF NOT EXISTS research_collection_holds(run TEXT PRIMARY KEY REFERENCES runs(id), retries INTEGER NOT NULL, next_retry INTEGER);
 CREATE TABLE IF NOT EXISTS research_rungs(run TEXT PRIMARY KEY REFERENCES runs(id),project TEXT REFERENCES projects(id),branch TEXT,rung TEXT,lower REAL,applied INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS research_controls(id TEXT PRIMARY KEY, node TEXT REFERENCES research_sessions(node), action TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_resumed_runs(thread TEXT PRIMARY KEY REFERENCES research_sessions(thread), run TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_telemetry(run TEXT PRIMARY KEY REFERENCES runs(id), payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_routes(thread TEXT PRIMARY KEY, family TEXT NOT NULL, model TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_reservations(run TEXT PRIMARY KEY REFERENCES runs(id), hours REAL NOT NULL,usd REAL NOT NULL,gate TEXT UNIQUE);
 CREATE TABLE IF NOT EXISTS research_papers(project TEXT REFERENCES projects(id),id TEXT,payload TEXT,PRIMARY KEY(project,id));
 CREATE TABLE IF NOT EXISTS research_stage_artifacts(project TEXT NOT NULL,node TEXT NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(node,kind),FOREIGN KEY(project,node) REFERENCES workflow_nodes(project,id));
 CREATE TABLE IF NOT EXISTS research_trial_checkpoints(project TEXT NOT NULL,branch TEXT NOT NULL,best TEXT NOT NULL,PRIMARY KEY(project,branch),FOREIGN KEY(project,branch) REFERENCES branches(project,id));
 CREATE TABLE IF NOT EXISTS research_trial_candidates(node TEXT PRIMARY KEY REFERENCES research_sessions(node), checkpoint TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_trial_sources(run TEXT PRIMARY KEY REFERENCES runs(id));
 CREATE TABLE IF NOT EXISTS research_finding_revisions(project TEXT NOT NULL,branch TEXT NOT NULL,finding TEXT NOT NULL,PRIMARY KEY(branch,finding));
 CREATE INDEX IF NOT EXISTS research_stage_artifacts_by_project ON research_stage_artifacts(project);
 CREATE TABLE IF NOT EXISTS research_workflows(project TEXT PRIMARY KEY REFERENCES projects(id), source TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_bundle_evidence(project TEXT PRIMARY KEY REFERENCES projects(id), payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_edits(branch TEXT PRIMARY KEY,project TEXT REFERENCES projects(id),thread TEXT,checkpoint TEXT,parent TEXT,summary TEXT);
 CREATE TABLE IF NOT EXISTS research_finished_turns(node TEXT PRIMARY KEY, failed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS research_messages(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), branch TEXT, body TEXT, created_at TEXT);
 CREATE TABLE IF NOT EXISTS research_batches(run TEXT REFERENCES runs(id), batch TEXT, PRIMARY KEY(run,batch));
 CREATE TABLE IF NOT EXISTS research_snapshot_revisions(project TEXT PRIMARY KEY, revision INTEGER NOT NULL);
 CREATE TEMP TABLE research_project_visibility(project TEXT PRIMARY KEY, archived INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS research_blocked_turns(node TEXT PRIMARY KEY REFERENCES research_sessions(node));`);
  if (
    !db
      .prepare("PRAGMA table_info(research_sessions)")
      .all()
      .some((column) => column.name === "started_at")
  )
    db.exec("ALTER TABLE research_sessions ADD COLUMN started_at TEXT");
  if (
    !db
      .prepare("PRAGMA table_info(research_finished_turns)")
      .all()
      .some(({ name }) => name === "run")
  )
    db.exec("ALTER TABLE research_finished_turns ADD COLUMN run TEXT");
  const bumpRevision = db.prepare(`INSERT INTO research_snapshot_revisions VALUES(?,1)
    ON CONFLICT(project) DO UPDATE SET revision=revision+1`);
  const readRevision = db.prepare(
    "SELECT revision FROM research_snapshot_revisions WHERE project=?",
  );
  const revisions = yield* SubscriptionRef.make<ReadonlyMap<ResearchProjectId, number>>(new Map());
  const projectsRevision = yield* SubscriptionRef.make(0);
  const activityRevision = yield* SubscriptionRef.make(0);
  const clock = yield* Clock.Clock;
  const activity = makeActivityQuery(db);
  const projectSessions = db.prepare(`
    SELECT node,thread,started_at,workspace FROM research_sessions
    WHERE project=? AND launched=1 ORDER BY started_at DESC,node LIMIT 100
  `);
  const activeRole = db.prepare(`
    SELECT json_extract(n.payload,'$.agent') AS agent FROM research_sessions s
    JOIN workflow_nodes n ON n.id=s.node AND n.project=s.project
    JOIN projects p ON p.id=s.project
    WHERE s.thread=? AND json_extract(p.payload,'$.approvalMode')='ask-risky'
      AND json_extract(n.payload,'$.status')='running'
  `);
  const evidenceTool = (threadId: ThreadId) => {
    switch (activeRole.get(threadId)?.agent) {
      case "analyst":
        return "research_log_finding" as const;
      case "critic":
        return "research_critique" as const;
      default:
        return undefined;
    }
  };
  const write = Effect.fn("ResearchLedgerService.write")(function* <T>(
    operation: string,
    project: ResearchProjectId | (() => ResearchProjectId | readonly ResearchProjectId[]),
    body: () => T,
    options?: { projectChanged?: (result: T) => boolean; activity?: boolean },
  ) {
    return yield* Effect.uninterruptible(
      Effect.try({
        try: () =>
          ledger.transaction(() => {
            const result = body();
            const projects = typeof project === "function" ? project() : project;
            const ids = typeof projects === "string" ? [projects] : projects;
            for (const id of ids) bumpRevision.run(id);
            return { result, ids };
          }),
        catch: (e) => (isResearchOperationError(e) ? e : new ResearchOperationError({ operation })),
      }).pipe(
        Effect.tap(({ ids }) => {
          if (ids.length === 0) return Effect.void;
          return SubscriptionRef.update(revisions, (current) => {
            const next = new Map(current);
            for (const id of ids) next.set(id, (current.get(id) ?? 0) + 1);
            return next;
          }).pipe(
            Effect.andThen(
              options?.activity === false
                ? Effect.void
                : SubscriptionRef.update(activityRevision, (n) => n + 1),
            ),
          );
        }),
        Effect.tap(({ result }) =>
          options?.projectChanged?.(result)
            ? SubscriptionRef.update(projectsRevision, (n) => n + 1)
            : Effect.void,
        ),
        Effect.map(({ result }) => result),
      ),
    );
  });
  const reconcileProjects = Effect.fn("ResearchLedgerService.reconcileProjects")(function* (
    rows: readonly (
      | { readonly projectId: ProjectId; readonly deletedAt: "missing" }
      | ProjectRow
    )[],
  ) {
    const changed: ResearchProjectId[] = [];
    yield* write(
      "reconcile projects",
      () => changed,
      () => {
        for (const row of rows) {
          const existing = ledger.projectByT3Id(row.projectId);
          if (row.deletedAt !== null) {
            if (
              existing &&
              db.prepare("DELETE FROM research_project_visibility WHERE project=?").run(existing.id)
                .changes
            )
              changed.push(existing.id);
            continue;
          }
          const title = row.title.trim() || row.projectId;
          const project =
            existing ?? ledger.ensureProject(row.projectId, title, row.createdAt).project;
          const renamed = project.title !== title;
          if (renamed) ledger.putProject({ ...project, title, updatedAt: row.updatedAt });
          const visibility = db
            .prepare(`INSERT INTO research_project_visibility VALUES(?,?)
          ON CONFLICT(project) DO UPDATE SET archived=excluded.archived WHERE archived!=excluded.archived`)
            .run(project.id, Number(row.archivedAt !== null)).changes;
          if (!existing || renamed || visibility) changed.push(project.id);
        }
      },
      { projectChanged: () => changed.length > 0 },
    );
  });
  const listProjects = Effect.try({
    try: () =>
      db
        .prepare(`SELECT p.payload FROM projects p JOIN research_project_visibility v
      ON v.project=p.id WHERE v.archived = 0 ORDER BY p.rowid`)
        .all()
        .map(
          (row) =>
            JSON.parse(
              String(row.payload),
            ) as import("@t3tools/contracts/research").ResearchProject,
        ),
    catch: () => new ResearchOperationError({ operation: "list projects" }),
  });
  const hourChanges = Stream.fromEffectRepeat(
    Effect.suspend(() =>
      Effect.sleep(activityHourMs - (clock.currentTimeMillisUnsafe() % activityHourMs)),
    ),
  );
  const subscribeActivity = (query: ResearchActivityQuery) =>
    (query.view === "agents" || query.view === "fleet"
      ? SubscriptionRef.changes(activityRevision).pipe(Stream.merge(hourChanges))
      : SubscriptionRef.changes(activityRevision)
    ).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.zipWithIndex,
      Stream.mapEffect(([, index]) => {
        const frame = Effect.try({
          try: () => activity(query, clock.currentTimeMillisUnsafe()),
          catch: () => new ResearchOperationError({ operation: "read research activity" }),
        });
        return index === 0 ? frame : frame.pipe(Effect.delay("50 millis"));
      }),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );
  const papers = (id: ResearchProjectId): Paper[] =>
    db
      .prepare("SELECT payload FROM research_papers WHERE project=? ORDER BY rowid")
      .all(id)
      .map((row) => JSON.parse(String(row.payload)) as Paper);
  const recordPapers = (id: ResearchProjectId, additions: readonly Paper[]) => {
    const merged = mergePapers([...papers(id), ...additions]);
    const put = db.prepare(
      "INSERT INTO research_papers VALUES(?,?,?) ON CONFLICT(project,id) DO UPDATE SET payload=excluded.payload",
    );
    for (const paper of merged) put.run(id, paper.id, JSON.stringify(paper));
    return merged;
  };
  const importedEvidence = Effect.fn("ResearchLedgerService.importedEvidence")(function* (
    id: ResearchProjectId,
  ) {
    return yield* Effect.try({
      try: () =>
        decodeEvidence(
          String(
            db.prepare("SELECT payload FROM research_bundle_evidence WHERE project=?").get(id)
              ?.payload,
          ),
        ),
      catch: () => new ResearchOperationError({ operation: "read imported research evidence" }),
    });
  });
  const snapshot = (id: ResearchProjectId): ResearchSnapshot => ({
    ...ledger.snapshot(id),
    revision: Number(readRevision.get(id)?.revision ?? 0),
    sessions: projectSessions.all(id).map((row) => ({
      nodeId: WorkflowNodeId.make(String(row.node)),
      threadId: ThreadId.make(String(row.thread)),
      ...(typeof row.started_at === "string" ? { startedAt: row.started_at } : {}),
      ...(typeof row.workspace === "string" && row.workspace ? { workspace: row.workspace } : {}),
    })),
    literature: papers(id),
    stageArtifacts: db
      .prepare(
        "SELECT node,kind,payload FROM research_stage_artifacts WHERE project=? AND kind!='idea-evidence' ORDER BY rowid",
      )
      .all(id)
      .map((row) => ({
        nodeId: WorkflowNodeId.make(String(row.node)),
        kind: String(row.kind),
        output: JSON.parse(String(row.payload)) as import("effect/Schema").Json,
      })),
    workflowYaml: String(
      db.prepare("SELECT source FROM research_workflows WHERE project=?").get(id)?.source ?? "",
    ),
    pendingEdits: Object.fromEntries(
      db
        .prepare("SELECT branch,summary FROM research_edits WHERE project=?")
        .all(id)
        .map((row) => [
          String(row.branch),
          JSON.parse(String(row.summary)) as {
            checkpointId: string;
            filesChanged: number;
            additions: number;
            deletions: number;
            summary: string;
          },
        ]),
    ),
    messages: db
      .prepare(
        "SELECT id,branch,body,created_at FROM research_messages WHERE project=? ORDER BY rowid",
      )
      .all(id)
      .map((row) => ({
        id: String(row.id),
        body: String(row.body),
        createdAt: String(row.created_at),
        ...(row.branch ? { branchId: String(row.branch) } : {}),
      })),
  });
  const setKillRule = Effect.fn("ResearchLedgerService.setKillRule")(function* (
    id: ResearchProjectId,
    branchId: BranchId,
    rule: string | null,
  ) {
    if (rule && !Object.keys(parseKillRule(rule)).length)
      return yield* new ResearchOperationError({
        operation: "Use minGain or maxGpuHours to set a branch kill rule",
      });
    yield* write(
      "set branch kill rule",
      id,
      () => {
        if (
          !db
            .prepare("SELECT 1 FROM research_project_visibility WHERE project=? AND archived=0")
            .get(id)
        )
          throw new Error("Research project is unavailable");
        const row = db
          .prepare("SELECT payload FROM branches WHERE project=? AND id=?")
          .get(id, branchId);
        if (!row) throw new Error("Research branch is unavailable");
        const branch = decodeBranch(JSON.parse(String(row.payload)));
        // Existing runs retain their frozen protocols when the branch's stop condition changes.
        const { killRule: _previous, ...rest } = branch;
        ledger.putBranch(rule ? { ...rest, killRule: rule } : rest);
      },
      { activity: false },
    );
  });
  const setCodeRelease = Effect.fn("ResearchLedgerService.setCodeRelease")(function* (
    id: ResearchProjectId,
    choice: NonNullable<ResearchProject["codeRelease"]> | null,
  ) {
    yield* write(
      "set code release",
      id,
      () => {
        const project = ledger.project(id);
        if (
          !project ||
          !db
            .prepare("SELECT 1 FROM research_project_visibility WHERE project=? AND archived=0")
            .get(id)
        )
          throw new Error("Research project is unavailable");
        const { codeRelease: _previous, ...rest } = project;
        ledger.putProject(choice ? { ...rest, codeRelease: choice } : rest);
      },
      { activity: false, projectChanged: () => true },
    );
  });
  return {
    ledger,
    db,
    evidenceTool,
    write,
    papers,
    recordPapers,
    importedEvidence,
    reconcileProjects,
    listProjects,
    subscribeActivity,
    snapshot,
    setKillRule,
    setCodeRelease,
    changes: SubscriptionRef.changes(revisions),
    projectChanges: SubscriptionRef.changes(projectsRevision),
    snapshotChanges: (id: ResearchProjectId) =>
      SubscriptionRef.changes(revisions).pipe(
        Stream.map((r) => r.get(id) ?? 0),
        Stream.changes,
      ),
  };
});
export class ResearchLedgerService extends Context.Service<
  ResearchLedgerService,
  Effect.Success<typeof make>
>()("t3/research/ResearchLedgerService") {}
export const layer = Layer.effect(ResearchLedgerService, make);
