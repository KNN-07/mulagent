# Running a research project

Start with a question, a comparison, and a condition that would change your mind. For example, “Does the new policy outperform the baseline on unseen maps at the same training budget?” Decide how you will measure that before asking agents to try alternatives.

## Choose a workflow

Add a folder to open its **Overview**. The global command palette opens the new overview even when a draft is visible. To move an existing draft and keep it open, use **Add Project** in that draft’s project picker. Enter the question and choose **Start research** when you are ready. The question is fixed once the project starts. To choose a preset, open **Research → Start research in a new project** on the machine that should run the work.

| Goal                        | Preset      | What to review                                                                            |
| --------------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| Understand prior work       | `survey`    | Read the cited themes, published baselines, and open questions in **Report**.             |
| Check an existing result    | `reproduce` | Compare the reproduction with its reference under the same evaluation protocol.           |
| Test competing explanations | `research`  | Choose ideas at the gate, then compare independent branches and review the claims.        |
| Optimize a fixed evaluation | `hillclimb` | Pin the evaluator, limit editable files, and follow retained changes in **Autoresearch**. |
| Check a formal statement    | `prove`     | Compare the statement and its back-translation before approving a proof attempt.          |

## Follow a project from question to report

| Stage                 | Where to work                                   | Decision or evidence                                                                                                                                                                          |
| --------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frame the question    | **Overview**, **Compute**                       | Set the goal, approval policy, and spending limits. Check that a backend can run the proposed workload.                                                                                       |
| Survey prior work     | **Threads**, **Report → Literature**            | Inspect source material and separate published results from your own measurements.                                                                                                            |
| Select hypotheses     | **Map**, **Overview → Needs you**               | Compare proposed directions, answer questions, and choose what to investigate.                                                                                                                |
| Freeze the plan       | **Lineage → YAML**, branch workspace, **Files** | Check dependencies, baseline, metric direction, evaluation split, seeds, and stop rule. Revise future steps before they start.                                                                |
| Reproduce and run     | **Agents**, **Compute**, **Autoresearch**       | Follow the active roles and jobs. Resolve holds before allocating more compute.                                                                                                               |
| Analyze               | **Overview**, **Experiment log**, **Lineage**   | Inspect a point on the chart or step between runs. Open the run number on the best result to see metrics, code, and integrity checks. Include failures and discarded changes in the analysis. |
| Challenge conclusions | **Gate review**                                 | Read the critic’s objections and caveats. Approve, reject, or send a claim back for evidence.                                                                                                 |
| Report and iterate    | **Report**, branch workspace                    | Refresh the report after a decision. Select a value to inspect its run. Fork a branch to investigate an alternative.                                                                          |

Expand **Workflow** on the overview to read stage summaries. The counter includes finished, skipped, failed, and pruned steps. Check the status of each step before interpreting completion as success. In **Autoresearch**, pausing lets submitted jobs finish and prevents the next trial from starting. Stopping prunes the branch and requests cancellation of its jobs.

## Adapt the comparison to your field

- For **machine learning and reinforcement learning**, compare the same evaluation split or environment set, training budget, and seed plan. Keep the evaluation fixed when changing the model or policy.
- For **quantitative research**, specify what information was available at each point in time. Record the evaluation window, reference model, and cost assumptions. Check later periods separately before drawing conclusions.
- For **bioinformatics** on a public, de-identified benchmark, record the dataset release and preprocessing version. Group related samples together when defining evaluation splits and check whether the result transfers to a held-out cohort.

The built-in experiment checks expect a training process, decreasing training loss, separate training and test IDs, and a matched holdout baseline. A standalone backtest or descriptive analysis may have no training loss. Use the survey, threads, and files for that work and document the field-specific checks separately. Do not invent training measurements to pass a gate.

## Work with agents

Each experiment branch works in its own Git worktree. Open **Project threads** to find every non-archived conversation in the project. Read the transcript and send follow-ups in chat. A branch with a linked thread shows the recipient for guidance and offers **Open in chat**. Select the project name above a conversation to return to its threads, or use the research rail to open the branch workspace or project overview.

New installs group the sidebar by project. To switch an existing install, turn on **Boring sidebar (group by project)** in **Settings → Labs**.

In the full research workflow, MulAgent searches for papers, builds a cited survey, and ranks ideas using pairwise comparisons and a search for similar work. At the idea gate, select one to three ideas to plan. Each selected idea gets a frozen experiment spec with a stop rule. Planning stops if no configured backend can meet a spec's resource request.

The scout and novelty checks send search terms to arXiv, Semantic Scholar, alphaXiv, PubMed and the bioRxiv index on OpenAlex. Set `OPENALEX_API_KEY` on the server for a separate request allowance and broader OpenAlex searches. A search can continue when one index is unavailable. Ask an agent to search a specific index in chat and save relevant papers to the project. For example, ask "Search PubMed for recent papers on visual perception and save the closest matches."

Each idea explains how it differs from prior work. Open **Prior work** in the report for an experiment to see its sources and the comparisons saved with its plan. The survey requires a page excerpt before it can cite a baseline score. Select a citation in **Literature** to find the paper and expand its saved excerpts.

