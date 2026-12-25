import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectThreadsView } from "../research/ProjectThreadsView";

function ResearchEnvProjectThreadsRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectThreadsView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/threads",
)({
  component: ResearchEnvProjectThreadsRoute,
});
