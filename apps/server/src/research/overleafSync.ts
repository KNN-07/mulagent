import type { ResearchOverleafRequest, ResearchOverleafState } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { researchManuscript } from "@t3tools/research-report";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import type { ResearchLedgerService } from "./ResearchLedgerService.ts";
import { overleafId, syncManuscript } from "./overleafGit.ts";

export const makeOverleafSync = Effect.fn("ResearchReportService.makeOverleafSync")(function* (
  store: ResearchLedgerService["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const lock = yield* Semaphore.make(1);
  const { db } = store;
  db.exec(`CREATE TABLE IF NOT EXISTS research_overleaf(
    project TEXT PRIMARY KEY REFERENCES projects(id), remote TEXT, source TEXT, saved TEXT)`);
  const read = db.prepare(`SELECT o.remote, o.source, o.saved FROM research_project_visibility v
    LEFT JOIN research_overleaf o ON o.project=v.project WHERE v.project=? AND v.archived=0`);
  const token = yield* Config.Redacted("OVERLEAF_GIT_TOKEN").pipe(
    Effect.option,
    Effect.map(Option.filter((secret) => Redacted.value(secret).trim().length > 0)),
    Effect.map(Option.getOrUndefined),
  );
  const isResearchError = Schema.is(ResearchOperationError);
  return Effect.fn("ResearchReportService.syncOverleaf")(
    function* (
      input: ResearchOverleafRequest,
    ): Effect.fn.Return<ResearchOverleafState, ResearchOperationError, Scope.Scope> {
      const project = input.researchProjectId;
      const row = read.get(project);
      if (!row)
        return yield* new ResearchOperationError({ operation: "Research project unavailable" });
      const saved = typeof row.saved === "string" ? row.saved : undefined;
      const linked = typeof row.remote === "string" ? row.remote : undefined;
      const source = typeof row.source === "string" ? row.source : undefined;
      const configured = !!token;
      if (input.action === "status") return { configured, remote: linked, saved };
      const remote = overleafId(input.remote ?? "");
      if (!remote || (linked && remote !== linked) || (!linked && input.action !== "review"))
        return yield* new ResearchOperationError({
          operation: "Check the Overleaf project URL or ID and current link",
        });
      if (input.action === "unlink") {
        db.prepare("UPDATE research_overleaf SET remote=NULL,source=NULL WHERE project=?").run(
          project,
        );
        return { configured, saved };
      }
      if (!token)
        return yield* new ResearchOperationError({
          operation: "Overleaf Git token not configured",
        });
      const snapshot = yield* Effect.try({
        try: () => store.snapshot(project),
        catch: (cause) =>
          new ResearchOperationError({ operation: "Read Overleaf manuscript", cause }),
      });
      const approved = snapshot.findings.some((finding) => finding.status === "approved");
      if (input.action === "publish" && !approved)
        return yield* new ResearchOperationError({
          operation: "Approve a finding before publishing",
        });
      const generated = researchManuscript(snapshot);
      const cwd = yield* fs
        .makeTempDirectoryScoped({ prefix: "mulagent-overleaf-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ResearchOperationError({ operation: "Prepare Overleaf repository", cause }),
          ),
        );
      const review = yield* Effect.tryPromise({
        try: (signal) =>
          syncManuscript(
            cwd,
            { url: `https://git.overleaf.com/${remote}`, token: Redacted.value(token).trim() },
            input,
            generated,
            source,
            signal,
          ),
        catch: (cause) =>
          isResearchError(cause)
            ? cause
            : new ResearchOperationError({
                operation: "Overleaf Git failed. Check project access and refresh before retrying",
              }),
      });
      if (input.action === "review") {
        if (!linked)
          db.prepare(`INSERT INTO research_overleaf(project,remote) VALUES(?,?)
        ON CONFLICT(project) DO UPDATE SET remote=excluded.remote`).run(project, remote);
        return { configured, remote, saved, review: { ...review, approved } };
      }
      const copy = input.action === "pull" ? review.existing : review.proposed;
      if (copy === undefined)
        return yield* new ResearchOperationError({
          operation: "Overleaf has no mulagent.tex file to pull",
        });
      const base = input.action === "publish" ? generated : (source ?? generated);
      db.prepare("UPDATE research_overleaf SET source=?,saved=? WHERE project=?").run(
        base,
        copy,
        project,
      );
      return { configured, remote, saved: copy };
    },
    Effect.scoped,
    lock.withPermits(1),
  );
});
