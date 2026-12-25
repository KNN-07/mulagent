import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectMapView } from "../research/ProjectMapView";

function ResearchEnvProjectMapRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectMapView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/projects/$projectId/map")({
  component: ResearchEnvProjectMapRoute,
});
