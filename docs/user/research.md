# Running a research project

Start with a question, a comparison, and a condition that would change your mind. For example, “Does the new policy outperform the baseline on unseen maps at the same training budget?” Decide how you will measure that before asking agents to try alternatives.

## Choose a workflow

Add a folder to open its **Overview**. The global command palette opens the new overview even when a draft is visible. To move an existing draft and keep it open, use **Add Project** in that draft’s project picker. Enter the question and choose **Start research** when you are ready. The question is fixed once the project starts. To start from a goal instead, open **Research → Start research in a new project** on the machine that should run the work.

| Goal                        | Choose                      | What to review                                                                            |
| --------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| Test competing explanations | **Ask a research question** | Choose ideas at the gate, then compare independent branches and review the claims.        |
| Check an existing result    | **Reproduce a paper**       | Compare the reproduction with its reference under the same evaluation protocol.           |
| Optimize a fixed evaluation | **Optimize a metric**       | Pin the evaluator, limit editable files, and follow retained changes in **Autoresearch**. |
| Understand prior work       | **Literature survey**       | Read the cited themes, published baselines, and open questions in **Report**.             |
| Check a formal statement    | **Formal proof**            | Compare the statement and its back-translation before approving a proof attempt.          |

The last two are under **More workflows**, with **Custom workflow** for describing your own steps or writing the YAML. Opening it also shows the preset file behind each goal.

To reproduce a paper, paste its arXiv or alphaXiv link, or an arXiv ID such as `1706.03762v7`, into the global command palette and choose **Reproduce paper**. You can also choose **Reproduce a paper** in **Start research in a new project** and enter it there. A preview shows the paper and a code repository if its abstract links to one. You can start without waiting for the preview. Name a specific table or result under **Reproduction target**, or leave it blank to investigate the main result. When you start, the selected server looks up the paper on arXiv and saves its metadata in **Report → Literature**. An unversioned ID selects the latest available version. If the requested version cannot be found, no project is created. You can also leave the paper field blank and describe a reproduction in your own words.

## Follow a project from question to report

| Stage                 | Where to work                                   | Decision or evidence                                                                                                                                                                          |
| --------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frame the question    | **Overview**, **Compute**                       | Set the goal, approval policy, and spending limits. Check that a backend can run the proposed workload.                                                                                       |
| Survey prior work     | **Threads**, **Report → Literature**            | Inspect source material and separate published results from your own measurements.                                                                                                            |
| Select hypotheses     | **Map**, **Overview → Needs you**               | Compare proposed directions, answer questions, and choose what to investigate.                                                                                                                |
| Freeze the plan       | branch workspace → **Plan**, **Lineage → YAML** | Check the baseline, metric direction, evaluation split, seeds, and stop rule. Revise future steps before they start.                                                                          |
| Reproduce and run     | **Agents**, **Compute**, **Autoresearch**       | Follow the active roles and jobs. Resolve holds before allocating more compute.                                                                                                               |
| Analyze               | **Overview**, **Experiment log**, **Lineage**   | Inspect a point on the chart or step between runs. Open the run number on the best result to see metrics, code, and integrity checks. Include failures and discarded changes in the analysis. |
| Challenge conclusions | **Gate review**                                 | Read the critic’s objections and caveats. Approve, reject, or send a claim back for evidence.                                                                                                 |
| Report and iterate    | **Report**, branch workspace                    | Refresh the report when it says the project has newer activity. Select a value to inspect its run. Fork a branch to investigate an alternative.                                               |

Expand **Workflow** on the overview to read stage summaries. The counter includes finished, skipped, failed, and pruned steps. Check the status of each step before interpreting completion as success. In **Autoresearch**, pausing lets submitted jobs finish and prevents the next trial from starting. Stopping prunes the branch and requests cancellation of its jobs.

### Review and revise a plan

Open a branch and choose **Plan**, or read the selected branch’s plan at the end of the **Overview**. It shows the hypothesis, success criterion, evaluation protocol, budget and prior work that the branch’s runs are held to.

