import {
  ResearchSnapshot,
  ResearchSurvey,
  type ResearchProjectId,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { execute } from "@t3tools/research-backends";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ResearchLedgerService from "./ResearchLedgerService.ts";

const evidenceRef = "refs/mulagent/evidence";
const sourceRef = "refs/heads/research-import";
const maxBundleBytes = 512n * 1024n * 1024n;
const maxEvidenceBytes = 2 * 1024 * 1024;
const manifestSchema = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), snapshot: ResearchSnapshot }),
);
const decodeManifest = Schema.decodeUnknownSync(manifestSchema);
const encodeManifest = Schema.encodeEffect(manifestSchema);
const isResearchError = Schema.is(ResearchOperationError);
const readSurvey = Schema.decodeUnknownOption(ResearchSurvey);

function portableSnapshot(s: ResearchSnapshot): ResearchSnapshot {
  const { threadId: _thread, hasImportedEvidence: _imported, ...project } = s.project;
  const survey = s.stageArtifacts?.findLast((entry) => entry.kind === "survey");
  const surveyOutput = survey && Option.getOrUndefined(readSurvey(survey.output));
  return {
    project,
    nodes: s.nodes.map(({ summary: _summary, ...node }) => node),
    branches: s.branches.map(({ threadId: _id, gitBranch: _name, spec, ...branch }) => ({
      ...branch,
      ...(spec
        ? {
            spec: {
              ...spec,
              command: "[omitted]",
              editable: [],
              resources: { gpus: spec.resources.gpus, hours: spec.resources.hours },
              lockedEval: spec.lockedEval && { path: "[omitted]", commit: spec.lockedEval.commit },
            },
          }
        : {}),
    })),
    runs: s.runs.map(({ backendId: _backend, jobId: _job, ...run }) => ({
      ...run,
      trackerUrls: [],
    })),
    metrics: s.metrics,
    findings: s.findings.filter((finding) => finding.status === "approved"),
    leanClaims: s.leanClaims.filter((claim) => claim.statementApproved),
    literature: (s.literature ?? []).map(({ url: _url, bibtex: _bibtex, ...paper }) => paper),
    stageArtifacts:
      survey && surveyOutput
        ? [{ nodeId: survey.nodeId, kind: "survey", output: surveyOutput }]
        : [],
    gates: [],
    jobs: [],
    backends: [],
    workflowStepTotal: s.workflowStepTotal,
    workflowStepCompleted: s.workflowStepCompleted,
  };
}

const fail = (operation: string) => new ResearchOperationError({ operation });
const runRefs = (snapshot: ResearchSnapshot) => {
  const refs = new Map<string, string>();
  const branches = new Set(snapshot.branches.map((b) => b.id));
  const runs = new Set(snapshot.runs.map((run) => run.id));
  if (
    branches.size !== snapshot.branches.length ||
    runs.size !== snapshot.runs.length ||
    snapshot.branches.some((branch) => branch.researchProjectId !== snapshot.project.id) ||
    snapshot.runs.some(
      (run) => run.researchProjectId !== snapshot.project.id || !branches.has(run.branchId),
    ) ||
    snapshot.metrics.some((metric) => !runs.has(metric.runId) || !Number.isFinite(metric.value)) ||
    snapshot.findings.some(
      (finding) =>
        finding.researchProjectId !== snapshot.project.id ||
        finding.evidenceRunIds.some((id) => !runs.has(id)),
    )
  )
    throw fail("inconsistent research evidence");
  for (const run of snapshot.runs) {
    if (!run.sourceRef && !run.sourceCommit) continue;
    if (
      !/^[a-zA-Z0-9_-]{1,100}$/.test(run.id) ||
      run.sourceRef !== "refs/t3/research/" + run.id ||
      !run.sourceCommit ||
      !/^[0-9a-f]{40}$/.test(run.sourceCommit)
    )
      throw fail("invalid research checkpoint");
    refs.set(run.sourceRef, run.sourceCommit);
  }
  return refs;
};

