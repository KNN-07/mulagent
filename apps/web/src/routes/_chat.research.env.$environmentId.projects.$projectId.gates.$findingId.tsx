import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FindingId } from "@t3tools/contracts/research";
import { createFileRoute } from "@tanstack/react-router";

import { GateReviewView } from "../research/GateReviewView";

function ResearchEnvProjectGateRoute() {
  const { environmentId, projectId, findingId } = Route.useParams();
  return (
    <GateReviewView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
      findingId={FindingId.make(findingId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/gates/$findingId",
)({
  component: ResearchEnvProjectGateRoute,
});
