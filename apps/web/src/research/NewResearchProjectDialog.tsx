import { DirectorControls } from "./DirectorControls";
import { useCanOperateResearch } from "./rpcClient";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  parseResearchArxivId,
  type ApprovalMode,
  type ResearchProject,
} from "@t3tools/contracts/research";
import { useDebouncedValue } from "@tanstack/react-pacer";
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
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { PaperLookupStatus, PaperPreview } from "./PaperPreview";
import { ResearchGoalPicker, type ResearchGoalWorkflow } from "./ResearchGoalPicker";
import { errorMessage, reportMutationError, getResearchClient } from "./researchStore";
import { WorkflowYamlCodeEditor } from "./WorkflowYamlWidgets";

interface NewResearchProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId?: EnvironmentId | null;
  readonly initialTitle?: string | undefined;
  /** Opens on reproducing this paper. */
  readonly initialPaperId?: string | undefined;
  readonly onCreated: (project: ResearchProject) => void;
}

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

/** The server names a folder after at most this much of a paper's title. */
const PROJECT_NAME_LENGTH = 80;

export function NewResearchProjectDialog(props: NewResearchProjectDialogProps) {
  if (!props.open) return null;
  // The palette can replace an open dialog, and one paper's edits must not carry to the next.
  const subject = [props.environmentId, props.initialPaperId, props.initialTitle];
  return <NewResearchProjectForm key={JSON.stringify(subject)} {...props} />;
}

