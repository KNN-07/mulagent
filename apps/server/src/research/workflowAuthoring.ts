import { GateKind, NodeKind } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { roleSchemas } from "@t3tools/research-agents/roles";
import { parseWorkflow, workflowSource } from "@t3tools/research-core";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";

export const bundledWorkflows = ["research", "survey", "prove", "hillclimb", "reproduce"] as const;

const isResearchOperationError = Schema.is(ResearchOperationError);
const workflowAgents = new Set(["experimenter", "coder", ...Object.keys(roleSchemas)]);

function validateWorkflowSource(source: string) {
  const flow = parseWorkflow(source);
  for (const [key, node] of Object.entries(flow.nodes)) {
    if (!workflowAgents.has(node.agent))
      throw Error(`nodes.${key}.agent: Unknown workflow agent "${node.agent}".`);
  }
  return flow;
}

export const validatedWorkflow = (source: string) =>
  Effect.try({
    try: () => validateWorkflowSource(source),
    catch: (cause) =>
      new ResearchOperationError({
        operation: cause instanceof Error ? cause.message : String(cause),
      }),
  });

export const makeWorkflowGenerator = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const generation = yield* TextGeneration;
  const fs = yield* FileSystem.FileSystem;
  return Effect.fn("ResearchWorkflowService.generateWorkflow")(
    function* (input: { prompt: string; currentSource?: string | undefined }) {
      const modelSelection = (yield* settings.getSettings).textGenerationModelSelection;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-workflow-" });
      const instructions = [
        "Return the complete research workflow YAML in the source field. Use a nonempty name and a nodes mapping keyed by unique step names. Dependencies must form a DAG.",
        `Each node requires agent (one of ${[...workflowAgents].join(", ")}). Optional fields: needs (list of node keys), gate (one of ${GateKind.literals.join(", ")}), mode (fanout, tournament, join), controller (hillclimb), k (positive integer threshold for join), budget_hours (nonnegative number), out (string), kind (one of ${NodeKind.literals.join(", ")}).`,
        ...bundledWorkflows.map(workflowSource),
        input.currentSource === undefined
          ? "Create a new workflow."
          : "Revise this workflow:\n" + input.currentSource,
        "Requested changes:\n" + input.prompt,
      ].join("\n\n");
      let prompt = instructions;
      for (let attempt = 0; ; attempt++) {
        const reply = yield* generation.generateResearchWorkflow({ cwd, prompt, modelSelection });
        const source =
          /^\s*```(?:ya?ml)?[^\S\n]*\r?\n([\s\S]*?)\r?\n```\s*$/im.exec(reply.source)?.[1] ??
          reply.source;
        const result = yield* validatedWorkflow(source).pipe(Effect.result);
        if (result._tag === "Success") return { source };
        if (attempt === 1) return yield* result.failure;
        prompt =
          instructions +
          "\n\nCorrect this proposed workflow:\n" +
          source +
          "\nValidation error: " +
          result.failure.operation;
      }
    },
    Effect.scoped,
    Effect.mapError((e) =>
      isResearchOperationError(e) ? e : new ResearchOperationError({ operation: e.message }),
    ),
  );
});