MulAgent gives each frozen spec its own branch and a share of the project GPU-hour budget. A fork takes half of its parent's uncommitted budget. Each branch needs passing reproduction and preflight runs before it can try a variant. Analysis waits for every branch to finish and includes pruned branches and their postmortems. A stop rule can combine `minGain=0` and `maxGpuHours=4` to prune on the lower bound of the gain interval or the branch's GPU-hour spend.

Hillclimb requires a pinned evaluation file and an explicit list of editable paths. It restores the best retained files after a discarded or crashed trial and continues up to the budget or trial limit. Uncapped compute lets work continue beyond project and branch compute budgets while backend limits, experiment stop rules, risk approvals, and the weekly LLM cap still apply. Switching back to capped compute reapplies the saved limits. If the plan includes theoretical claims, review the Lean statements and their back-translations before proof attempts begin. For verification, configure a local Docker or Podman backend whose default image starts in a Lake project with Mathlib already built.

At Gate 3, you can approve a claim that passed the critic, send a claim back for more evidence, or reject it. Claims the critic broke stay in review until you send them back or reject them.

## Decide from your phone

Open a research thread in the mobile app and choose **Research decisions** in the header. You can submit a ballot, review a claim with its evidence and critic feedback, or approve or cancel a compute hold. The thread list shows whether research is running, waiting on a question, ready for review, or done.

Linked mobile devices receive research alerts through your existing approval, input, completion, and failure notification preferences in T3 Connect.

## Check a report's provenance

From an authorized research MCP client, call `research_audit_provenance` with the
`researchProjectId`. Omit `draft` to audit the report's published narrative and
approved finding text, or pass draft text to check it before publishing. The audit
returns the percentage of numbers traced to the project's ledger and lists any
untraced numbers or metric references with their location. The rendered report
flags the same gaps inline. This checks numerical references. Review source citations and the interpretation of the results separately.

Aim for 100%. Insert results with `{{metric:<runId>:<name>}}`. To check a literal
in an existing draft, cite it as `0.92 [run:<runId>]`. The audit verifies that
the run recorded that exact value. Percentages are compared as fractions.

From a source checkout, run the deterministic planted-bug suite:

```sh
vp test run apps/server/src/research/ResearchComputeService.test.ts -t "planted research bug"
```

The suite reports its catch rate and requires 100%. The optional model-based
critic eval checks for holdout reuse that can pass the deterministic checks.
See the [research critic eval instructions](../../evals/research-critic/README.md).

## Configure research alerts

Set `researchNotifications` in the environment's `settings.json`. Use secret provider references for webhook URLs and bot tokens. Set `appOrigin` to the HTTPS address you use to open this environment's web app from your device. If omitted, links use the hosted app at `https://app.t3.codes`.

```json
{
  "researchNotifications": {
    "appOrigin": "https://mulagent.example",
    "destinations": [
      {
        "kind": "webhook",
        "url": { "provider": "team", "reference": "op://Research/Automation/webhook" }
      },
      {
        "kind": "slack",
        "url": { "provider": "team", "reference": "op://Research/Slack/webhook" }
      },
      {
        "kind": "telegram",
        "botToken": { "provider": "team", "reference": "op://Research/Telegram/token" },
        "chatId": "-12345678"
      }
    ]
  }
}
```

Each destination receives a message when a question, gate, compute hold, or claim review opens and when an experiment run finishes or fails.

## Configure a compute backend

Open **Compute** and choose the machine that hosts your project. Each machine manages its own backends and cloud accounts. **Local** runs jobs on that machine, even when you open MulAgent from another device. Choose **GPU server** to reach another host over SSH from the selected machine.

Choose **Add backend** and enter a display label. MulAgent suggests an unused ID. For local, SSH, Slurm, and PBS backends, select a container runtime and default image or explicitly allow jobs without a container. For Kubernetes and RunPod, configure network isolation on the cluster or endpoint before enabling the corresponding switch.

**Add backend** checks the configuration, connection, staging directory, and capacity before saving. **Test connection** runs the same checks without saving or submitting a job. If a check fails, correct the setting and try again. Edits apply to new jobs. Wait for active jobs to finish before removing a backend or changing its ID.

### Ray Jobs

