import { BranchId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { BranchWorkspaceView } from "../research/BranchWorkspaceView";

function ResearchEnvProjectBranchRoute() {
  const { environmentId, projectId, branchId } = Route.useParams();
  return (
    <BranchWorkspaceView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
      branchId={BranchId.make(branchId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/branches/$branchId",
)({
  component: ResearchEnvProjectBranchRoute,
});