A frozen plan never changes. To test a different version, choose **Revise as new experiment**, edit the plan and create it. MulAgent freezes the new plan on its own branch and starts it at the smallest scale. The original branch keeps its plan and evidence. If the server rejects the plan, your edits stay in the form so that you can correct them.

### Monitor a running experiment

Open a branch’s **Results** or **Autoresearch** to follow active runs. With the current Python SDK, training loss, step, and holdout scores appear as the backend delivers job logs. Live readings are provisional. The server checks the completed run separately before using its results in a finding.

The monitor flags a score worse than its baseline, a non-finite measurement, or a ten-minute gap after receiving metrics. A quiet job may still be working, especially during evaluation or when a backend buffers logs. Check the run before stopping it.

Select a run in the experiment log, a branch’s **Results** or **Autoresearch** to inspect it. The inspector compares the result with its paired baseline and shows the commit, frozen plan and spend behind it. **Logs** reads the job’s latest output when you open it. **Artifacts** shows figures, previews text, tables and notebooks, and downloads files up to 10 MiB. Larger files, such as checkpoints, stay on the machine that hosts the project, and the inspector lists their size and SHA-256.

To compare any two runs in a project, even from different branches, choose **Compare runs** in the experiment log and select a base run, then a target run. Read the verdict first. **Compatible** means that both runs were measured the same way, **Caution** means that the plans differ or some evidence is missing, and **Incompatible** means that a difference in the metrics may come from the protocol rather than the change. The comparison also shows the parameters, resources and code that differ.

To stop one bad run without stopping the whole branch yourself, choose **Cancel run**. The run stays in the log as cancelled. If no other run passes that step, the workflow may prune the branch. If the inspector reports missing evidence, fix the backend problem it names and choose **Retry collection**.

To request cancellation when a live measurement is NaN or infinite, enable **Stop runs on NaN or infinity** on the project overview. It starts off and applies to running and future jobs. Switching it off prevents new cancellation requests. It cannot undo one already sent. A delayed or unavailable live log can also delay or prevent early stopping.

On shared workspaces, the current SDK also saves the latest preview beside the job receipts, so a buffered log does not hide progress. For isolated workers that can reach your server, set `MULAGENT_PROGRESS_ORIGIN` on the **server** to its trusted HTTPS origin, for example `https://research.example.org` without a trailing slash. Restart the server before submitting jobs. The SDK sends authenticated, attempt-specific measurements to that origin in the background. Leave this unset unless you control the destination. Workers with no shared storage, reachable callback, or live log may only report at completion.

## Adapt the comparison to your field

- For **machine learning and reinforcement learning**, compare the same evaluation split or environment set, training budget, and seed plan. Keep the evaluation fixed when changing the model or policy.
- For **quantitative research**, specify what information was available at each point in time. Record the evaluation window, reference model, and cost assumptions. Check later periods separately before drawing conclusions.
- For **bioinformatics** on a public, de-identified benchmark, record the dataset release and preprocessing version. Group related samples together when defining evaluation splits and check whether the result transfers to a held-out cohort.

The built-in experiment checks expect a training process, decreasing training loss, separate training and test IDs, and a matched holdout baseline. A standalone backtest or descriptive analysis may have no training loss. Use the survey, threads, and files for that work and document the field-specific checks separately. Do not invent training measurements to pass a gate.

## Work with agents

Enable **Swarm director** when starting a research, reproduction or hillclimb project, or from an active project's **Overview**. Choose one to eight parallel workers. The director uses your configured text generation model to prioritize ready experiment branches and brief their workers with results from other branches. It may use model credits. If the model is unavailable or produces invalid assignments, workers follow the standard experiment roles. Lowering the limit affects new assignments. Switching the director off resumes normal workflow dispatch without cancelling existing jobs.

The director can retry a failed experiment step once and transfer unspent GPU-hours from completed or pruned branches after their jobs settle. The project cap, approval policy, evaluation locks, independent critic and human claim decisions still apply. Hillclimb uses its existing trial and stop rules.

In **Agents → Branch board**, choose a research project to see which branches need attention, which are running and which have finished. Select a run to inspect its measurements, or choose **Open in chat** on a branch to steer the linked agent.

