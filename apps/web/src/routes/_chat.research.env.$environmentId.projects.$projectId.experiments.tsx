import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectExperimentLogView } from "../research/ExperimentLogView";

function ResearchEnvProjectExperimentsRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectExperimentLogView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/experiments",
)({
  component: ResearchEnvProjectExperimentsRoute,
});
