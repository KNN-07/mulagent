import { useCanOperateResearch } from "./rpcClient";
import type { ApprovalMode, EnvironmentId, ResearchProject } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState, type FormEvent } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";

import { reportMutationError, getResearchClient } from "./researchStore";

interface NewResearchProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId?: EnvironmentId | null;
  readonly initialTitle?: string;
  readonly onCreated: (project: ResearchProject) => void;
}

const WORKFLOW_PRESETS = [
  {
    value: "research.yaml",
    label: msg("research.yaml (full survey, ideas, fan-out, critic, report)"),
  },
  {
    value: "hillclimb.yaml",
    label: msg("hillclimb.yaml (fixed-budget autoresearch loop)"),
  },
  {
    value: "reproduce.yaml",
    label: msg("reproduce.yaml (paper baseline reproduction and audit)"),
  },
  {
    value: "survey.yaml",
    label: msg("survey.yaml (literature synthesis and taxonomy)"),
  },
  {
    value: "prove.yaml",
    label: msg("prove.yaml (Lean 4 formal verification loop)"),
  },
] as const;

const APPROVAL_OPTIONS: ReadonlyArray<{
  readonly value: ApprovalMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "ask-always",
    label: msg("Ask at every gate"),
    description: msg("Pause before specs, scale promotions, and every finding."),
  },
  {
    value: "ask-risky",
    label: msg("Ask for risky actions"),
    description: msg("Run toy and small rungs automatically; pause at budget and claim gates."),
  },
  {
    value: "autonomous",
    label: msg("Autonomous within budget"),
    description: msg("Execute until the budget cap or stop rule is reached, then deliver report."),
  },
];

export function NewResearchProjectDialog(props: NewResearchProjectDialogProps) {
  return props.open ? <NewResearchProjectForm {...props} /> : null;
}

function NewResearchProjectForm({
  open,
  onOpenChange,
  onCreated,
  environmentId,
  initialTitle = "",
}: NewResearchProjectDialogProps) {
  const gt = useGT();
  const m = useMessages();

  const canOperate = useCanOperateResearch(environmentId);
  const [title, setTitle] = useState(initialTitle);
  const [goal, setGoal] = useState("");
  const [workflow, setWorkflow] = useState<string>("research.yaml");
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("ask-risky");
  const [gpuHours, setGpuHours] = useState("40");
  const [usdBudget, setUsdBudget] = useState("150");
  const [llmUsdPerWeek, setLlmUsdPerWeek] = useState("45");
  const [submitting, setSubmitting] = useState(false);

  const selectedWorkflow =
    WORKFLOW_PRESETS.find((preset) => preset.value === workflow) ?? WORKFLOW_PRESETS[0];

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedGoal = goal.trim();
    if (!canOperate || !trimmedGoal || submitting) return;
    setSubmitting(true);
    const client = getResearchClient();
    void client
      .startProject(
        trimmedGoal,
        workflow,
        approvalMode,
        {
          gpuHours: Number(gpuHours),
          usd: Number(usdBudget),
          llmUsdPerWeek: Number(llmUsdPerWeek),
        },
        title.trim() || undefined,
        environmentId ?? undefined,
      )
      .then(
        (created) => {
          onOpenChange(false);
          onCreated(created);
        },
        (error) => {
          reportMutationError(error);
          setSubmitting(false);
        },
      );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-h-[calc(100dvh-3rem)]">
        <form className="flex min-h-0 flex-col" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>
              <T>Start research in a new project</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Define the research goal, workflow DAG, approval policy, and compute budget caps.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-research-title">
                <T>Project slug (optional)</T>
              </Label>
              <Input
                id="new-research-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={gt("e.g. world-model-planning")}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-research-goal">
                <T>Research goal</T>
              </Label>
              <Textarea
                id="new-research-goal"
                rows={3}
                required
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={gt(
                  "Describe the hypothesis, benchmark, baseline, or theorem to investigate",
                )}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-research-workflow">
                <T>Workflow preset</T>
              </Label>
              <Select
                value={workflow}
                onValueChange={(next) => {
                  if (typeof next === "string") setWorkflow(next);
                }}
              >
                <SelectTrigger id="new-research-workflow">
                  <SelectValue>{m(selectedWorkflow.label)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {WORKFLOW_PRESETS.map((preset) => (
                    <SelectItem key={preset.value} value={preset.value}>
                      {m(preset.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <fieldset className="flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 text-sm font-medium text-foreground">
                <T>Approval mode</T>
              </legend>
              <RadioGroup
                value={approvalMode}
                onValueChange={(next) => {
                  if (next === "ask-always" || next === "ask-risky" || next === "autonomous") {
                    setApprovalMode(next);
                  }
                }}
              >
                {APPROVAL_OPTIONS.map((option) => {
                  const id = `approval-mode-${option.value}`;
                  return (
                    <label
                      key={option.value}
                      htmlFor={id}
                      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-2.5 hover:bg-accent/40"
                    >
                      <Radio id={id} value={option.value} className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-foreground">{m(option.label)}</div>
                        <div className="text-xs text-muted-foreground">{m(option.description)}</div>
                      </div>
                    </label>
                  );
                })}
              </RadioGroup>
            </fieldset>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="new-research-gpu-hours">
                  <T>GPU-hours cap</T>
                </Label>
                <Input
                  id="new-research-gpu-hours"
                  type="number"
                  required
                  min={0}
                  step="any"
                  font="mono"
                  value={gpuHours}
                  onChange={(event) => setGpuHours(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="new-research-usd">
                  <T>Compute USD cap</T>
                </Label>
                <Input
                  id="new-research-usd"
                  type="number"
                  required
                  min={0}
                  step="any"
                  font="mono"
                  value={usdBudget}
                  onChange={(event) => setUsdBudget(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="new-research-llm-usd">
                  <T>LLM USD / week</T>
                </Label>
                <Input
                  id="new-research-llm-usd"
                  type="number"
                  required
                  min={0}
                  step="any"
                  font="mono"
                  value={llmUsdPerWeek}
                  onChange={(event) => setLlmUsdPerWeek(event.target.value)}
                />
              </div>
            </div>
          </DialogPanel>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <DialogAction
              type="submit"
              disabled={!canOperate || submitting || goal.trim().length === 0}
            >
              <T>Start research loop</T>
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
