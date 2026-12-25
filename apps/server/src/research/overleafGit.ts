// oxlint-disable effecttsgo/node-builtin-import -- Git's bare index and merge-file run in an isolated disposable directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ResearchOverleafRequest } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";

const execute = NodeUtil.promisify(NodeChildProcess.execFile);
const filename = "mulagent.tex";
const branch = "refs/heads/master";
const maxBytes = 256 * 1024;

export function overleafId(value: string) {
  return /^(?:https:\/\/(?:(?:www\.)?overleaf\.com\/project\/|(?:git@)?git\.overleaf\.com\/))?([a-f\d]{24})\/?$/i
    .exec(value.trim())?.[1]
    ?.toLowerCase();
}

function checkedText(value: string) {
  if (Buffer.byteLength(value) > maxBytes || value.includes("\0") || value.includes("\ufffd"))
    throw new ResearchOperationError({ operation: "Use a UTF-8 manuscript under 256 KiB" });
  return value;
}

export async function syncManuscript(
  cwd: string,
  remote: { url: string; token?: string },
  input: ResearchOverleafRequest,
  generated: string,
  source: string | undefined,
  signal: AbortSignal,
) {
  checkedText(generated);
  const emptyConfig = NodePath.join(cwd, "empty-config");
  await NodeFSP.writeFile(emptyConfig, "");
  const git = async (args: string[], network = false) => {
    const { stdout } = await execute(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", ...args],
      {
        cwd,
        signal,
        timeout: 30_000,
        maxBuffer: maxBytes * 2,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: cwd,
          GIT_CONFIG_GLOBAL: emptyConfig,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_ALLOW_PROTOCOL: remote.token ? "https" : "file",
          ...(network && remote.token
            ? {
                GIT_CONFIG_COUNT: "1",
                GIT_CONFIG_KEY_0: "http.https://git.overleaf.com/.extraHeader",
                GIT_CONFIG_VALUE_0:
                  "Authorization: Basic " + Buffer.from("git:" + remote.token).toString("base64"),
              }
            : {}),
        },
      },
    );
    return stdout;
  };
  await git(["init", "--bare", "--template=", "."]);
  await git(
    ["fetch", "--no-tags", "--no-recurse-submodules", "--depth=1", remote.url, branch],
    true,
  );
  const head = (await git(["rev-parse", "FETCH_HEAD"])).trim();
  const entry = await git(["ls-tree", head, "--", filename]);
  if (entry && !/^100(?:644|755) blob /.test(entry))
    throw new ResearchOperationError({ operation: "Overleaf mulagent.tex must be a regular file" });
  const existing = entry
    ? checkedText(await git(["cat-file", "blob", head + ":" + filename]))
    : undefined;
  const revision = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([input.researchProjectId, remote.url, head, generated, source]))
    .digest("hex");
  if (input.action !== "review" && revision !== input.revision)
    throw new ResearchOperationError({
      operation: "Manuscript changed. Check for changes and review again",
    });
  let proposed: string | undefined = generated;
  if (source !== undefined && existing !== undefined && existing !== generated) {
    await Promise.all(
      [
        ["remote.tex", existing],
        ["base.tex", source],
        ["local.tex", generated],
      ].map(([name, content]) => NodeFSP.writeFile(NodePath.join(cwd, name!), content!)),
    );
    try {
      proposed = checkedText(
        await git(["merge-file", "-p", "remote.tex", "base.tex", "local.tex"]),
      );
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        "code" in cause &&
        typeof cause.code === "number" &&
        cause.code > 0 &&
        cause.code <= 127
      ))
        throw cause;
      proposed = undefined;
    }
  }
  if (input.action === "publish") {
    if (proposed === undefined || (existing !== undefined && !input.replace))
      throw new ResearchOperationError({
        operation: "Review and confirm the Overleaf replacement first",
      });
    if (existing !== proposed) {
      await NodeFSP.writeFile(NodePath.join(cwd, "publish.tex"), proposed);
      const blob = (await git(["hash-object", "-w", "--no-filters", "publish.tex"])).trim();
      await git(["read-tree", head]);
      await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${filename}`]);
      const tree = (await git(["write-tree"])).trim();
      const commit = (
        await git([
          "-c",
          "user.name=MulAgent",
          "-c",
          "user.email=mulagent@localhost",
          "commit-tree",
          tree,
          "-p",
          head,
          "-m",
          "Update MulAgent manuscript",
        ])
      ).trim();
      await git(["push", remote.url, commit + ":" + branch], true);
    }
  }
  return { revision, existing, proposed };
}
