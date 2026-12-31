import { createResearchRpcClient } from "@t3tools/client-runtime/state/research-rpc";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ResearchArtifact,
  ResearchProjectId,
  ResearchRunId,
} from "@t3tools/contracts/research";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export interface RunArtifactRequest {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId: ResearchProjectId;
  readonly runId: ResearchRunId;
  readonly artifact: ResearchArtifact;
}

const { fetchArtifact } = createResearchRpcClient(connectionAtomRuntime, appAtomRegistry);

export async function fetchRunArtifact(
  { environmentId, researchProjectId, runId, artifact }: RunArtifactRequest,
  options: { readonly preview: boolean },
): Promise<{ readonly blob: Blob; readonly truncated: boolean }> {
  const result = await runAtomCommand(appAtomRegistry, fetchArtifact, {
    environmentId,
    input: { researchProjectId, runId, artifactId: artifact.id, preview: options.preview },
  });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  if (result.value.status !== 200) {
    throw new Error((await getMessages())(msg("The file could not be loaded. Try again.")));
  }
  return {
    blob: new Blob([result.value.bytes], { type: artifact.contentType }),
    truncated: result.value.truncated,
  };
}

export async function downloadRunArtifact(request: RunArtifactRequest): Promise<void> {
  const { blob } = await fetchRunArtifact(request, { preview: false });
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = request.artifact.filename.replace(/[/\\\p{Cc}]/gu, "_");
  anchor.click();
}