Each experiment branch works in its own Git worktree. Open **Project threads** to find every non-archived conversation in the project. Read the transcript and send follow-ups in chat. A branch with a linked thread shows the recipient for guidance and offers **Open in chat**. Select the project name above a conversation to return to its threads, or use the **Research** tab to open the branch workspace or project overview.

To follow an experiment beside its conversation on web and desktop, choose **Research** in the thread header or press `mod+alt+r`. It opens as a tab in the right panel next to **Diff**, **Files** and **Terminal**, so opening a file or diff keeps it there. Answer an open decision, watch active runs, keep or undo pending edits, and select a run to open it in the experiment log. The command palette also opens **Agents**, **Autoresearch**, **Compute**, the experiment log and research projects.

New installs group the sidebar by project. To switch an existing install, turn on **Boring sidebar (group by project)** in **Settings → Labs**.

In the full research workflow, MulAgent searches for papers, builds a cited survey, and ranks ideas using pairwise comparisons and a search for similar work. At the idea gate, select one to three ideas to plan. Each selected idea gets a frozen experiment spec with a stop rule. Planning stops if no configured backend can meet a spec's resource request.

The scout and novelty checks send search terms to arXiv, Semantic Scholar, alphaXiv, PubMed and the bioRxiv index on OpenAlex. Set `OPENALEX_API_KEY` on the server for a separate request allowance and broader OpenAlex searches. A search can continue when one index is unavailable. Ask an agent to search a specific index in chat and save relevant papers to the project. For example, ask "Search PubMed for recent papers on visual perception and save the closest matches."

To look for papers yourself, choose **Browse papers** on **Overview** or **Literature** on **Report**. It lists the papers saved in the project and searches the same indexes. arXiv results cover the last three months, so use another source for older work. If a source is unavailable, the results name it. Choose **Reproduce paper** on a result to start a new project from it. Searching does not save papers to the project.

Each idea explains how it differs from prior work. Open **Prior work** in the report for an experiment to see its sources and the comparisons saved with its plan. The survey requires a page excerpt before it can cite a baseline score. Select a citation in **Literature** to find the paper and expand its saved excerpts.

MulAgent gives each frozen spec its own branch and a share of the project GPU-hour budget. A fork takes half of its parent's uncommitted budget. Each branch needs passing reproduction and preflight runs before it can try a variant. Analysis waits for every branch to finish and includes pruned branches and their postmortems. A stop rule can combine `minGain=0` and `maxGpuHours=4` to prune on the lower bound of the gain interval or the branch's GPU-hour spend.

Hillclimb requires a pinned evaluation file and an explicit list of editable paths. It restores the best retained files after a discarded or crashed trial and continues up to the budget or trial limit. Uncapped compute lets work continue beyond project and branch compute budgets while backend limits, experiment stop rules, risk approvals, and the weekly LLM cap still apply. Switching back to capped compute reapplies the saved limits. If the plan includes theoretical claims, review the Lean statements and their back-translations before proof attempts begin. For verification, configure a local Docker or Podman backend whose default image starts in a Lake project with Mathlib already built.

At Gate 3, you can approve a claim that passed the critic, send a claim back for more evidence, or reject it. Claims the critic broke stay in review until you send them back or reject them. The report stays pending until you resolve every claim.

## Decide from your phone

Open a research thread in the mobile app and choose **Research decisions** in the header. You can submit a ballot, review a claim with its evidence and critic feedback, or approve or cancel a compute hold after checking its branch, seed, GPU-hours and maximum cost. Under **Experiment runs**, cancel a queued or running run, or retry collecting evidence that is missing. Open the project on web or desktop to read logs and artifacts. The thread list shows whether research is running, waiting on a question, ready for review, done, failed, or stopped.

Linked mobile devices receive research alerts through your existing approval, input, completion, and failure notification preferences in T3 Connect.

## Save or share results

Refresh **Report**, then open **Download**. Choose HTML for an offline copy of the displayed report, JSON for a machine-readable record of the current plans, runs, metrics and approved findings, or LaTeX for a manuscript draft with references and linked evidence tables. Review the text before sharing. The JSON includes source identifiers, so a colleague will need access to the original repository to inspect those commits. It omits the code itself, chat history, commands and raw logs.

