import { useCanOperateResearch } from "./rpcClient";
import type { ApprovalMode, EnvironmentId, ResearchProject } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useRef, useState, type FormEvent } from "react";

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
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { reportMutationError, getResearchClient } from "./researchStore";
import { WorkflowNodeSummaryStrip, WorkflowYamlCodeEditor } from "./WorkflowYamlWidgets";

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
  {
    value: "custom",
    label: msg("Describe your own"),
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

const CUSTOM_WORKFLOW_YAML_PLACEHOLDER =
  "name: custom\nnodes:\n  search: { agent: scout }\n  report: { agent: writer, needs: [search] }";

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
  const [workflowPrompt, setWorkflowPrompt] = useState("");
  const [workflowSource, setWorkflowSource] = useState("");
  const [showYamlEditor, setShowYamlEditor] = useState(false);
  const [generatingWorkflow, setGeneratingWorkflow] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("ask-risky");
  const [uncappedCompute, setUncappedCompute] = useState(false);
  const [gpuHours, setGpuHours] = useState("40");
  const [usdBudget, setUsdBudget] = useState("150");
  const [llmUsdPerWeek, setLlmUsdPerWeek] = useState("45");
  const [submitting, setSubmitting] = useState(false);
  const generationSeqRef = useRef(0);

  const isCustomWorkflow = workflow === "custom";
  const hasWorkflowSource = workflowSource.trim().length > 0;
  const selectedWorkflow =
    WORKFLOW_PRESETS.find((preset) => preset.value === workflow) ?? WORKFLOW_PRESETS[0];

  const cancelWorkflowGeneration = () => {
    generationSeqRef.current += 1;
    setGeneratingWorkflow(false);
  };

  const handleGenerateWorkflow = () => {
    const trimmedPrompt = workflowPrompt.trim();
    if (!canOperate || !trimmedPrompt || submitting) return;
    const seq = generationSeqRef.current + 1;
    generationSeqRef.current = seq;
    setGeneratingWorkflow(true);
    setWorkflowError(null);
    const client = getResearchClient();
    const currentSource = workflowSource.trim() || undefined;
    void client
      .generateWorkflow(
        currentSource ? { prompt: trimmedPrompt, currentSource } : { prompt: trimmedPrompt },
        environmentId ?? undefined,
      )
      .then(
        (result) => {
          if (generationSeqRef.current !== seq) return;
          setWorkflowSource(result.source);
          setShowYamlEditor(true);
          setWorkflowPrompt("");
          setGeneratingWorkflow(false);
        },
        (error) => {
          if (generationSeqRef.current !== seq) return;
          const message = error instanceof Error ? error.message : String(error);
          setWorkflowError(message);
          setGeneratingWorkflow(false);
        },
      );
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedGoal = goal.trim();
    const trimmedSource = workflowSource.trim();
    if (
      !canOperate ||
      !trimmedGoal ||
      submitting ||
      generatingWorkflow ||
      (isCustomWorkflow && !trimmedSource)
    ) {
      return;
    }
    setSubmitting(true);
    const client = getResearchClient();
    const budget = {
      gpuHours: Number(gpuHours),
      usd: Number(usdBudget),
      llmUsdPerWeek: Number(llmUsdPerWeek),
    };
    const titleArg = title.trim() || undefined;
    const envArg = environmentId ?? undefined;
    const request = isCustomWorkflow
      ? client.startProject(
          trimmedGoal,
          "custom",
          approvalMode,
          budget,
          titleArg,
          envArg,
          uncappedCompute || undefined,
          trimmedSource,
        )
      : uncappedCompute
        ? client.startProject(trimmedGoal, workflow, approvalMode, budget, titleArg, envArg, true)
        : client.startProject(trimmedGoal, workflow, approvalMode, budget, titleArg, envArg);

    void request.then(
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
        if (!submitting) {
          if (!nextOpen) cancelWorkflowGeneration();
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogPopup
        className={
          isCustomWorkflow ? "max-h-[calc(100dvh-3rem)] sm:max-w-xl" : "max-h-[calc(100dvh-3rem)]"
        }
      >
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
                  if (typeof next === "string") {
                    if (next !== "custom") cancelWorkflowGeneration();
                    setWorkflow(next);
                    setWorkflowError(null);
                  }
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

            {isCustomWorkflow ? (
              <div className="flex flex-col gap-3 rounded-lg border border-border bg-background/60 p-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="new-research-workflow-prompt">
                    {hasWorkflowSource ? (
                      <T>Refine workflow prompt</T>
                    ) : (
                      <T>Describe your workflow</T>
                    )}
                  </Label>
                  <Textarea
                    id="new-research-workflow-prompt"
                    rows={2}
                    value={workflowPrompt}
                    onChange={(event) => setWorkflowPrompt(event.target.value)}
                    disabled={!canOperate || submitting}
                    placeholder={
                      hasWorkflowSource
                        ? gt("Describe changes to apply to the workflow below")
                        : gt(
                            "e.g. Survey papers, run two parallel baselines, then critique and write a report",
                          )
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={
                        !canOperate ||
                        submitting ||
                        generatingWorkflow ||
                        workflowPrompt.trim().length === 0
                      }
                      onClick={handleGenerateWorkflow}
                    >
                      {hasWorkflowSource ? <T>Regenerate</T> : <T>Generate workflow</T>}
                    </Button>
                    {generatingWorkflow ? (
                      <>
                        <span className="text-xs text-muted-foreground" role="status">
                          <T>Generating workflow…</T>
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          onClick={cancelWorkflowGeneration}
                        >
                          <T>Cancel</T>
                        </Button>
                      </>
                    ) : !showYamlEditor && !hasWorkflowSource ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        disabled={submitting}
                        onClick={() => setShowYamlEditor(true)}
                      >
                        <T>Write YAML manually</T>
                      </Button>
                    ) : null}
                  </div>
                </div>

                {workflowError ? (
                  <p role="alert" className="text-xs text-destructive-foreground">
                    {workflowError}
                  </p>
                ) : null}

                {showYamlEditor || hasWorkflowSource ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="new-research-workflow-yaml">
                      <T>Workflow YAML</T>
                    </Label>
                    <WorkflowNodeSummaryStrip source={workflowSource} />
                    <WorkflowYamlCodeEditor
                      id="new-research-workflow-yaml"
                      rows={7}
                      value={workflowSource}
                      onChange={(event) => setWorkflowSource(event.target.value)}
                      disabled={submitting || generatingWorkflow}
                      placeholder={CUSTOM_WORKFLOW_YAML_PLACEHOLDER}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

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

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <Label htmlFor="new-research-uncapped">
                    <T>No compute cap</T>
                  </Label>
                  {uncappedCompute ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <T>
                        Jobs won't be blocked by GPU-hour or dollar limits. The weekly LLM cap still
                        applies.
                      </T>
                    </p>
                  ) : null}
                </div>
                <Switch
                  id="new-research-uncapped"
                  checked={uncappedCompute}
                  onCheckedChange={setUncappedCompute}
                  disabled={submitting}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="new-research-gpu-hours">
                    <T>GPU-hours cap</T>
                  </Label>
                  <Input
                    id="new-research-gpu-hours"
                    type="number"
                    required={!uncappedCompute}
                    disabled={uncappedCompute || submitting}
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
                    required={!uncappedCompute}
                    disabled={uncappedCompute || submitting}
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
                    disabled={submitting}
                    min={0}
                    step="any"
                    font="mono"
                    value={llmUsdPerWeek}
                    onChange={(event) => setLlmUsdPerWeek(event.target.value)}
                  />
                </div>
              </div>
            </div>
          </DialogPanel>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <DialogAction
              type="submit"
              disabled={
                !canOperate ||
                submitting ||
                generatingWorkflow ||
                goal.trim().length === 0 ||
                (isCustomWorkflow && !hasWorkflowSource)
              }
            >
              <T>Start research loop</T>
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
