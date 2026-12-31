import type * as NodeSqlite from "node:sqlite";
import { ResearchActivity, type ResearchActivityQuery } from "@t3tools/contracts/research";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownSync(ResearchActivity);
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));
export const activityHourMs = 60 * 60 * 1000;
const eligible = (project: string) =>
  `EXISTS(SELECT 1 FROM research_project_visibility v WHERE v.project=${project} AND v.archived=0)`;
const state = (alias: string) => `json_extract(${alias}.payload,'$.state')`;
const status = (alias: string) => `json_extract(${alias}.payload,'$.status')`;
const created = (alias: string) => `json_extract(${alias}.payload,'$.createdAt')`;
const loop = (alias: string) => `json_extract(${alias}.payload,'$.kind')='hillclimb'`;
const runningLoop = (alias: string) =>
  `${status(alias)}='running' AND coalesce(json_extract(${alias}.payload,'$.paused'),0)=0`;

const details = `
  SELECT owner.project AS researchProjectId, owner.thread AS threadId, owner.node AS nodeId,
    owner.branch AS branchId, owner.status, g.id AS gateId, coalesce(json_extract(g.payload,'$.kind'),
      CASE WHEN owner.root=1 AND EXISTS(
        SELECT 1 FROM findings f WHERE f.project=owner.project
          AND json_extract(f.payload,'$.status') IN ('critic-passed','critic-broken')
      ) THEN 'claims' END) AS gateKind,
    (SELECT json_extract(r.payload,'$.number') FROM runs r
      WHERE r.project=owner.project AND r.branch=owner.branch
      ORDER BY json_extract(r.payload,'$.number') DESC,r.id DESC LIMIT 1) AS runNumber`;
const joinGate = `LEFT JOIN gates g ON g.project=owner.project AND g.id=(
  SELECT candidate.id FROM gates candidate
  LEFT JOIN research_reservations res ON res.gate=candidate.id
  LEFT JOIN runs r ON r.id=res.run AND r.project=candidate.project
  WHERE candidate.project=owner.project AND ${status("candidate")}='open'
    AND (owner.root=1 OR candidate.node=owner.node OR
      (candidate.node IS NULL AND r.branch=owner.branch AND (owner.node IS NULL OR r.node IS NULL OR r.node=owner.node)))
  ORDER BY ${created("candidate")},candidate.id LIMIT 1)`;

function omitNulls(row: Record<string, unknown>) {
  const projected: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) {
    if (value === null) continue;
    projected[field] =
      typeof value === "string" && ["role", "task", "model", "title", "change"].includes(field)
        ? value.slice(0, 160).toWellFormed()
        : value;
  }
  return projected;
}

