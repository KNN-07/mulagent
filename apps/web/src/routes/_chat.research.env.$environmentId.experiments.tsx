import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { GlobalExperimentLogView } from "../research/ExperimentLogView";

function ResearchEnvExperimentsRoute() {
  const { environmentId } = Route.useParams();
  return <GlobalExperimentLogView environmentId={EnvironmentId.make(environmentId)} />;
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/experiments")({
  component: ResearchEnvExperimentsRoute,
});
