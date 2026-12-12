// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import { type BackendId, JobId } from "@t3tools/contracts";
import {
  isJobStagingError,
  maximumCost,
  preemptionLimit,
  checkJob,
  type Backend,
  type BackendConfig,
  type Job,
  type Status,
} from "./model.ts";

interface Ticket {
  id: string;
  job: string;
  phase: string;
  backend: BackendId | null;
  native: JobId | null;
  config: string | null;
  retries: number;
}
type DispatchPolicy = (ticket: string) => boolean | { readonly maximumUsd: number };
const cost = (b: Backend, j: Job) => maximumCost(b.config, j.resources);
export class Scheduler {
  readonly db: NodeSqlite.DatabaseSync;
  readonly backends: readonly Backend[];
  private readonly restoreBackend: ((config: BackendConfig) => Backend) | undefined;
  constructor(
    backends: readonly Backend[],
    db: NodeSqlite.DatabaseSync,
    restoreBackend?: (config: BackendConfig) => Backend,
  ) {
    this.backends = backends;
    this.db = db;
    this.restoreBackend = restoreBackend;
    db.exec(`CREATE TABLE IF NOT EXISTS backend_queue(id TEXT PRIMARY KEY,job TEXT NOT NULL,priority INTEGER NOT NULL,retries INTEGER NOT NULL,phase TEXT NOT NULL,backend TEXT,native TEXT);
    CREATE TABLE IF NOT EXISTS backend_attempt(ticket TEXT NOT NULL,backend TEXT NOT NULL,usd REAL NOT NULL,native TEXT,outcome TEXT);
    CREATE TABLE IF NOT EXISTS research_attempt_usage(native TEXT PRIMARY KEY,started REAL,seconds REAL,gpuHours REAL,usd REAL);`);
    if (
      !db
        .prepare("PRAGMA table_info(backend_queue)")
        .all()
        .some((col) => col.name === "config")
    )
      db.exec("ALTER TABLE backend_queue ADD COLUMN config TEXT");
  }
  hasOutstandingWork(backend: BackendId) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM backend_queue WHERE backend=? AND phase NOT IN ('succeeded','failed','cancelled','budget-exhausted') LIMIT 1",
      )
      .get(backend);
  }
  pinBackend(backend: Backend) {
    this.db
      .prepare("UPDATE backend_queue SET config=? WHERE backend=? AND config IS NULL")
      .run(JSON.stringify(backend.config), backend.describe().id);
  }
  private assignedBackend(row: Pick<Ticket, "backend" | "config">) {
    const current = this.backends.find((b) => b.describe().id === row.backend);
    return this.restoreBackend && row.config && row.config !== JSON.stringify(current?.config)
      ? this.restoreBackend(JSON.parse(row.config))
      : current;
  }
  backendForTicket(ticket: string) {
    const row = this.db
      .prepare("SELECT backend,config FROM backend_queue WHERE id=?")
      .get(ticket) as Pick<Ticket, "backend" | "config"> | undefined;
    return row && this.assignedBackend(row);
  }
  enqueue(job: Job, priority = 0, retries = 1, hold = false) {
    if (!Number.isFinite(priority) || !Number.isSafeInteger(retries) || retries < 0)
      throw Error("Invalid queue parameters");
    if (!this.backends.some((b) => this.withinBudget(b, job)))
      throw Error("No capable backend within remaining budget");
    const id = NodeCrypto.randomUUID();
    this.db
      .prepare("INSERT INTO backend_queue(id,job,priority,retries,phase) VALUES(?,?,?,?,?)")
      .run(id, JSON.stringify(job), priority, retries, hold ? "held" : "waiting");
    return id;
  }
  private withinBudget(b: Backend, j: Job) {
    try {
      checkJob(b.config, j);
    } catch {
      return false;
    }
    const usage = this.db
      .prepare(`SELECT coalesce(sum(coalesce(u.usd,a.usd)),0) AS reserved FROM backend_attempt a
        LEFT JOIN research_attempt_usage u ON u.native=a.native WHERE a.backend=?`)
      .get(b.describe().id)!;
    return Number(usage.reserved) + cost(b, j) <= b.config.spendCapUsd;
  }
  private choose(j: Job, candidates: readonly Backend[]) {
    const eligible = candidates.flatMap((b) => {
      const d = b.describe();
      if (!d.healthy || !this.withinBudget(b, j)) return [];
      const usage = this.db
        .prepare(
          "SELECT count(*) AS active FROM backend_queue WHERE backend=? AND phase IN ('submitting','active','uncertain','cancel-requested')",
        )
        .get(d.id)!;
      if (Number(usage.active) >= b.config.maxConcurrent) return [];
      const wait =
        ((d.queueDepth ?? 0) + ((d.gpusFree ?? d.gpusTotal) < j.resources.gpus ? 1 : 0)) *
        (b.config.queueMinutesPerJob ?? 1);
      return [{ b, score: cost(b, j) + wait / 60 }];
    });
    return eligible.sort((a, b) => a.score - b.score)[0]?.b;
  }
  private claim(canDispatch: DispatchPolicy) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db
        .prepare("SELECT * FROM backend_queue WHERE phase='waiting' ORDER BY priority DESC,rowid")
        .all() as unknown as Ticket[];
      for (const row of rows) {
        const policy = canDispatch(row.id);
        if (!policy) continue;
        const assigned = row.backend ? this.assignedBackend(row) : undefined;
        const available = row.backend ? (assigned ? [assigned] : []) : this.backends;
        if (!available.length) continue;
        const j: Job = JSON.parse(row.job);
        // A queued job may see new prices or retry policies after backend edits.
        const candidates =
          policy === true
            ? available
            : available.filter((backend) => {
                const retries = Math.min(row.retries, preemptionLimit(backend.config, j.resources));
                return cost(backend, j) * (1 + retries) <= policy.maximumUsd;
              });
        const b = this.choose(j, candidates);
        if (!b) {
          if (!candidates.some((candidate) => this.withinBudget(candidate, j))) {
            this.db
              .prepare("UPDATE backend_queue SET phase='budget-exhausted' WHERE id=?")
              .run(row.id);
          }
          continue;
        }
        const jobId = JobId.make(NodeCrypto.randomUUID());
        this.db
          .prepare(
            "UPDATE backend_queue SET backend=?,native=?,config=?,phase='submitting' WHERE id=?",
          )
          .run(b.describe().id, jobId, JSON.stringify(b.config), row.id);
        const attempt = this.db
          .prepare("INSERT INTO backend_attempt(ticket,backend,usd,native) VALUES(?,?,?,?)")
          .run(row.id, b.describe().id, cost(b, j), jobId).lastInsertRowid;
        this.db.exec("COMMIT");
        return { row, j, b, attempt, jobId };
      }
      this.db.exec("COMMIT");
      return;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  release(ticket: string) {
    this.db
      .prepare("UPDATE backend_queue SET phase='waiting' WHERE id=? AND phase='held'")
      .run(ticket);
  }
  cancel(ticket: string) {
    this.db
      .prepare(
        "UPDATE backend_queue SET phase=CASE WHEN native IS NULL OR phase='waiting' THEN 'cancelled' ELSE 'cancel-requested' END WHERE id=? AND phase IN ('held','waiting','active','submitting','uncertain')",
      )
      .run(ticket);
  }
  private recordUsage(row: Ticket, b: Backend, status: Status, terminal: boolean, now: number) {
    const job: Job = JSON.parse(row.job);
    if (!job.runId || !row.native) return;
    const started = status.startedAt ? Date.parse(status.startedAt) : NaN;
    if (Number.isFinite(started) || status.state === "running")
      this.db
        .prepare(`INSERT OR IGNORE INTO research_attempt_usage(native,started) VALUES(?,?)`)
        .run(row.native, Number.isFinite(started) ? started : now);
    if (!terminal) return;
    const first = this.db
      .prepare("SELECT started FROM research_attempt_usage WHERE native=?")
      .get(row.native);
    const ended = status.endedAt ? Date.parse(status.endedAt) : now;
    const seconds =
      status.elapsedSeconds ??
      (first?.started != null ? Math.max(0, ended - Number(first.started)) / 1000 : undefined);
    if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return;
    const hours = seconds / 3600;
    this.db
      .prepare(`INSERT INTO research_attempt_usage(native,seconds,gpuHours,usd) VALUES(?,?,?,?)
      ON CONFLICT(native) DO UPDATE SET seconds=excluded.seconds,gpuHours=excluded.gpuHours,usd=excluded.usd`)
      .run(
        row.native,
        seconds,
        hours * job.resources.gpus,
        hours *
          (job.resources.gpus * b.config.description.usdPerGpuHour +
            (b.config.baseUsdPerHour ?? 0)),
      );
  }
  async tick(canDispatch: DispatchPolicy = () => true, now = Date.now) {
    const failures: unknown[] = [];
    for (const row of this.db
      .prepare("SELECT * FROM backend_queue WHERE phase='cancel-requested'")
      .all() as unknown as Ticket[]) {
      const backend = this.assignedBackend(row);
      if (!row.native || !backend) continue;
      try {
        const previous = await backend.status(row.native).catch(() => undefined);
        await backend.cancel(row.native);
        const status = await backend.status(row.native).catch(() => previous);
        if (status)
          this.recordUsage(
            row,
            backend,
            {
              ...status,
              elapsedSeconds: status.elapsedSeconds ?? previous?.elapsedSeconds,
              startedAt: status.startedAt ?? previous?.startedAt,
            },
            true,
            now(),
          );
        this.db
          .prepare(
            "UPDATE backend_attempt SET outcome='cancelled' WHERE ticket=? AND native=? AND outcome IS NULL",
          )
          .run(row.id, row.native);
        this.db.prepare("UPDATE backend_queue SET phase='cancelled' WHERE id=?").run(row.id);
      } catch (error) {
        failures.push(error);
      }
    }
    const active = this.db
      .prepare("SELECT * FROM backend_queue WHERE phase IN ('active','submitting','uncertain')")
      .all() as unknown as Ticket[];
    for (const row of active) {
      const b = this.assignedBackend(row);
      if (!b || !row.native) continue;
      let s;
      try {
        s = await b.status(row.native);
      } catch (e) {
        if (row.phase === "active") failures.push(e);
        continue;
      }
      if (row.phase !== "active" && s.state !== "unknown") {
        this.db
          .prepare(
            "UPDATE backend_queue SET phase='active' WHERE id=? AND native=? AND phase IN ('uncertain','submitting')",
          )
          .run(row.id, row.native);
      }
      const terminal = ["succeeded", "failed", "cancelled"].includes(s.state);
      if (!terminal) {
        this.recordUsage(row, b, s, false, now());
        continue;
      }
      const job: Job = JSON.parse(row.job);
      const attempts = this.attempts(row.id).length;
      const retry =
        s.preempted &&
        row.retries > 0 &&
        (!job.runId || preemptionLimit(b.config, job.resources) >= attempts);
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.recordUsage(row, b, s, true, now());
        this.db
          .prepare("UPDATE backend_attempt SET outcome=? WHERE ticket=? AND native=?")
          .run(s.preempted ? "preempted" : s.state, row.id, row.native);
        this.db
          .prepare(
            "UPDATE backend_queue SET phase=?,retries=retries-? WHERE id=? AND native=? AND phase='active'",
          )
          .run(retry ? "waiting" : s.state, retry ? 1 : 0, row.id, row.native);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
    for (let claim = this.claim(canDispatch); claim; claim = this.claim(canDispatch)) {
      const { row, b, j, attempt, jobId } = claim;
      try {
        const native = await b.submit(j, jobId, row.native ?? undefined);
        this.db.exec("BEGIN IMMEDIATE");
        try {
          this.db.prepare("UPDATE backend_attempt SET native=? WHERE rowid=?").run(native, attempt);
          this.db
            .prepare(
              "UPDATE backend_queue SET phase='active',native=? WHERE id=? AND native=? AND phase='submitting'",
            )
            .run(native, row.id, jobId);
          this.db.exec("COMMIT");
        } catch (e) {
          this.db.exec("ROLLBACK");
          throw e;
        }
      } catch (e) {
        if (isJobStagingError(e)) {
          this.db.exec("BEGIN IMMEDIATE");
          try {
            this.db
              .prepare(
                "UPDATE backend_attempt SET outcome='staging-failed',usd=0,native=NULL WHERE rowid=?",
              )
              .run(attempt);
            this.db
              .prepare(`UPDATE backend_queue SET native=?,phase=CASE WHEN phase='cancel-requested' THEN 'cancelled' ELSE 'failed' END
                WHERE id=? AND native=? AND phase IN ('submitting','cancel-requested')`)
              .run(row.native, row.id, jobId);
            this.db.exec("COMMIT");
          } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
          }
          failures.push(e);
          continue;
        }
        // A lost submit response may still have started a billed job.
        this.db
          .prepare(
            "UPDATE backend_queue SET phase='uncertain' WHERE id=? AND native=? AND phase='submitting'",
          )
          .run(row.id, jobId);
        failures.push(e);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Backend operations failed");
  }
  attempts(ticket: string) {
    return this.db
      .prepare(
        `SELECT a.backend,a.usd AS reservedUsd,a.native,a.outcome,u.gpuHours,u.usd
          FROM backend_attempt a LEFT JOIN research_attempt_usage u ON u.native=a.native
          WHERE a.ticket=? ORDER BY a.rowid`,
      )
      .all(ticket);
  }
  status(ticket: string) {
    return this.db
      .prepare("SELECT phase,backend,native,retries FROM backend_queue WHERE id=?")
      .get(ticket);
  }
}
