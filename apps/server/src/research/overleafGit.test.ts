// oxlint-disable effecttsgo/node-builtin-import -- Local Git fixture exercises real bare repository transactions without a network.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Crypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ResearchProjectId, type ResearchOverleafRequest } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import * as Ledger from "./ResearchLedgerService.ts";
import * as Report from "./ResearchReportService.ts";
import { overleafId, syncManuscript } from "./overleafGit.ts";

it.effect("unlink keeps the pulled copy and prevents publication against an old link", () =>
  Effect.gen(function* () {
    const store = yield* Ledger.ResearchLedgerService;
    const reports = yield* Report.ResearchReportService;
    const { project } = store.ledger.ensureProject(
      ProjectId.make("local"),
      "Project",
      "2026-01-01T00:00:00.000Z",
    );
    const request = { researchProjectId: project.id, remote: "abcdef012345678901234567" };
    store.db.prepare("INSERT INTO research_project_visibility VALUES(?,0)").run(project.id);
    store.db
      .prepare("INSERT INTO research_overleaf VALUES(?,?,?,?)")
      .run(project.id, request.remote, "baseline", "coauthor edits");
    expect(yield* reports.syncOverleaf({ ...request, action: "status" })).toMatchObject({
      remote: request.remote,
      saved: "coauthor edits",
    });
    yield* reports.syncOverleaf({ ...request, action: "unlink" });
    const status = yield* reports.syncOverleaf({ researchProjectId: project.id, action: "status" });
    expect(status.remote).toBeUndefined();
    expect(status.saved).toBe("coauthor edits");
    yield* reports.syncOverleaf({ ...request, action: "publish", replace: true }).pipe(Effect.flip);
  }).pipe(
    Effect.provide(
      Report.layer.pipe(
        Layer.provideMerge(Ledger.layer),
        Layer.provide(
          ServerConfig.layerTest(".", { prefix: "research-overleaf-test-" }).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, Crypto.layer)),
          ),
        ),
      ),
    ),
  ),
);

it("accepts only Overleaf Cloud project links or IDs", () => {
  const id = "abcdef012345678901234567";
  expect(overleafId(id)).toBe(id);
  expect(overleafId("https://www.overleaf.com/project/" + id)).toBe(id);
  expect(overleafId("https://git@git.overleaf.com/" + id)).toBe(id);
  expect(overleafId("https://git.overleaf.com.example.org/" + id)).toBeUndefined();
  expect(overleafId("https://git.overleaf.com/" + id + "/../other")).toBeUndefined();
});

it("protects remote files, merges edits, and refuses stale or unconfirmed publication", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "overleaf-fixture-"));
  const origin = NodePath.join(root, "project.git");
  const exec = NodeUtil.promisify(NodeChildProcess.execFile);
  const git = async (...args: string[]) =>
    (
      await exec(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "user.name=Research",
          "-c",
          "user.email=test@example.invalid",
          "-c",
          "commit.gpgSign=false",
          ...args,
        ],
        { cwd: root },
      )
    ).stdout;
  const researchProjectId = ResearchProjectId.make("paper");
  const run = async (
    action: ResearchOverleafRequest["action"],
    manuscript: string,
    source?: string,
    revision?: string,
    replace?: boolean,
  ) =>
    syncManuscript(
      await NodeFSP.mkdtemp(NodePath.join(root, "sync-")),
      { url: origin },
      { action, researchProjectId, revision, replace },
      manuscript,
      source,
      new AbortController().signal,
    );
  const source = "introduction\nunchanged line\nfindings\n";
  const collaborator = source.replace("introduction", "coauthor");
  const generated = source.replace("findings", "new findings");
  try {
    await git("init", "-b", "master", ".");
    await NodeFSP.writeFile(NodePath.join(root, "main.tex"), "untouched");
    await git("add", "main.tex");
    await git("commit", "-m", "original");
    await git("clone", "--bare", ".", origin);
    const review = await run("review", source);
    expect(review.existing).toBeUndefined();
    await run("publish", source, undefined, review.revision);
    expect(await git("--git-dir", origin, "show", "master:main.tex")).toBe("untouched");
    expect(await git("--git-dir", origin, "show", "master:mulagent.tex")).toBe(source);

    const old = await run("review", generated, source);
    await git("pull", "--ff-only", origin, "master");
    await NodeFSP.writeFile(NodePath.join(root, "mulagent.tex"), collaborator);
    await git("commit", "-am", "coauthor");
    await git("push", origin, "master");
    await expect(run("publish", generated, source, old.revision, true)).rejects.toThrow("changed");
    const next = await run("review", generated, source);
    expect(next.proposed).toBe("coauthor\nunchanged line\nnew findings\n");
    await expect(run("publish", generated, source, next.revision)).rejects.toThrow("confirm");
    await expect(run("publish", source, source, next.revision, true)).rejects.toThrow("changed");
    const conflict = await run("review", source.replace("introduction", "edited"), source);
    expect(conflict.proposed).toBeUndefined();
    expect(await git("--git-dir", origin, "show", "master:mulagent.tex")).toBe(collaborator);
    expect((await run("pull", generated, source, next.revision)).existing).toBe(collaborator);
    await run("publish", generated, source, next.revision, true);
    expect(await git("--git-dir", origin, "show", "master:mulagent.tex")).toBe(next.proposed);
  } finally {
    await NodeFSP.rm(root, { force: true, recursive: true });
  }
});