### Sync a manuscript with Overleaf

Use an existing Overleaf Cloud project with [Git integration](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration). Set the [Git authentication token](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration/git-integration-authentication-tokens) as `OVERLEAF_GIT_TOKEN` in the environment of the server hosting your research and restart that server. Anyone authorized to operate research on this server can use its Overleaf access. Use a trusted server and account.

1. Open **Report → Overleaf**, enter the Overleaf project URL and choose **Link and review**. This reads the remote project without publishing. Later, use **Check for changes**.
2. **Pull from Overleaf** saves a copy of `mulagent.tex` on this server. Use **Download saved copy** to retrieve it. Edits in the manuscript never change findings in the research ledger.
3. Once a finding is approved, review **Publish preview** and choose **Publish to Overleaf**. This writes only `mulagent.tex` and leaves `main.tex` untouched. To compile the manuscript, select `mulagent.tex` as the main document in Overleaf and choose LuaLaTeX.

If the file already exists, inspect **Overleaf copy** before confirming replacement. After the first pull or publication, MulAgent merges independent edits into the preview. Overlapping changes block publication until resolved. A changed revision requires a fresh review. **Unlink** disconnects the project and keeps your last saved copy. Sync supports UTF-8 manuscripts up to 256 KiB.

## Move research to another machine

On **Report**, choose **Export bundle** to save a Git bundle on the project machine. It contains the current commit and its history, retained run checkpoints, metrics, plans with commands removed, literature and approved findings. Check the source history and checkpoints for secrets before sharing. Uncommitted changes outside checkpoints, chat history, raw logs, backend settings and credentials from server configuration stay behind. Export supports SHA-1 Git repositories with a committed project root, bundles up to 512 MiB and evidence up to 2 MiB.

Copy the file to the destination machine. In **Research projects** on that machine, choose **Import bundle** and enter the full path to the `.bundle` file. The new project opens **Report → Imported evidence**. Previous runs remain separate from any new research. Import does not start jobs, configure remotes or check out files. Inspect the `research-import` branch before switching to it. Both bundle operations require permission to maintain the environment.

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

Open **Compute** and choose the machine that hosts your project. Each machine manages its own backends and cloud accounts, even when you open MulAgent from another device.

There are two ways to use a GPU node:

- **As compute only.** The managing machine sends jobs to it over SSH or through a cluster queue. The node needs no MulAgent install. Choose **Add compute**.
- **As its own host.** Agents, files and worktrees live on the node. Install MulAgent there, or on a small server beside it, and choose **Connect another host**. This also suits a node that the managing machine cannot reach through a strict VPN. See [Remote access](./remote-access.md).

**Add compute** has three steps:

1. Choose how jobs run: on this machine, on a remote GPU server, through a cluster queue, or in a cloud sandbox rented for each job.
2. Enter a display label and the settings for that choice. This machine starts with its detected GPUs and container runtime. For local, SSH, Slurm and PBS backends, enter a default image or explicitly allow jobs without a container. For Kubernetes and RunPod, configure network isolation on the cluster or endpoint before enabling the switch. The backend ID, workspace path, container networks and node limits are under **Advanced**.
3. Review the summary and choose **Verify & save**. MulAgent checks the configuration, connection, staging directory and capacity before saving. **Test connection** runs the same checks without saving or submitting a job. If a check fails, go back to correct the setting.

Editing a backend opens its settings directly, and testing before you save is optional. Edits apply to new jobs. Wait for active jobs to finish before removing a backend or changing its ID.

### SSH aliases and gateways

For a remote GPU server or a cluster queue, pick a saved host from the managing machine’s `~/.ssh/config`. Its port, user and jump host come with it. You can also type `user@host`.

Some campus VPNs reach every server through one gateway address, with a different port for each. Open **Gateway, port & jump host** and enter:

- **SSH port**: the gateway port that forwards to this server, such as `2201`.
- **Host key alias**: the server’s own name or address, such as `192.0.2.20`. Without it, SSH sees several servers at one address and may reject the host key.
- **Jump host**: a bastion to connect through, such as `alice@bastion.edu`.

