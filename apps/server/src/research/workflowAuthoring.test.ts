import { it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layerTest } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { makeWorkflowGenerator } from "./workflowAuthoring.ts";

it.effect("revises the supplied YAML and retries an unknown role once with the field error", () =>
  Effect.gen(function* () {
    const source = "name: first\nnodes:\n  search: {agent: scout}\n";
    const prompts: string[] = [];
    const generate = yield* makeWorkflowGenerator.pipe(
      Effect.provide(
        Layer.mock(TextGeneration)({
          generateResearchWorkflow: ({ prompt }) => {
            prompts.push(prompt);
            return Effect.succeed({
              source:
                prompts.length === 2
                  ? "```yaml\n" + source + "```"
                  : source.replace("scout", "unknown"),
            });
          },
        }),
      ),
    );
    expect((yield* generate({ prompt: "Add a search", currentSource: source })).source.trim()).toBe(
      source.trim(),
    );
    expect(prompts[0]).toContain("Revise this workflow:\n" + source);
    expect(prompts[1]).toContain("nodes.search.agent");
    const error = yield* generate({ prompt: "Try again" }).pipe(Effect.flip);
    expect(error.operation).toContain("nodes.search.agent");
    expect(prompts).toHaveLength(4);
  }).pipe(Effect.provide(Layer.merge(layerTest(), NodeServices.layer))),
);
