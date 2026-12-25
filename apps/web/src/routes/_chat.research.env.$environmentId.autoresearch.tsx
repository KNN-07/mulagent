import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { AutoresearchView } from "../research/AutoresearchView";

function ResearchEnvAutoresearchRoute() {
  const { environmentId } = Route.useParams();
  return <AutoresearchView environmentId={EnvironmentId.make(environmentId)} />;
}

export const Route = createFileRoute("/_chat/research/env/$environmentId/autoresearch")({
  component: ResearchEnvAutoresearchRoute,
});