### Ray Jobs

Choose **Cluster queue → Ray Jobs**. Enter the [Ray dashboard](https://docs.ray.io/en/latest/cluster/running-applications/job-submission/api.html) address as seen from the submission machine. To submit through SSH, enter the Ray head node’s SSH alias and use its local dashboard address. The submission machine needs Python 3 and the workers need `sh` and `timeout`. Use the same shared workspace path on the submission machine and every worker so MulAgent can collect logs and artifacts. Only allow direct execution on workers you trust.

MulAgent uses the submission machine’s [Ray token](https://docs.ray.io/en/latest/ray-core/internals/token-authentication.html) for `http://127.0.0.1:8265` by default. For another authenticated dashboard, set `RAY_DASHBOARD_URL` on the submission machine to the exact address you enter. Use HTTPS or SSH for remote access. The token stays on that machine.

### Cloud GPUs

Under **Cloud accounts** on the Compute page, select a provider to check its account, then connect or disconnect it. Accounts are only checked when you open them.

If the server has a Modal token profile, a RunPod API key, or a Hugging Face login, Compute checks that account and shows **Server login**. Choose **Use another account** to supply separate credentials. Disconnecting the saved account restores the server login. Jobs on that machine share the provider account.

The machine hosting your project needs `python3` and `rsync`. Install the provider package for that Python interpreter or put the command from its virtual environment on the server’s `PATH`.

- **RunPod** uses the [Serverless API](https://docs.runpod.io/serverless/endpoints/operation-reference) directly. Connect with an API key and enter the ID of an endpoint configured with the [MulAgent worker](../../packages/research-backends/src/runpod_worker.py). The connection check reads endpoint health without starting a worker.
- **Modal** uses the [Modal Python package and CLI](https://modal.com/docs/guide) (`modal`). Connect with a token ID and secret to see published GPU prices. Modal does not report a credit balance.
- **Colab** uses the [Google Colab CLI](https://github.com/googlecolab/google-colab-cli) (`google-colab-cli`, command `colab`). Open the Google sign-in link on any device and paste the verification code back into Compute. Colab reports your compute-unit balance and account-wide hourly usage. Choose one GPU and set an estimated hourly rate in USD. The cost estimate uses $0.10 per compute unit. Each job runs in a dedicated disposable VM with open network access.

### Rent GPUs with Hugging Face Jobs

Choose **Ephemeral cloud sandbox → Hugging Face Jobs**. Install `huggingface_hub` 2.7 or later for the server’s Python interpreter or put its `hf` command on the server’s `PATH`. Connect an account with available compute credits and permission to run Jobs and manage private Storage Buckets. Pick a GPU configuration and enter an image containing Python 3, `tar`, the MulAgent SDK, and your training dependencies. Each job uses the entire selected GPU configuration on one node with open network access.

MulAgent rechecks the provider rate before each launch, reserves whole billing minutes, and submits a single attempt. The estimate covers compute only. Hugging Face limits the time waiting for hardware to 15 minutes and stops the rental at the requested wall time even if MulAgent disconnects. See [Jobs pricing](https://huggingface.co/docs/hub/en/jobs-pricing) and [timeout behavior](https://huggingface.co/docs/hub/jobs-configuration).

MulAgent uploads the staged workspace to a private bucket for that attempt. Reconnect the server after an interruption so it can collect the output and delete the bucket. If the server cannot reconnect, check the job in Hugging Face before removing any remaining `mulagent-` bucket. The bucket can contain source code and run credentials.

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

For an SSH backend, set `host` to an alias from the submission machine’s `~/.ssh/config` or to a destination such as `alice@gpu01`. You can override the port with `sshPort: 2201` and route through a gateway with `sshJumpHost: alice@ntu-gateway`. Separate multiple jumps with commas. If several servers share a forwarded address, set `sshHostKeyAlias` to the name used to verify that server’s key. The same settings apply to job commands and file transfers.

Choose an absolute, writable `workRoot` outside the project checkout. MulAgent uses `rsync` to stage the workspace. For SSH destinations, install it on both machines. Install Python and the MulAgent SDK in your image. The SDK writes authenticated receipts and declared artifacts into the job workspace for the server to collect. Docker and Podman jobs disable container networking by default. A backend can select a configured network by adding its name to `networks` and setting `network` to that name. On Kubernetes and RunPod, set `isolatedNetwork: true` after configuring egress isolation at the cluster or endpoint. For jobs that you want to run directly on a host, set `allowBare: true` and omit the image.

Preemptible backends retry once by default and pass the previous attempt’s `MULAGENT_CHECKPOINT_DIR` to the retry. Set `preemptionRetries` to change the retry limit.

Under ask-risky, Gate 2 opens when a job requests more than 20 GPU-hours by default. From an authorized research thread, `research_set_spend_settings` adjusts that threshold and the project’s rolling seven-day LLM spend cap. The cap blocks submissions and holds queued jobs once reported LLM spend reaches it. `research_set_compute_stopped` stops admissions and cancels queued and running research jobs across the environment.

## Configure role models

Workflow roles run in native Claude Code, Codex or Gemini threads. Autonomous projects launch full-access threads in their branch worktree. Ask-risky allows routine edits and gates commands that require escalation. Ask-always requires approval.

For built-in routes, MulAgent checks the available models, sign-in state and reported usage limits before dispatch. If the first turn fails to connect, runs out of credits or stalls at capacity before doing work, MulAgent can try another enabled model once. This can switch providers. The critic must still come from a different model family than the author. Set a role override to pin it to one model.

Under ask-risky, Codex can record draft findings and critiques in the corresponding research roles without repeated tool prompts. Explicit permission settings still apply. Claim approval remains a human decision.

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

When you submit a run, MulAgent captures the branch worktree in a local Git checkpoint. The queue and retries use that snapshot, including uncommitted source changes. Keep required source files in Git and provide datasets separately. Ignored untracked files are outside the checkpoint. Expand a run in **Experiment log** to find its source commit.

Log the frozen metric and its matched baseline on the `holdout` split. Log initial and final `loss` on the `train` split. Record `specHash` from `MULAGENT_SPEC_HASH`, the command actually run as `command`, the seed actually used as `seed`, and the training and test example IDs as `trainIds` and `testIds`. When the spec freezes a split hash, include the measured `splitHash`. A pinned evaluation file must match its Git blob before submission and before and after the command. The server checks the SDK receipt and the process exit before publishing the result. If the job reports LLM usage, pass `llm_tokens` and `llm_usd` to SDK `finish()`.

For a multi-seed comparison, use the same change label for the planned seeds and record the same code and data hashes for the matched runs. The report marks evidence preliminary until the integrity checker has all planned seeds, at least three distinct seeds, and a confidence interval that excludes zero.

During the experiment step, an agent can submit up to 32 planned seeds together with `research_submit_job` using `seed` and `additionalSeeds`. The jobs share a source checkpoint. Each job still has its own budget and approval checks. If submission stops partway through, check the returned run IDs and retry only the remaining seeds.

For new runs, **keep** means the reproduction matched its baseline, the preflight passed its setup checks, or the experiment beat its own paired baseline. A hillclimb trial must beat the retained result. A discarded result still counts as evidence when its integrity checks pass.

To let the critic recount a classification score, log a small `predictions.json` artifact with aligned `truth` and `predictions` arrays and an optional `baseline` array. Only include labels and predictions you can share with the critic's provider. The critic can receive verified files up to 8 KiB for the first eight cited runs.

The run that completes a trusted comparison stores the mean gain and its 95% bootstrap interval. Cite all runs in that comparison when recording a confirmed finding. When the evidence identifies exactly one comparison, MulAgent attaches its bounds automatically. If several qualify, specify the completing run’s `mulagent.gain_ci_lower` and `mulagent.gain_ci_upper` metrics. The server reserves these names.

The job receives `MULAGENT_WORKFLOW_STEP` and `MULAGENT_RUNG`, so the frozen command can switch between reproduction, preflight and variant runs. For preflight, also record `dumb_baseline` on holdout and log at least two `tiny_batch_loss` observations with step numbers.
