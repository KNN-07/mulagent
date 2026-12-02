# Running a research project

Every project is a research project. Add a folder and MulAgent opens its research overview, with tabs for the map, lineage, threads, files and experiment log. Only **Add Project** in a draft’s own project picker moves the draft to the new project and keeps it open. The global command palette opens the new overview even when a draft is visible. Nothing runs until you enter a research question and choose **Start research**; the question is then fixed for that project. Each branch runs its experiments in a Git worktree. Open a gate to answer a question or approve a job. The sidebar's **Agents**, **Autoresearch**, **Compute** and **Experiment log** pages show work across every project, and you can pause or stop an autoresearch loop from its page; jobs already submitted still finish. The report links measured values to their runs and includes their integrity verdicts.

Open **Project threads** to find every non-archived conversation in the project. Read the transcript and send follow-ups in chat. A branch with a linked thread shows the recipient for guidance and offers **Open in chat**. Select the project name above a conversation to return to its threads, or use the research rail to open the branch workspace or project overview.

New installs group the sidebar by project. To switch an existing install, turn on **Boring sidebar (group by project)** in **Settings → Labs**.

## Configure a compute backend

Open **Research → Compute** to add, test, edit, and remove compute backends. **Test** checks the connection, workspace, and available capacity before you save. Edits apply to new jobs. Wait for active jobs to finish before removing a backend or changing its ID.

To configure backends by hand, edit `research-backends.yaml` beside the environment’s `settings.json` and choose **Refresh** in **Compute**. If the file has an error, the last valid configuration stays active. A local CPU backend can use this configuration.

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
```

Choose an absolute, writable `workRoot` outside the project checkout. Local jobs use `rsync` to stage the workspace. Install Python and the MulAgent SDK in the job environment. For workers on another host or inside a container, set `MULAGENT_LEDGER_URL` in the server environment to an HTTP(S) origin the worker can reach. The default uses the server’s loopback address and port. The server supplies each job with this URL, its run ID, its seed and a run-specific bearer token.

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

Log the frozen metric and its matched baseline on the `holdout` split. Log initial and final `loss` on the `train` split and record the training and test example IDs as `trainIds` and `testIds` parameters. When the spec freezes a split hash, include the measured `splitHash`. A pinned evaluation file must match its Git blob before and after the command. The server checks the SDK receipt and the process exit before publishing the result.

For a multi-seed comparison, use the same change label for the planned seeds and record the same code and data hashes for the matched runs. The report marks evidence preliminary until the integrity checker has all planned seeds, at least three distinct seeds, and a confidence interval that excludes zero.
