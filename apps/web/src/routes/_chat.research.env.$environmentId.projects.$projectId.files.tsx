import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isHostPath } from "@t3tools/shared/path";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectFilesView } from "../research/ProjectFilesView";

function ResearchEnvProjectFilesRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectFilesView
      key={JSON.stringify([environmentId, projectId])}
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/files",
)({
  // A shared link may only open files of this project, so it cannot name one elsewhere on the host.
  validateSearch: ({ file }: Record<string, unknown>): { readonly file?: string | undefined } =>
    typeof file === "string" &&
    file.trim() !== "" &&
    !isHostPath(file) &&
    !file.split(/[\\/]/).includes("..")
      ? { file }
      : { file: undefined },
  component: ResearchEnvProjectFilesRoute,
});
