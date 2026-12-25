import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ReportView } from "../research/ReportView";

function ResearchEnvProjectReportRoute() {
  const { environmentId, projectId } = Route.useParams();
  return (
    <ReportView
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

export const Route = createFileRoute(
  "/_chat/research/env/$environmentId/projects/$projectId/report",
)({
  component: ResearchEnvProjectReportRoute,
});
