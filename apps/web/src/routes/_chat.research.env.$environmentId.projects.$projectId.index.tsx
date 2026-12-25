import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ProjectOverviewView } from "../research/ProjectOverviewView";

function ResearchEnvProjectOverviewRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ProjectOverviewView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/projects/$projectId/")({
  component: ResearchEnvProjectOverviewRoute,
});