Choose **Queue system → Ray Jobs**. Enter the [Ray dashboard](https://docs.ray.io/en/latest/cluster/running-applications/job-submission/api.html) address as seen from the submission machine. To submit through SSH, enter the Ray head node’s SSH alias and use its local dashboard address. The submission machine needs Python 3 and the workers need `sh` and `timeout`. Use the same shared workspace path on the submission machine and every worker so MulAgent can collect logs and artifacts. Only allow direct execution on workers you trust.

MulAgent uses the submission machine’s [Ray token](https://docs.ray.io/en/latest/ray-core/internals/token-authentication.html) for `http://127.0.0.1:8265` by default. For another authenticated dashboard, set `RAY_DASHBOARD_URL` on the submission machine to the exact address you enter. Use HTTPS or SSH for remote access. The token stays on that machine.

### Cloud GPUs

If the server already has an active Modal token profile or a RunPod API key in its environment, Compute checks that account and shows **Server login**. Choose **Use another account** to supply separate credentials. Disconnecting the saved account restores the server login. Jobs on that machine share the provider account.

The machine hosting your project needs `python3` and `rsync`. Install the provider package for that Python interpreter or put the command from its virtual environment on the server’s `PATH`.

- **RunPod** uses the [Serverless API](https://docs.runpod.io/serverless/endpoints/operation-reference) directly. Connect with an API key and enter the ID of an endpoint configured with the [MulAgent worker](../../packages/research-backends/src/runpod_worker.py). The connection check reads endpoint health without starting a worker.
- **Modal** uses the [Modal Python package and CLI](https://modal.com/docs/guide) (`modal`). Connect with a token ID and secret to see published GPU prices. Modal does not report a credit balance.
- **Colab** uses the [Google Colab CLI](https://github.com/googlecolab/google-colab-cli) (`google-colab-cli`, command `colab`). Open the Google sign-in link on any device and paste the verification code back into Compute. Colab reports your compute-unit balance and account-wide hourly usage. Choose one GPU and set an estimated hourly rate in USD. The cost estimate uses $0.10 per compute unit. Each job runs in a dedicated disposable VM with open network access.

### File configuration

To configure backends by hand, edit `research-backends.yaml` beside the environment’s `settings.json` and choose **Refresh** in **Compute**. If the file has an error, the last valid configuration stays active. Fix the file and reload it before making changes in Compute. A local CPU backend can use this configuration.

```yaml
backends:
  - description:
      id: local
      kind: local
      label: Local CPU
      gpusTotal: 0
      usdPerGpuHour: 0
      healthy: true
      preemptible: false
    workRoot: /var/tmp/mulagent-jobs
    maxConcurrent: 2
    spendCapUsd: 0
    containerRuntime: docker
    defaultImage: my-research-image:1
```

Choose an absolute, writable `workRoot` outside the project checkout. MulAgent uses `rsync` to stage the workspace. For SSH destinations, install it on both machines. Install Python and the MulAgent SDK in your image. The SDK writes authenticated receipts and declared artifacts into the job workspace for the server to collect. Docker and Podman jobs disable container networking by default. A backend can select a configured network by adding its name to `networks` and setting `network` to that name. On Kubernetes and RunPod, set `isolatedNetwork: true` after configuring egress isolation at the cluster or endpoint. For jobs that you want to run directly on a host, set `allowBare: true` and omit the image.

Preemptible backends retry once by default and pass the previous attempt’s `MULAGENT_CHECKPOINT_DIR` to the retry. Set `preemptionRetries` to change the retry limit.

Under ask-risky, Gate 2 opens when a job requests more than 20 GPU-hours by default. From an authorized research thread, `research_set_spend_settings` adjusts that threshold and the project’s rolling seven-day LLM spend cap. The cap blocks submissions and holds queued jobs once reported LLM spend reaches it. `research_set_compute_stopped` stops admissions and cancels queued and running research jobs across the environment.

## Configure role models

Workflow roles run in native Claude Code, Codex or Gemini threads. Autonomous projects launch full-access threads in their branch worktree. Ask-risky allows routine edits and gates commands that require escalation. Ask-always requires approval.

To override a role, place `research-routes.json` beside the environment’s `settings.json` and restart the server. Each entry specifies a native instance, its model family, a model ID and a `low` or `high` effort. Preflight uses the debug route. Experiment coding uses the coder route on the toy rung and hardCoder on the small and target rungs. Omitted entries use the defaults. Critic overrides are keyed by the author's family and must use a different family.

```json
{
  "roles": {
    "coder": {
      "instanceId": "codex",
      "family": "openai",
      "model": "gpt-6.2-astra",
      "effort": "high"
    }
  }
}
```

## Record evidence

Log the frozen metric and its matched baseline on the `holdout` split. Log initial and final `loss` on the `train` split. Record `specHash` from `MULAGENT_SPEC_HASH`, the command actually run as `command`, the seed actually used as `seed`, and the training and test example IDs as `trainIds` and `testIds`. When the spec freezes a split hash, include the measured `splitHash`. A pinned evaluation file must match its Git blob before submission and before and after the command. The server checks the SDK receipt and the process exit before publishing the result. If the job reports LLM usage, pass `llm_tokens` and `llm_usd` to SDK `finish()`.

For a multi-seed comparison, use the same change label for the planned seeds and record the same code and data hashes for the matched runs. The report marks evidence preliminary until the integrity checker has all planned seeds, at least three distinct seeds, and a confidence interval that excludes zero.

The job receives `MULAGENT_WORKFLOW_STEP` and `MULAGENT_RUNG`, so the frozen command can switch between reproduction, preflight and variant runs. For preflight, also record `dumb_baseline` on holdout and log at least two `tiny_batch_loss` observations with step numbers.
