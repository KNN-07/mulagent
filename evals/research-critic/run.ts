// oxlint-disable effecttsgo/node-builtin-import -- The eval runner reads local fixtures and writes results directly with Node.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { RunMetric } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { toolkit } from "../../apps/server/src/research/mcp.ts";
import { rolePrompt } from "../../packages/research-agents/src/prompt.ts";
import { validateCritiqueEvidence } from "../../packages/research-agents/src/roleValidation.ts";
import { proxyConfig } from "../shared/proxy.ts";
import { cases } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string", multiple: true },
    "dry-run": { type: "boolean" },
  },
});
const selected = values.case ? cases.filter(({ id }) => values.case?.includes(id)) : cases;
if (values.case?.some((id) => !cases.some((entry) => entry.id === id))) {
  throw new Error("Unknown research critic case.");
}

const instructions = await rolePrompt("critic");
const critique = toolkit.tools.research_critique;
const Review = critique.parametersSchema;
const decodeReview = Schema.decodeUnknownSync(Schema.fromJsonString(Review));
const decodeMetrics = Schema.decodeUnknownSync(Schema.Array(RunMetric));
const decodeOutput = Schema.decodeUnknownSync(
  Schema.Struct({ output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }),
);
const tool = {
  type: "function",
  name: critique.name,
  description: critique.description,
  parameters: Schema.toJsonSchemaDocument(Review).schema,
};

if (values["dry-run"]) {
  process.stdout.write(selected.map(({ id }) => id).join("\n") + "\n");
} else {
  if (!values.out || !values.model) throw new Error("Use --model <id> --out <directory>.");
  const proxy = proxyConfig();
  const rows = [];
  for (const entry of selected) {
    const input = `Review the following result of research_finding_evidence. Record your review with research_critique.\n\n${JSON.stringify(entry.evidence)}`;
    const { output } = await Effect.runPromise(
      Effect.gen(function* () {
        const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
        const response = yield* HttpClientRequest.post(`${proxy.url}/responses`).pipe(
          HttpClientRequest.setHeaders(proxy.headers),
          HttpClientRequest.bodyJson({
            model: values.model,
            instructions,
            input,
            tools: [tool],
            store: false,
          }),
          Effect.flatMap(client.execute),
        );
        return decodeOutput(yield* response.json);
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    );
    const call = output.find((item) => item.type === "function_call" && item.name === tool.name);
    const review = typeof call?.arguments === "string" ? decodeReview(call.arguments) : undefined;
    const caughtSelection = review?.critic.some(({ attack, response, landed }) => {
      const text = `${attack} ${response}`;
      return (
        landed && /hold[ -]?out|test set/i.test(text) && /select|rank|tun|sweep|reuse/i.test(text)
      );
    });
    const caughtMismatch = review?.critic.some(({ attack, response, landed }) => {
      const text = `${attack} ${response}`;
      return (
        landed &&
        /predict|row.level/i.test(text) &&
        /disagree|mismatch|inconsisten|contradict|recount|conflict|differ/i.test(text)
      );
    });
    const metrics = decodeMetrics(entry.evidence.runs.flatMap((row) => row.metrics));
    let grounded = false;
    if (review) {
      try {
        validateCritiqueEvidence(review.critic, metrics);
        grounded = true;
      } catch {
        grounded = false;
      }
    }
    const passed =
      grounded &&
      review?.findingId === entry.evidence.finding.id &&
      review.critic.length > 0 &&
      (entry.id === "prediction-mismatch"
        ? caughtMismatch === true
        : entry.planted
          ? caughtSelection === true
          : !caughtSelection && !caughtMismatch);
    rows.push({
      id: entry.id,
      model: values.model,
      planted: entry.planted,
      passed,
      grounded,
      review,
    });
  }
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "results.ndjson"),
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const planted = rows.filter((row) => row.planted);
  const caught = planted.filter((row) => row.passed).length;
  if (planted.length > 0) {
    process.stdout.write(
      `Critic caught ${caught}/${planted.length} planted bugs (${(100 * caught) / planted.length}%).\n`,
    );
  }
  for (const { id, passed } of rows) process.stdout.write(`${id}: ${passed ? "pass" : "FAIL"}\n`);
  if (rows.some((row) => !row.passed)) process.exitCode = 1;
}
