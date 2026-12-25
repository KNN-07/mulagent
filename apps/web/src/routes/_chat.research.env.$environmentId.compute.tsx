import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ComputeView } from "../research/ComputeView";

function ResearchEnvComputeRoute() {
  const { environmentId } = Route.useParams();
  return <ComputeView key={environmentId} environmentId={EnvironmentId.make(environmentId)} />;
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/compute")({
  component: ResearchEnvComputeRoute,
});
