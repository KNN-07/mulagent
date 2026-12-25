import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { LineageView } from "../research/LineageView";

function ResearchEnvProjectLineageRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <LineageView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/lineage",
)({
  component: ResearchEnvProjectLineageRoute,
});