const git = Effect.fn("ResearchBundle.git")(function* (
  root: string,
  args: readonly string[],
  stdin?: string,
) {
  return yield* Effect.tryPromise({
    try: (signal) =>
      execute(
        "git",
        ["-C", root, "-c", "core.hooksPath=/dev/null", "-c", "fetch.fsckObjects=true", ...args],
        stdin,
        signal,
        {
          GIT_ALLOW_PROTOCOL: "",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      ),
    catch: () => fail("could not verify the repository or research bundle"),
  }).pipe(Effect.timeout("90 seconds"));
});

function parseRefs(output: string) {
  const refs = new Map<string, string>();
  for (const line of output.trimEnd().split("\n")) {
    const pair =
      /^([0-9a-f]{40}) (refs\/(?:heads\/research-import|mulagent\/evidence|t3\/research\/[a-zA-Z0-9_-]{1,100}))$/.exec(
        line,
      );
    if (!pair || refs.has(pair[2]!)) throw fail("unexpected reference in research bundle");
    refs.set(pair[2]!, pair[1]!);
  }
  if (!refs.has(sourceRef) || !refs.has(evidenceRef)) throw fail("not a MulAgent bundle");
  return refs;
}

function createRefs(refs: ReadonlyMap<string, string>) {
  return Array.from(refs, ([ref, sha]) => "create " + ref + " " + sha + "\n").join("");
}

const safeError = (error: unknown) =>
  isResearchError(error) ? error : fail("could not prepare the research bundle on this machine");

export const makeBundleActions = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectStoreV2;
  const store = yield* ResearchLedgerService.ResearchLedgerService;
  const config = yield* ServerConfig;
  const checkFile = Effect.fn("ResearchBundle.checkFile")(function* (file: string) {
    const info = yield* fs.lstat(file);
    if (info.type !== "File" || info.size > maxBundleBytes)
      return yield* fail("expected a regular Git bundle up to 512 MiB");
  });
  const exportBundle = Effect.fn("ResearchWorkflowService.exportBundle")(
    function* (id: ResearchProjectId) {
      const live = yield* Effect.try({
        try: () => store.snapshot(id),
        catch: () => fail("unknown research project"),
      });
      const row = yield* projects.get(live.project.projectId);
      if (Option.isNone(row) || row.value.archivedAt || row.value.deletedAt)
        return yield* fail("research project unavailable");
      const root = row.value.workspaceRoot;
      const top = (yield* git(root, ["rev-parse", "--show-toplevel"])).trimEnd();
      if ((yield* fs.realPath(top)) !== (yield* fs.realPath(root)))
        return yield* fail("export requires a project at its Git repository root");
      const imported = live.project.hasImportedEvidence && !live.project.goal;
      const snapshot = portableSnapshot(imported ? yield* store.importedEvidence(id) : live);
      const manifest = yield* encodeManifest({ version: 1, snapshot });
      if (new TextEncoder().encode(manifest).length > maxEvidenceBytes)
        return yield* fail("research evidence exceeds 2 MiB");
      const refs = yield* Effect.try({ try: () => runRefs(snapshot), catch: safeError });
      const head = (yield* git(root, [
        "rev-parse",
        "--verify",
        (imported ? sourceRef : "HEAD") + "^{commit}",
      ])).trim();
      if (!/^[0-9a-f]{40}$/.test(head)) return yield* fail("a committed SHA-1 project is required");
      refs.set(sourceRef, head);
      const staging = yield* fs.makeTempDirectoryScoped({ prefix: "mulagent-export-" });
      yield* git(staging, ["init", "--bare", "--template="]);
      // Build an isolated ref namespace. No private refs, remotes or working files are copied.
      const objects = (yield* git(root, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "objects",
      ])).trimEnd();
      if (/[\r\n]/.test(objects)) return yield* fail("invalid object store path");
      yield* fs.writeFileString(
        path.join(staging, "objects", "info", "alternates"),
        objects + "\n",
      );
      refs.set(
        evidenceRef,
        (yield* git(staging, ["hash-object", "-w", "--stdin"], manifest)).trim(),
      );
      yield* git(staging, ["update-ref", "--stdin"], createRefs(refs));
      const exportsRoot = path.join(config.baseDir, "research-exports");
      yield* fs.makeDirectory(exportsRoot, { recursive: true, mode: 0o700 });
      const destination = yield* fs.makeTempDirectory({
        directory: exportsRoot,
        prefix: "project-",
      });
      const file = path.join(destination, "research.bundle");
      yield* git(staging, [
        "bundle",
        "create",
        file,
        "--branches",
        "--glob=refs/t3/research/*",
        "--glob=refs/mulagent/*",
      ]).pipe(
        Effect.andThen(checkFile(file)),
        Effect.onError(() => fs.remove(destination, { recursive: true }).pipe(Effect.ignore)),
      );
      return { path: file };
    },
    Effect.scoped,
    Effect.mapError(safeError),
  );

  const importBundle = Effect.fn("ResearchWorkflowService.importBundle")(
    function* (input: string) {
      if (!path.isAbsolute(input) || !input.endsWith(".bundle"))
        return yield* fail("enter the absolute path to a .bundle file");
      yield* checkFile(input);
      const staging = yield* fs.makeTempDirectoryScoped({ prefix: "mulagent-import-" });
      const file = path.join(staging, "research.bundle");
      yield* fs.copyFile(input, file);
      yield* checkFile(file);
      yield* git(staging, ["init", "--bare", "--template="]);
      // Verification in an empty object database also rejects incremental bundles.
      yield* git(staging, ["bundle", "verify", file]);
      const listed = yield* git(staging, ["bundle", "list-heads", file]);
      const refs = yield* Effect.try({ try: () => parseRefs(listed), catch: safeError });
      yield* git(staging, ["bundle", "unbundle", file]);
      yield* git(staging, ["update-ref", "--stdin"], createRefs(refs));
      yield* git(staging, ["fsck", "--strict", "--no-dangling"]);
      const size = Number(yield* git(staging, ["cat-file", "-s", evidenceRef]));
      if (!Number.isSafeInteger(size) || size > maxEvidenceBytes)
        return yield* fail("research evidence exceeds 2 MiB");
      const raw = yield* git(staging, ["cat-file", "blob", evidenceRef]);
      const snapshot = yield* Effect.try({
        try: () => portableSnapshot(decodeManifest(raw).snapshot),
        catch: () => fail("invalid MulAgent evidence manifest"),
      });
      const expected = yield* Effect.try({ try: () => runRefs(snapshot), catch: safeError });
      if (
        refs.size !== expected.size + 2 ||
        Array.from(expected).some(([name, sha]) => refs.get(name) !== sha)
      )
        return yield* fail("bundle checkpoints do not match the evidence");
      const names = [sourceRef, ...expected.keys()];
      const types = yield* git(
        staging,
        ["cat-file", "--batch-check=%(objecttype)"],
        names.join("\n") + "\n",
      );
      if (
        types
          .trim()
          .split("\n")
          .some((type) => type !== "commit")
      )
        return yield* fail("invalid checkpoint type");
      const folder = yield* folders.createNamedProject({
        name: "Imported " + snapshot.project.title.slice(0, 80),
      });
      // Store the source as a separate branch. Never check out untrusted files, hooks or symlinks.
      yield* git(folder.workspaceRoot, ["bundle", "unbundle", file]);
      yield* git(folder.workspaceRoot, ["update-ref", "--stdin"], createRefs(refs));
      const row = yield* projects.get(folder.projectId);
      if (Option.isNone(row)) return yield* fail("imported workspace unavailable");
      yield* store.reconcileProjects([row.value]);
      const draft = store.ledger.projectByT3Id(folder.projectId);
      if (!draft || draft.goal) return yield* fail("expected a new research workspace");
      return yield* store.write(
        "restore historical research evidence",
        draft.id,
        () => {
          const project = { ...draft, hasImportedEvidence: true };
          store.db
            .prepare("INSERT INTO research_bundle_evidence VALUES(?,?)")
            .run(project.id, JSON.stringify(snapshot));
          store.ledger.putProject(project);
          return project;
        },
        { projectChanged: () => true },
      );
    },
    Effect.scoped,
    Effect.mapError(safeError),
  );
  return { exportBundle, importBundle };
});
