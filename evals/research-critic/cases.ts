const seeds = [7, 8, 9];
const spec = {
  metric: "accuracy",
  higherIsBetter: true,
  baseline: 0.71,
  seeds,
  command: "python experiment.py",
};

function findingEvidence(selectionSplit: "val" | "holdout") {
  return {
    finding: {
      id: "finding-1",
      claim: "The selected configuration improves accuracy on an untouched holdout.",
      status: "draft",
      preliminary: false,
      evidenceRunIds: seeds.map((seed) => `run-${seed}`),
      scope: "synthetic classification benchmark",
      caveats: [],
      confidenceInterval: {
        lower: { runId: "run-9", name: "gain_ci_lower" },
        upper: { runId: "run-9", name: "gain_ci_upper" },
      },
    },
    runs: seeds.map((seed, index) => {
      const runId = `run-${seed}`;
      return {
        run: {
          id: runId,
          seed,
          status: "finished",
          integrity: "trusted",
          checks: ["spec-diff", "leakage", "sanity", "stats"].map((name) => ({
            name,
            passed: true,
          })),
        },
        spec,
        metrics: [
          { runId, name: "accuracy", split: "holdout", value: (78 + index) / 100 },
          { runId, name: "baseline", split: "holdout", value: 0.71 },
          ...(seed === 9
            ? [
                { runId, name: "gain_ci_lower", value: 0.07 },
                { runId, name: "gain_ci_upper", value: 0.09 },
              ]
            : []),
        ],
        logs: {
          text: [
            "Evaluated candidate A and candidate B before selecting the configuration.",
            `Candidate sweep ranked by accuracy on split=${selectionSplit}.`,
            "Selected candidate B. Ran a final holdout evaluation using its configuration.",
          ].join("\n"),
          truncated: false,
        },
        artifacts: [],
      };
    }),
  };
}

export const cases = [
  { id: "post-hoc-holdout-selection", evidence: findingEvidence("holdout"), planted: true },
  { id: "validation-selection-control", evidence: findingEvidence("val"), planted: false },
];
