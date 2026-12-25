import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { JobId } from "@t3tools/contracts/research";
import { workload } from "./batch.ts";
import type { BackendConfig, Job } from "./model.ts";
import { quote, type Execute } from "./transport.ts";

const decodeVersion = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ ray_version: Schema.NonEmptyString })),
);
const decodeCluster = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Literal(true),
      data: Schema.Struct({
        clusterStatus: Schema.NullOr(
          Schema.Struct({
            loadMetricsReport: Schema.optional(
              Schema.Struct({
                usage: Schema.Struct({
                  GPU: Schema.optional(Schema.Tuple([Schema.Finite, Schema.Finite])),
                }),
              }),
            ),
          }),
        ),
      }),
    }),
  ),
);
const decodeSubmission = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ submission_id: Schema.String })),
);
const decodeStop = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ stopped: Schema.Boolean })),
);
const decodeStatus = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literals(["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "STOPPED"]),
      start_time: Schema.optional(Schema.NullOr(Schema.Number)),
      end_time: Schema.optional(Schema.NullOr(Schema.Number)),
      driver_exit_code: Schema.optional(Schema.NullOr(Schema.Int)),
    }),
  ),
);

const states = {
  PENDING: "queued",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  STOPPED: "cancelled",
} as const;

// Read the submission host's Ray login only for its configured dashboard. Never follow redirects.
const rayRequest = `
import http.client, os, sys
from pathlib import Path
from urllib.parse import urlsplit
origin, path, method = sys.argv[1:]
url = urlsplit(origin)
headers = {"Content-Type": "application/json"}
trusted = os.environ.get("RAY_DASHBOARD_URL") or "http://127.0.0.1:8265"
if origin == trusted.rstrip("/") and os.environ.get("RAY_AUTH_MODE") != "disabled":
    token = os.environ.get("RAY_AUTH_TOKEN")
    if not token:
        custom = os.environ.get("RAY_AUTH_TOKEN_PATH")
        file = Path(custom) if custom else Path.home() / ".ray" / "auth_token"
        if custom or file.is_file():
            token = file.read_text().strip()
    if token:
        headers["Authorization"] = "Bearer " + token
client = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
conn = client(url.hostname, url.port, timeout=10)
conn.request(method, "/api/" + path, sys.stdin.buffer.read() if method == "POST" else None, headers)
res = conn.getresponse()
if res.status in (401, 403):
    sys.exit("Permission denied")
if res.status != 200:
    sys.exit("Ray Jobs request failed")
sys.stdout.buffer.write(res.read(1048576))
`;

function request(config: BackendConfig, run: Execute, path: string, body?: object) {
  return run(
    "python3",
    ["-c", rayRequest, config.endpoint!.replace(/\/$/, ""), path, body ? "POST" : "GET"],
    body ? JSON.stringify(body) : undefined,
  );
}

export async function checkRay(config: BackendConfig, run: Execute) {
  decodeVersion(await request(config, run, "version"));
}

export async function rayCapacity(config: BackendConfig, run: Execute) {
  const { data } = decodeCluster(await request(config, run, "cluster_status"));
  const usage = data.clusterStatus?.loadMetricsReport?.usage;
  if (!usage) return undefined;
  const [used, total] = usage.GPU ?? [0, 0];
  return Math.min(config.description.gpusTotal, Math.max(0, Math.floor(total - used)));
}

export async function submitRay(
  config: BackendConfig,
  run: Execute,
  id: JobId,
  dir: string,
  job: Job,
) {
  const script = dir + "/ray-job.sh";
  const work = dir + "/work";
  // The dashboard exposes entrypoints. Keep the command and per-run credentials in the private job directory.
  await run(
    "sh",
    ["-c", 'umask 077; cat > "$1"', "sh", script],
    [
      "set -eu",
      "exec >>" + quote(dir + "/log") + " 2>&1",
      "cd " + quote(work),
      "mkdir -p .checkpoints",
      "exec timeout -k 10s " +
        Math.ceil(job.resources.hours * 3600) +
        " " +
        workload(config, job, work),
    ].join("\n"),
  );
  const { cpus, gpus, memGb } = job.resources;
  const result = decodeSubmission(
    await request(config, run, "jobs/", {
      submission_id: "ma-" + id,
      entrypoint: "sh " + quote(script),
      entrypoint_num_gpus: gpus,
      ...(cpus ? { entrypoint_num_cpus: cpus } : {}),
      ...(memGb ? { entrypoint_memory: Math.ceil(memGb * 1024 ** 3) } : {}),
    }),
  );
  if (result.submission_id !== "ma-" + id) throw Error("Unexpected Ray submission ID");
}

export async function rayStatus(config: BackendConfig, run: Execute, id: JobId) {
  const job = decodeStatus(await request(config, run, "jobs/ma-" + id));
  return {
    state: states[job.status],
    ...(job.start_time != null
      ? { startedAt: DateTime.formatIso(DateTime.makeUnsafe(job.start_time)) }
      : {}),
    ...(job.end_time != null
      ? { endedAt: DateTime.formatIso(DateTime.makeUnsafe(job.end_time)) }
      : {}),
    ...(job.driver_exit_code != null ? { exitCode: job.driver_exit_code } : {}),
  };
}

export async function stopRay(config: BackendConfig, run: Execute, id: JobId) {
  const result = decodeStop(await request(config, run, "jobs/ma-" + id + "/stop", {}));
  if (!result.stopped) throw Error("Ray did not confirm the stop request");
}