function NewResearchProjectForm({
  open,
  onOpenChange,
  onCreated,
  environmentId,
  initialTitle = "",
  initialPaperId,
}: NewResearchProjectDialogProps) {
  const gt = useGT();
  const m = useMessages();

  const canOperate = useCanOperateResearch(environmentId);
  const [title, setTitle] = useState(initialTitle);
  const [goal, setGoal] = useState("");
  const [paper, setPaper] = useState(initialPaperId ?? "");
  const [settledPaper, paperDebouncer] = useDebouncedValue(paper, { wait: 400 });
  const [workflow, setWorkflow] = useState<ResearchGoalWorkflow>(
    initialPaperId === undefined ? "research.yaml" : "reproduce.yaml",
  );
  const [workflowPrompt, setWorkflowPrompt] = useState("");
  const [workflowSource, setWorkflowSource] = useState("");
  const [showYamlEditor, setShowYamlEditor] = useState(false);
  const [generatingWorkflow, setGeneratingWorkflow] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("ask-risky");
  const [directorWorkers, setDirectorWorkers] = useState(0);
  const [uncappedCompute, setUncappedCompute] = useState(false);
  const [gpuHours, setGpuHours] = useState("40");
  const [usdBudget, setUsdBudget] = useState("150");
  const [llmUsdPerWeek, setLlmUsdPerWeek] = useState("45");
  const [submitting, setSubmitting] = useState(false);
  const generationSeqRef = useRef(0);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const isCustomWorkflow = workflow === "custom";
  const isReproduction = workflow === "reproduce.yaml";
  const canDirect = workflow === "research.yaml" || isReproduction || workflow === "hillclimb.yaml";
  const arxivId = isReproduction ? parseResearchArxivId(paper) : undefined;
  const invalidPaper = isReproduction && !!paper.trim() && !arxivId;
  // A half-typed ID is not a mistake yet, and a lookup per keystroke would hit arXiv's rate limit.
  const showInvalidPaper = invalidPaper && settledPaper === paper;
  const paperSettled = parseResearchArxivId(settledPaper) === arxivId;
  const paperUrl = arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined;
  const defaultTarget = gt`Reproduce the main result using the published metric and data split.`;
  const projectGoal = paperUrl ? `${goal.trim() || defaultTarget}\n${paperUrl}` : goal.trim();
  const hasWorkflowSource = workflowSource.trim().length > 0;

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
          setWorkflowError(errorMessage(error));
          setGeneratingWorkflow(false);
        },
      );
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedSource = workflowSource.trim();
    if (
      !canOperate ||
      !projectGoal ||
      invalidPaper ||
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
    void client
      .startProject(
        projectGoal,
        workflow,
        approvalMode,
        budget,
        title.trim() || undefined,
        environmentId ?? undefined,
        uncappedCompute || undefined,
        isCustomWorkflow ? trimmedSource : undefined,
        { arxivId, directorWorkers: canDirect && directorWorkers ? directorWorkers : undefined },
      )
      .then(
        (created) => {
          // Another dialog took this one's place, so closing or navigating would interrupt it.
          if (!formRef.current) return;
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
      <DialogPopup
        className="max-h-[calc(100dvh-3rem)] sm:max-w-2xl"
        // A paper makes Start usable at once. Focus there would let a held Enter spend the budget.
        initialFocus={
          initialPaperId === undefined
            ? undefined
            : (openType) => (openType === "touch" ? true : goalRef.current)
        }
      >
        <form ref={formRef} className="flex min-h-0 flex-col" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>
              <T>Start research in a new project</T>
            </DialogTitle>
            <DialogDescription>
              <T>Pick a goal, then set what the agents may spend and decide on their own.</T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <ResearchGoalPicker
              value={workflow}
              disabled={submitting}
              onChange={(next) => {
                if (next !== "custom") cancelWorkflowGeneration();
                setWorkflow(next);
                setWorkflowError(null);
              }}
            />

            {isReproduction ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="new-research-paper">
                  <T>Paper link or arXiv ID (optional)</T>
                </Label>
                <Input
                  id="new-research-paper"
                  value={paper}
                  disabled={submitting}
                  onChange={(event) => setPaper(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    // After pasting a link, Enter means "look it up", not "start spending".
                    event.preventDefault();
                    paperDebouncer.flush();
                  }}
                  placeholder="https://arxiv.org/abs/1706.03762v7"
                  aria-invalid={showInvalidPaper}
                  aria-describedby={showInvalidPaper ? "new-research-paper-error" : undefined}
                />
                {showInvalidPaper ? (
                  <p
                    id="new-research-paper-error"
                    role="alert"
                    className="text-xs text-destructive-foreground"
                  >
                    <T>Enter an arXiv or alphaXiv link, or an arXiv ID.</T>
                  </p>
                ) : !arxivId ? null : !paperSettled ? (
                  <PaperLookupStatus />
                ) : (
                  <PaperPreview
                    key={JSON.stringify([environmentId, arxivId])}
                    environmentId={environmentId ?? undefined}
                    arxivId={arxivId}
                    onUseTitle={
                      title.trim() || submitting
                        ? undefined
                        : (paperTitle) =>
                            setTitle(paperTitle.trim().slice(0, PROJECT_NAME_LENGTH).trimEnd())
                    }
                  />
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-research-goal">
                {paperUrl ? <T>Reproduction target (optional)</T> : <T>Research goal</T>}
              </Label>
              <Textarea
                ref={goalRef}
                id="new-research-goal"
                rows={3}
                required={!paperUrl}
                value={goal}
                disabled={submitting}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={
                  paperUrl
                    ? defaultTarget
                    : gt`Describe the hypothesis, benchmark, baseline, or theorem to investigate`
                }
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-research-title">
                <T>Project name (optional)</T>
              </Label>
              <Input
                id="new-research-title"
                value={title}
                disabled={submitting}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={gt`e.g. world-model-planning`}
              />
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
                    disabled={!canOperate || submitting || generatingWorkflow}
                    placeholder={
                      hasWorkflowSource
                        ? gt`Describe changes to apply to the workflow below`
                        : gt`e.g. Survey papers, run two parallel baselines, then critique and write a report`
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
                      {hasWorkflowSource ? <T>Revise</T> : <T>Generate workflow</T>}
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
                disabled={submitting}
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
            {canDirect ? (
              <div className="rounded-lg border border-border px-3 py-2.5">
                <DirectorControls
                  workers={directorWorkers}
                  disabled={submitting}
                  onChange={setDirectorWorkers}
                />
              </div>
            ) : null}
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
                  size="sm"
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
                !projectGoal ||
                invalidPaper ||
                (isCustomWorkflow && !hasWorkflowSource)
              }
            >
              {submitting && paperUrl ? <T>Looking up paper…</T> : <T>Start research loop</T>}
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
