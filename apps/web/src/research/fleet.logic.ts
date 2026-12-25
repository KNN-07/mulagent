import type { BackendDescription, ResearchActivity } from "@t3tools/contracts/research";

import { computeGpuCapacitySummary } from "./researchPresentation";

type Fleet = NonNullable<ResearchActivity["fleet"]>;
type FleetSession = Fleet["sessions"][number];

export function groupFleetSessions(sessions: Fleet["sessions"]) {
  const groups: Record<FleetSession["group"], FleetSession[]> = {
    "waiting-question": [],
    "ready-review": [],
    running: [],
    done: [],
  };
  for (const session of sessions) groups[session.group].push(session);
  return groups;
}

export function computeFleetMetrics(
  fleet: Fleet,
  backends: ReadonlyArray<BackendDescription>,
  now: number,
) {
  const capacity = computeGpuCapacitySummary(backends);
  const rates = new Map(backends.map((backend) => [backend.id, backend.usdPerGpuHour]));
  const unpricedSpend = fleet.unpricedGpuHours.reduce(
    (total, row) => total + row.gpuHours * (rates.get(row.backendId) ?? 0),
    0,
  );
  return {
    experimentsPerHour:
      fleet.runs /
      Math.max(1, fleet.firstRunAt ? (now - Date.parse(fleet.firstRunAt)) / 3_600_000 : 1),
    totalGpusInUse: capacity.allKnown ? capacity.gpusInUse : null,
    totalGpusCapacity: capacity.gpusTotal,
    spendTodayUsd: fleet.llmUsd + fleet.computeUsd + unpricedSpend,
  };
}
