# Research critic

This eval gives the production critic prompt the evidence for one finding, then
scores its `research_critique` submission. A pair of synthetic cases varies which
split ranked candidate configurations. The planted case uses the final holdout
for selection even though the seed and integrity checks pass. The control uses
validation for selection. A third case plants a disagreement between the prediction
rows and the reported score. Each review also has to pass the production check
for numbers linked to cited metrics.

From the checkout root, list cases without calling a model.

```sh
vp run --filter @t3tools/evals research-critic --dry-run
```

To sample a configured model through the shared Codex CLIProxyAPI provider, run:

```sh
vp run --filter @t3tools/evals research-critic --model <model-id> --out <directory>
```

The run prints the catch rate and saves each recorded critique to
`results.ndjson`. It fails if the model misses the planted objection or makes
the same objection against the control. Use `--case <id>` to run one case.
