import { createFileRoute } from "@tanstack/react-router";

import { FleetView } from "../research/FleetView";

export const Route = createFileRoute("/_chat/research/")({
  component: FleetView,
});
