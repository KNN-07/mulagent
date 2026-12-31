// oxlint-disable-next-line effecttsgo/node-builtin-import -- SDK receipts identify artifact contents by SHA-256.
import * as NodeCrypto from "node:crypto";
import type { JobId, ResearchArtifact, ResearchArtifactsBody } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";

type Artifact = (typeof ResearchArtifactsBody.Type)["artifact"];
const maxBytes = 10 * 1024 * 1024;
const receiptLimit = 4_000_000;
export const outputDir = ".mulagent-output";
const contentTypes = new Map([
  ["png", "image/png"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["json", "application/json"],
  ["csv", "text/csv"],
  ["txt", "text/plain"],
  ["log", "text/plain"],
  ["md", "text/plain"],
  ["jsonl", "text/plain"],
]);

function safePath(relative: string) {
  return (
    /^artifacts\/[a-f0-9]{32}\/[^/:\\\x00-\x1f]{1,255}$/.test(relative) && !/[. ]$/.test(relative)
  );
}

export function manifestEntry(artifact: Artifact): ResearchArtifact | undefined {
  if (!safePath(artifact.path) || artifact.sizeBytes === undefined) return;
  const filename = artifact.path.split("/")[2]!;
  return {
    id: NodeCrypto.createHash("sha256").update(artifact.path).digest("hex"),
    path: artifact.path,
    filename,
    sizeBytes: artifact.sizeBytes,
    contentType:
      (filename.includes(".")
        ? contentTypes.get(filename.split(".").at(-1)!.toLowerCase())
        : undefined) ?? "application/octet-stream",
    sha256: artifact.sha256,
  };
}

export const makeRunFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const unavailable = new ResearchOperationError({ operation: "unavailable research artifact" });
  const open = Effect.fn("ResearchComputeService.openEvidence")(function* (file: string) {
    if ((yield* fs.realPath(file)) !== file) return yield* unavailable;
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Option.getOrElse(info.nlink, () => 1n) !== 1n)
      return yield* unavailable;
    const handle = yield* fs.open(file, { flag: "r" });
    const actual = yield* handle.stat;
    if (
      actual.dev !== info.dev ||
      Option.getOrUndefined(actual.ino) !== Option.getOrUndefined(info.ino) ||
      (yield* fs.realPath(file)) !== file
    )
      return yield* unavailable;
    return { handle, size: Number(actual.size) };
  });
  const read = Effect.fn("ResearchComputeService.readEvidence")(function* (
    handle: FileSystem.File,
    length: number,
  ) {
    const bytes = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const count = yield* handle.read(bytes.subarray(offset));
      if (!count) return yield* unavailable;
      offset += count;
    }
    return bytes;
  });
  const readReceipts = Effect.fn("ResearchComputeService.readReceipts")(function* (
    directory: string,
  ) {
    const { handle, size } = yield* open(path.join(directory, outputDir, "receipt.jsonl"));
    const bytes = yield* read(handle, Math.min(size, receiptLimit));
    const truncated = size > receiptLimit;
    const source = new TextDecoder().decode(bytes);
    return {
      source: truncated ? source.slice(0, source.lastIndexOf("\n") + 1) : source,
      truncated,
    };
  }, Effect.scoped);
  const hashArtifact = Effect.fn("ResearchComputeService.hashArtifact")(function* (
    file: string,
    artifact: Artifact,
  ) {
    const { handle, size } = yield* open(file);
    if (artifact.sizeBytes !== undefined && artifact.sizeBytes !== size) return yield* unavailable;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = new Uint8Array(Math.min(256 * 1024, size));
    let remaining = size;
    while (remaining > 0) {
      const count = yield* handle.read(buffer.subarray(0, remaining));
      if (!count) return yield* unavailable;
      hash.update(buffer.subarray(0, count));
      remaining -= count;
    }
    const sha256 = hash.digest("hex");
    if (artifact.sha256 && artifact.sha256 !== sha256) return yield* unavailable;
    return { sizeBytes: size, sha256 };
  }, Effect.scoped);
  const storeArtifact = Effect.fn("ResearchComputeService.storeArtifact")(function* (
    directory: string,
    job: JobId,
    artifact: Artifact,
  ) {
    if (!safePath(artifact.path) || !/^[\w-]+$/.test(job)) return yield* unavailable;
    const source = path.join(directory, outputDir, artifact.path);
    const digest = yield* hashArtifact(source, artifact);
    let folder = yield* fs.realPath(config.stateDir);
    for (const part of [
      "research-artifacts",
      job,
      outputDir,
      ...artifact.path.split("/").slice(0, -1),
    ]) {
      folder = path.join(folder, part);
      yield* fs.makeDirectory(folder, { recursive: true });
      if ((yield* fs.realPath(folder)) !== folder) return yield* unavailable;
    }
    yield* fs.rename(source, path.join(folder, path.basename(artifact.path)));
    return { ...artifact, ...digest };
  });
  const readArtifact = Effect.fn("ResearchComputeService.readArtifact")(
    function* (job: JobId, artifact: ResearchArtifact, preview = false) {
      if (!safePath(artifact.path) || !/^[\w-]+$/.test(job)) return yield* unavailable;
      const root = yield* fs.realPath(config.stateDir);
      const file = path.join(root, "research-artifacts", job, outputDir, artifact.path);
      const { handle, size } = yield* open(file);
      if (size !== artifact.sizeBytes || size > maxBytes) return yield* unavailable;
      const bytes = yield* read(handle, size);
      if (
        artifact.sha256 &&
        NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== artifact.sha256
      )
        return yield* unavailable;
      const text =
        artifact.contentType.startsWith("text/") || artifact.contentType === "application/json";
      const body = preview && text ? bytes.subarray(0, 256 * 1024) : bytes;
      return { artifact, body, truncated: body.length < bytes.length };
    },
    Effect.scoped,
    Effect.mapError((error) => (error._tag === "ResearchOperationError" ? error : unavailable)),
  );
  return { readReceipts, storeArtifact, readArtifact };
});
