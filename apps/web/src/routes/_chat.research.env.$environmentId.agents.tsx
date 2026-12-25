import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { AgentsView } from "../research/AgentsView";

function ResearchEnvAgentsRoute() {
  const { environmentId } = Route.useParams();
  return <AgentsView environmentId={EnvironmentId.make(environmentId)} />;
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/agents")({
  component: ResearchEnvAgentsRoute,
});
