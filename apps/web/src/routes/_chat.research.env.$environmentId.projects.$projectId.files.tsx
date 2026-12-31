import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectFilesView } from "../research/ProjectFilesView";
import { researchFilesSearch } from "../research/researchFilesSearch";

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
  validateSearch: researchFilesSearch,
  component: ResearchEnvProjectFilesRoute,
});
