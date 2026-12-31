// oxlint-disable-next-line effecttsgo/node-builtin-import -- The backend boundary runs directly on Node and exposes a Promise API.
import * as NodeChildProcess from "node:child_process";
import {
  hasBackendSshOptions,
  isBackendSshOptions,
  type BackendSshOptions,
} from "@t3tools/contracts/research";
import { baseSshArgs, shellSingleQuote } from "@t3tools/ssh/command";
export const quote = shellSingleQuote;
export const shell = (argv: readonly string[]) => argv.map(quote).join(" ");
export type Execute = (
  program: string,
  args: readonly string[],
  stdin?: string,
  signal?: AbortSignal,
  env?: Readonly<Record<string, string>>,
) => Promise<string>;
export const execute: Execute = (program, args, stdin, signal, env) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      program,
      args,
      { maxBuffer: 16 * 1024 * 1024, signal, ...(env ? { env: { ...process.env, ...env } } : {}) },
      (err, out, stderr) =>
        err ? reject(new Error(stderr.trim() || err.message, { cause: err })) : resolve(out),
    );
    child.stdin?.on("error", () => {}).end(stdin);
  });
export function transport(
  run: Execute,
  host?: string,
  options: typeof BackendSshOptions.Type = {},
) {
  if (!isBackendSshOptions(options) || (!host && hasBackendSshOptions(options)))
    throw Error("Invalid SSH options");
  if (!host) return { hostRun: run, rsyncArgs: [] };
  const args = baseSshArgs(
    { alias: host, hostname: host, username: null, port: options.sshPort ?? null },
    { batchMode: "yes" },
  );
  if (options.sshHostKeyAlias) args.push("-o", "HostKeyAlias=" + options.sshHostKeyAlias);
  if (options.sshJumpHost) args.push("-J", options.sshJumpHost);
  const hostRun: Execute = (program, argv, stdin, signal) =>
    run("ssh", [...args, "--", host, shell([program, ...argv])], stdin, signal);
  return { hostRun, rsyncArgs: ["-e", shell(["ssh", ...args])] };
}