export function makeActivityQuery(db: NodeSqlite.DatabaseSync) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS activity_sessions_launched ON research_sessions(launched,project,node);
    CREATE INDEX IF NOT EXISTS activity_project_sessions ON research_sessions(project,launched,started_at DESC,node);
    CREATE INDEX IF NOT EXISTS activity_project_thread ON projects(json_extract(payload,'$.threadId'));
    CREATE INDEX IF NOT EXISTS activity_branch_thread ON branches(json_extract(payload,'$.threadId'), project);
    CREATE INDEX IF NOT EXISTS activity_loops ON branches(json_extract(payload,'$.kind'), json_extract(payload,'$.status'));
    CREATE INDEX IF NOT EXISTS activity_branch_status ON branches(json_extract(payload,'$.status'),project);
    CREATE INDEX IF NOT EXISTS activity_node_status ON workflow_nodes(json_extract(payload,'$.status'),project,branch);
    CREATE INDEX IF NOT EXISTS activity_finding_status ON findings(json_extract(payload,'$.status'),project);
    CREATE INDEX IF NOT EXISTS activity_job_state ON jobs(json_extract(payload,'$.state'), project);
    CREATE INDEX IF NOT EXISTS activity_runs_recent ON runs(json_extract(payload,'$.createdAt') DESC,id DESC);
    CREATE INDEX IF NOT EXISTS activity_branch_run_number ON runs(project,branch,json_extract(payload,'$.number') DESC,id DESC);
    CREATE INDEX IF NOT EXISTS activity_open_gates ON gates(json_extract(payload,'$.status'), json_extract(payload,'$.createdAt'), id);
    CREATE INDEX IF NOT EXISTS activity_holdout ON run_metrics(run,name,step DESC) WHERE split='holdout';
  `);
  const counts = db.prepare(`SELECT
    (SELECT count(*) FROM research_sessions s JOIN workflow_nodes n ON n.project=s.project AND n.id=s.node
      WHERE s.launched=1 AND ${status("n")}='running' AND ${eligible("s.project")}) AS runningAgents,
    (SELECT count(*) FROM branches b WHERE ${loop("b")} AND ${runningLoop("b")} AND ${eligible("b.project")}) AS runningLoops,
    (SELECT count(*) FROM jobs j WHERE ${state("j")}='running' AND ${eligible("j.project")}) AS runningJobs,
    (SELECT count(*) FROM jobs j WHERE ${state("j")}='queued' AND ${eligible("j.project")}) AS queuedJobs`);
  const threads = db.prepare(`
    WITH requested AS (SELECT DISTINCT value AS thread FROM json_each(?)),
    roots AS (
      SELECT q.thread,p.id AS project FROM requested q
      JOIN projects p ON json_extract(p.payload,'$.threadId')=q.thread
      WHERE ${eligible("p.id")}
    ),
    owners AS (
      SELECT root.thread,root.project,NULL AS node,NULL AS branch,
        (SELECT CASE
          WHEN max(state IN ('pending','running','waiting-gate','waiting-question')) THEN 'running'
          WHEN max(state='failed') THEN 'failed'
          WHEN max(state IN ('done','promoted')) THEN 'done'
          WHEN max(state='pruned') THEN 'pruned'
          WHEN max(state='skipped') THEN 'skipped'
          ELSE 'done' END
         FROM (
           SELECT ${status("n")} AS state FROM workflow_nodes n WHERE n.rowid IN (
             SELECT max(rowid) FROM workflow_nodes WHERE project=root.project
             GROUP BY json_extract(payload,'$.key'),branch
           )
           UNION ALL
           SELECT ${status("b")} FROM branches b WHERE b.project=root.project
             AND (${status("b")}!='running' OR ${runningLoop("b")})
         )) AS status,1 AS root,NULL AS workStartedAt,NULL AS workEndedAt
      FROM roots root
      WHERE NOT EXISTS(SELECT 1 FROM research_sessions s WHERE s.thread=root.thread)
        AND NOT EXISTS(SELECT 1 FROM branches b
          WHERE json_extract(b.payload,'$.threadId')=root.thread AND ${eligible("b.project")})
      UNION ALL
      SELECT s.thread,s.project,s.node,coalesce(n.branch,(
        SELECT b.id FROM branches b WHERE b.project=s.project AND json_extract(b.payload,'$.threadId')=s.thread
        ORDER BY b.id LIMIT 1
      )) AS branch,${status("n")} AS status,EXISTS(SELECT 1 FROM roots WHERE thread=s.thread AND project=s.project) AS root,
        coalesce(s.started_at,json_extract(n.payload,'$.startedAt')) AS workStartedAt,
        json_extract(n.payload,'$.endedAt') AS workEndedAt
      FROM requested q JOIN research_sessions s ON s.thread=q.thread
      JOIN workflow_nodes n ON n.project=s.project AND n.id=s.node
      WHERE ${eligible("s.project")}
      UNION ALL
      SELECT q.thread,b.project,NULL,b.id,
        CASE WHEN ${status("b")} IN ('running','failed','pruned','skipped') THEN ${status("b")} ELSE 'done' END,
        EXISTS(SELECT 1 FROM roots WHERE thread=q.thread AND project=b.project) AS root,
        NULL,NULL
      FROM requested q JOIN branches b ON json_extract(b.payload,'$.threadId')=q.thread
      WHERE ${eligible("b.project")} AND NOT EXISTS(SELECT 1 FROM research_sessions s WHERE s.thread=q.thread)
        AND b.rowid=(SELECT preferred.rowid FROM branches preferred
          WHERE json_extract(preferred.payload,'$.threadId')=q.thread AND ${eligible("preferred.project")}
          ORDER BY preferred.project,preferred.id LIMIT 1)
    )
    ${details}, owner.workStartedAt,
      coalesce(owner.workEndedAt,CASE WHEN owner.status IN ('waiting-gate','waiting-question') THEN ${created("g")} END) AS workEndedAt
    FROM owners owner ${joinGate} ORDER BY owner.thread`);
  const metric = db.prepare(`
    SELECT json_extract(r.payload,'$.number') AS runNumber, r.id AS runId, m.name, m.value, m.step, m.split
    FROM branches b
    JOIN runs r ON r.project=b.project AND r.branch=b.id
    JOIN run_specs sp ON sp.run=r.id AND sp.hash=json_extract(b.payload,'$.spec.specHash')
    JOIN run_metrics m ON m.rowid=(
      SELECT last.rowid FROM run_metrics last
      WHERE last.run=r.id AND last.name=json_extract(b.payload,'$.spec.metric') AND last.split='holdout'
      ORDER BY last.step DESC,last.rowid DESC LIMIT 1
    )
    WHERE b.project=? AND b.id=? AND length(m.name)<=160
      AND ${status("r")}='finished' AND json_extract(r.payload,'$.verdict')='keep'
      AND json_extract(r.payload,'$.integrity') IN ('trusted','preliminary')
    ORDER BY CASE json_extract(b.payload,'$.spec.higherIsBetter') WHEN 1 THEN -m.value ELSE m.value END,r.id
    LIMIT 1`);
  const agents = db.prepare(`
    WITH owners AS MATERIALIZED (
      SELECT s.project,s.thread,s.node,n.branch,${status("n")} AS status,
        substr(coalesce(json_extract(n.payload,'$.agent'),''),1,160) AS role,
        0 AS root,
        substr(json_extract(n.payload,'$.title'),1,160) AS task,
        coalesce(s.started_at,json_extract(n.payload,'$.startedAt')) AS startedAt,
        coalesce(json_extract(n.payload,'$.endedAt'),s.started_at,json_extract(n.payload,'$.startedAt')) AS updatedAt
      FROM research_sessions s JOIN workflow_nodes n ON n.project=s.project AND n.id=s.node
      WHERE s.launched=1 AND ${eligible("s.project")}
      ORDER BY status NOT IN ('waiting-gate','waiting-question'),updatedAt DESC,s.node
      LIMIT 50
    )
    ${details}, owner.role, owner.task, owner.startedAt, substr(route.model,1,160) AS model
    FROM owners owner ${joinGate} LEFT JOIN research_routes route ON route.thread=owner.thread
    ORDER BY owner.status NOT IN ('waiting-gate','waiting-question'),owner.updatedAt DESC,owner.node`);
  const oldestGate = db.prepare(`SELECT g.project AS researchProjectId,g.id AS gateId FROM gates g
    WHERE ${status("g")}='open' AND ${eligible("g.project")} ORDER BY ${created("g")},g.id LIMIT 1`);
  const hourlyRuns = db.prepare(`SELECT substr(${created("r")},1,13) AS hour,count(*) AS count
    FROM runs r WHERE ${created("r")}>=? AND ${created("r")}<? AND ${eligible("r.project")} GROUP BY hour`);
  const loops =
    db.prepare(`SELECT b.project AS researchProjectId,b.id AS branchId,${status("b")} AS status,
      substr(json_extract(b.payload,'$.title'),1,160) AS title,json_extract(b.payload,'$.paused') AS paused
    FROM branches b WHERE ${loop("b")} AND ${eligible("b.project")}
    ORDER BY ${status("b")}!='running',b.id,b.project LIMIT 50`);
  const jobs =
    db.prepare(`SELECT j.project AS researchProjectId,j.id AS jobId,j.run AS runId,${state("j")} AS state,
      json_extract(j.payload,'$.backendId') AS backendId,json_extract(j.payload,'$.gpus') AS gpus,
      json_extract(j.payload,'$.startedAt') AS startedAt
    FROM jobs j WHERE ${eligible("j.project")}
    ORDER BY ${state("j")} NOT IN ('queued','running'),
      coalesce(json_extract(j.payload,'$.endedAt'),json_extract(j.payload,'$.startedAt')) DESC,j.id,j.project LIMIT 50`);
  const recentRuns =
    db.prepare(`SELECT r.project AS researchProjectId,r.branch AS branchId,r.id AS runId,
      json_extract(r.payload,'$.number') AS number,substr(json_extract(r.payload,'$.change'),1,160) AS change,
      json_extract(r.payload,'$.verdict') AS verdict,${status("r")} AS status,${created("r")} AS createdAt
    FROM runs r WHERE ${eligible("r.project")} ORDER BY ${created("r")} DESC,r.id DESC LIMIT 50`);
  const fleetSessions = db.prepare(`
    WITH candidates AS (
      SELECT g.project,'gate:'||g.id AS id,json_extract(g.payload,'$.title') AS title,
        'waiting-question' AS groupKey,NULL AS findingId,NULL AS branchId,${created("g")} AS updatedAt
      FROM gates g WHERE ${status("g")}='open'
        AND (json_extract(g.payload,'$.kind')!='claims' OR NOT EXISTS(
          SELECT 1 FROM findings f WHERE f.project=g.project AND ${status("f")} IN ('critic-passed','critic-broken')
        ))
      UNION ALL
      SELECT f.project,'finding:'||f.id,json_extract(f.payload,'$.label'),
        'ready-review',f.id,NULL,NULL FROM findings f WHERE ${status("f")} IN ('critic-passed','critic-broken')
      UNION ALL
      SELECT n.project,'node:'||n.id,json_extract(n.payload,'$.title'),
        'running',NULL,n.branch,json_extract(n.payload,'$.startedAt')
      FROM workflow_nodes n WHERE ${status("n")}='running'
      UNION ALL
      SELECT b.project,'branch:'||b.id,json_extract(b.payload,'$.title'),
        'running',NULL,b.id,NULL
      FROM branches b WHERE ${runningLoop("b")}
        AND NOT EXISTS(SELECT 1 FROM workflow_nodes n WHERE n.project=b.project AND n.branch=b.id AND ${status("n")}='running')
      UNION ALL
      SELECT p.id,'project:'||p.id,json_extract(p.payload,'$.title'),
        'done',NULL,NULL,NULL
      FROM projects p WHERE EXISTS(SELECT 1 FROM workflow_nodes n WHERE n.project=p.id)
        AND NOT EXISTS(SELECT 1 FROM workflow_nodes n WHERE n.project=p.id AND ${status("n")} IN ('pending','running','waiting-gate','waiting-question'))
        AND NOT EXISTS(SELECT 1 FROM branches b WHERE b.project=p.id AND ${runningLoop("b")})
        AND NOT EXISTS(SELECT 1 FROM gates g WHERE g.project=p.id AND ${status("g")}='open')
        AND NOT EXISTS(SELECT 1 FROM findings f WHERE f.project=p.id AND ${status("f")} IN ('critic-passed','critic-broken'))
    ), ranked AS (
      SELECT substr(c.id,1,160) AS id,json_extract(p.payload,'$.projectId') AS projectId,
        substr(c.title,1,160) AS title,c.groupKey AS "group",c.findingId,c.branchId,
        row_number() OVER (PARTITION BY c.groupKey
          ORDER BY coalesce(c.updatedAt,json_extract(p.payload,'$.updatedAt')) DESC,c.id) AS rank
      FROM candidates c JOIN projects p ON p.id=c.project WHERE ${eligible("c.project")}
    )
    SELECT id,projectId,title,"group",findingId,branchId FROM ranked WHERE rank<=20 ORDER BY "group",rank
  `);
  const dailySpend = db.prepare(`
    SELECT count(*) AS runs,min(${created("r")}) AS firstAt,
      coalesce(sum(json_extract(r.payload,'$.llmUsd')),0) AS llmUsd,
      coalesce(sum(coalesce(json_extract(r.payload,'$.computeUsd'),
        max(0,c.usd-json_extract(r.payload,'$.llmUsd')))),0) AS computeUsd
    FROM runs r LEFT JOIN costs c ON c.run=r.id
    WHERE ${created("r")}>=? AND ${created("r")}<=? AND ${eligible("r.project")}
  `);
  const runningGpus = db.prepare(`
    SELECT coalesce(sum(coalesce(json_extract(j.payload,'$.gpus'),json_extract(sp.payload,'$.resources.gpus'))),0) AS total
    FROM jobs j LEFT JOIN run_specs rs ON rs.run=j.run
    LEFT JOIN specs sp ON sp.project=rs.project AND sp.branch=rs.branch AND sp.hash=rs.hash
    WHERE ${state("j")}='running' AND ${eligible("j.project")}
  `);
  const unpricedGpuHours = db.prepare(`
    SELECT json_extract(r.payload,'$.backendId') AS backendId,
      sum(json_extract(r.payload,'$.gpuHours')) AS gpuHours
    FROM runs r LEFT JOIN costs c ON c.run=r.id
    WHERE ${created("r")}>=? AND ${created("r")}<=? AND ${eligible("r.project")}
      AND c.run IS NULL AND json_extract(r.payload,'$.computeUsd') IS NULL AND json_extract(r.payload,'$.gpuHours')>0
      AND json_extract(r.payload,'$.backendId') IS NOT NULL
    GROUP BY backendId ORDER BY gpuHours DESC,backendId LIMIT 50
  `);
  return (query: ResearchActivityQuery, now: number) => {
    const metrics = new Map<string, ReturnType<typeof omitNulls> | undefined>();
    const badges = threads
      .all(JSON.stringify(query.threadIds))
      .map(({ workStartedAt, workEndedAt, ...data }) => {
        const { researchProjectId, branchId } = data;
        const row = query.includeWorked ? { ...data, workStartedAt, workEndedAt } : data;
        if (typeof researchProjectId !== "string" || typeof branchId !== "string")
          return omitNulls(row);
        const key = JSON.stringify([researchProjectId, branchId]);
        if (!metrics.has(key)) {
          const result = metric.get(researchProjectId, branchId);
          metrics.set(
            key,
            result && String(result.name).length <= 160 ? omitNulls(result) : undefined,
          );
        }
        const best = metrics.get(key);
        if (!best) return omitNulls(row);
        const { runNumber, ...score } = best;
        return { ...omitNulls(row), runNumber, metric: score };
      });
    const base = { ...counts.get(), threads: badges };
    switch (query.view) {
      case "fleet": {
        const start = iso(now - 24 * activityHourMs);
        const end = iso(now);
        const spend = dailySpend.get(start, end);
        return decode({
          ...base,
          fleet: {
            sessions: fleetSessions.all().map(omitNulls),
            runs: spend?.runs ?? 0,
            gpusInUse: runningGpus.get()?.total ?? 0,
            ...(typeof spend?.firstAt === "string" ? { firstRunAt: spend.firstAt } : {}),
            llmUsd: spend?.llmUsd ?? 0,
            computeUsd: spend?.computeUsd ?? 0,
            unpricedGpuHours: unpricedGpuHours.all(start, end),
          },
        });
      }
      case "agents": {
        const currentHour = Math.floor(now / activityHourMs) * activityHourMs;
        const end = iso(currentHour + activityHourMs);
        const start = currentHour - 23 * activityHourMs;
        const buckets = new Map(
          hourlyRuns.all(iso(start), end).map((row) => [row.hour, Number(row.count)]),
        );
        const openGate = oldestGate.get();
        return decode({
          ...base,
          agents: agents.all().map(omitNulls),
          ...(openGate ? { openGate } : {}),
          hourlyRuns: Array.from({ length: 24 }, (_, i) => {
            const hourStart = iso(start + i * activityHourMs);
            return { hourStart, count: buckets.get(hourStart.slice(0, 13)) ?? 0 };
          }),
        });
      }
      case "loops":
        return decode({
          ...base,
          loops: loops.all().map(({ paused, ...row }) => ({
            ...omitNulls(row),
            ...(paused === null ? {} : { paused: Boolean(paused) }),
          })),
        });
      case "compute":
        return decode({ ...base, jobs: jobs.all().map(omitNulls) });
      case "log":
        return decode({ ...base, recentRuns: recentRuns.all().map(omitNulls) });
      default:
        return decode(base);
    }
  };
}
