import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectFilesView } from "../research/ProjectFilesView";

function ResearchEnvProjectFilesRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectFilesView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/files",
)({
  component: ResearchEnvProjectFilesRoute,
});
