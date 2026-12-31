import { formatGpuHours } from "@t3tools/client-runtime/state/research";
import {
  buildPlanRevision,
  createPlanRevisionDraft,
  editPlanRevisionDraft,
  isPlanRevisionChanged,
  type PlanRevisionDraft,
  type PlanRevisionError,
  type PlanRevisionErrors,
} from "@t3tools/client-runtime/state/research-plan";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExperimentSpec, ResearchBranch, ResearchProject } from "@t3tools/contracts/research";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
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
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

import { describedBy, Field, FormSection } from "./BackendFormControls";
import { errorMessage, getResearchClient } from "./researchStore";

interface RevisePlanDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly project: ResearchProject;
  readonly branch: ResearchBranch;
  readonly spec: ExperimentSpec;
  readonly canOperate: boolean;
}

type TextFieldName = Exclude<keyof PlanRevisionDraft, "direction">;

const FIELD_ERRORS: Record<PlanRevisionError, string> = {
  required: msg("Enter a value."),
  number: msg("Enter a number."),
  "whole-number": msg("Enter a whole number, zero or more."),
  positive: msg("Enter a number above zero."),
  seeds: msg("Enter different whole numbers, separated by commas."),
};

export function RevisePlanDialog(props: RevisePlanDialogProps) {
  return props.open ? (
    <RevisePlanForm key={JSON.stringify([props.environmentId, props.branch.id])} {...props} />
  ) : null;
}

function RevisePlanForm({
  open,
  onOpenChange,
  environmentId,
  project,
  branch,
  spec,
  canOperate,
}: RevisePlanDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const formId = useId();
  // The branch stays live behind the dialog; its later changes must not replace what was typed.
  const [initial] = useState(() => createPlanRevisionDraft(branch, spec));
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<PlanRevisionErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const changed = isPlanRevisionChanged(initial, draft);
  const mountedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops an answer that arrives after the researcher has left this form
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const update = <Name extends keyof PlanRevisionDraft>(
    name: Name,
    value: PlanRevisionDraft[Name],
  ) => {
    setDraft((current) => editPlanRevisionDraft(initial, current, name, value));
    setErrors((current) => ({ ...current, [name]: undefined }));
    setSubmitError(null);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Events bubble through React's tree, so a form around the plan would also submit.
    event.stopPropagation();
    if (!canOperate || submitting || !changed) return;
    const revision = buildPlanRevision(branch, spec, draft);
    if (revision.errors) {
      setErrors(revision.errors);
      const first = Object.keys(draft).find((name) => name in revision.errors);
      event.currentTarget.ownerDocument.getElementById(`${formId}-${first}`)?.focus();
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    void getResearchClient()
      .revisePlan(revision.input, environmentId)
      .then(
        (child) => {
          if (!mountedRef.current) return;
          onOpenChange(false);
          void navigate({
            to: "/research/env/$environmentId/projects/$projectId/branches/$branchId",
            params: { environmentId, projectId: project.projectId, branchId: child.id },
          });
        },
        (error: unknown) => {
          if (!mountedRef.current) return;
          setSubmitError(errorMessage(error));
          setSubmitting(false);
        },
      );
  };

  const field = (
    name: TextFieldName,
    label: ReactNode,
    options: {
      readonly hint?: ReactNode;
      readonly rows?: number;
      readonly mono?: boolean;
      readonly inputMode?: "decimal" | "numeric";
      readonly placeholder?: string;
    } = {},
  ) => {
    const { hint, rows, mono = false, inputMode, placeholder } = options;
    const id = `${formId}-${name}`;
    const error = errors[name];
    const control = {
      id,
      value: draft[name],
      disabled: submitting,
      placeholder,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describedBy(hint ? `${id}-hint` : undefined, error && `${id}-error`),
    };
    return (
      <Field id={id} label={label} hint={hint} error={error && m(FIELD_ERRORS[error])}>
        {rows ? (
          <Textarea
            {...control}
            rows={rows}
            {...(mono ? { dir: "ltr" } : {})}
            onChange={(event) => update(name, event.target.value)}
          />
        ) : (
          <Input
            {...control}
            font={mono ? "mono" : "default"}
            inputMode={inputMode}
            onChange={(event) => update(name, event.target.value)}
          />
        )}
      </Field>
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogPopup className="max-h-[calc(100dvh-3rem)] sm:max-w-2xl">
        <form className="flex min-h-0 flex-col" onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>
              <T>Revise as new experiment</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Creates a new branch with its own frozen plan and starts it at toy scale. Branch{" "}
                <Var>
                  <bdi>{branch.label}</bdi>
                </Var>
                , its plan and its evidence stay as they are.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="flex flex-col gap-6">
              <FormSection headingId={`${formId}-section-question`} title={<T>Question</T>}>
                {field("title", <T>Title</T>)}
                {field("hypothesis", <T>Hypothesis</T>, { rows: 3 })}
              </FormSection>

              <FormSection headingId={`${formId}-section-evaluation`} title={<T>Evaluation</T>}>
                <div className="grid gap-4 sm:grid-cols-2">
                  {field("metric", <T>Primary metric</T>, { mono: true })}
                  {field("baseline", <T>Planned baseline</T>, { mono: true, inputMode: "decimal" })}
                </div>
                <ToggleGroup
                  aria-label={gt`Metric direction`}
                  value={[draft.direction]}
                  disabled={submitting}
                  onValueChange={([next]) => {
                    if (next === "higher" || next === "lower") update("direction", next);
                  }}
                >
                  <Toggle value="higher">
                    <T>higher is better</T>
                  </Toggle>
                  <Toggle value="lower">
                    <T>lower is better</T>
                  </Toggle>
                </ToggleGroup>
                {field("baselineProtocol", <T>Baseline protocol</T>, { rows: 2 })}
                <div className="grid gap-4 sm:grid-cols-2">
                  {field("splitId", <T>Evaluation split</T>, { mono: true })}
                  {field("seeds", <T>Planned seeds</T>, { mono: true, placeholder: "0, 1, 2" })}
                  {field("evalPath", <T>Locked evaluation file</T>, { mono: true })}
                  {field("evalCommit", <T>Evaluation commit</T>, { mono: true })}
                </div>
              </FormSection>

              <FormSection headingId={`${formId}-section-run`} title={<T>Run</T>}>
                {field("editable", <T>Files the agent may edit</T>, {
                  rows: 2,
                  mono: true,
                  hint: <T>One path per line.</T>,
                })}
                {field("command", <T>Command</T>, { rows: 1, mono: true })}
                {field("stopRule", <T>Stop rule</T>, {
                  mono: true,
                  hint: (
                    <T>
                      Use minGain, maxGpuHours or both, such as{" "}
                      <code dir="ltr">minGain=0, maxGpuHours=4</code>.
                    </T>
                  ),
                })}
              </FormSection>

              <FormSection
                headingId={`${formId}-section-compute`}
                title={<T>Compute and budget</T>}
              >
                <div className="grid gap-4 sm:grid-cols-3">
                  {field("gpus", <T>GPUs per run</T>, { mono: true, inputMode: "numeric" })}
                  {field("hours", <T>Hours per run</T>, { mono: true, inputMode: "decimal" })}
                  {field("budgetGpuHours", <T>Branch budget (GPU-h)</T>, {
                    mono: true,
                    inputMode: "decimal",
                    placeholder: gt({ context: "branch budget chosen by the server" })`Automatic`,
                  })}
                </div>
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  {project.uncappedCompute ? (
                    <T>
                      Leave the budget empty to use the original branch’s{" "}
                      <Var>{formatGpuHours(branch.budgetGpuHours)}</Var> GPU-h. This project has no
                      compute cap.
                    </T>
                  ) : (
                    <T>
                      Leave the budget empty to use the original branch’s{" "}
                      <Var>{formatGpuHours(branch.budgetGpuHours)}</Var> GPU-h, or more if the
                      revised plan needs it, up to what the project has left.
                    </T>
                  )}
                </p>
              </FormSection>
            </div>
          </DialogPanel>

          {submitError ? (
            <div className="px-6 pt-4">
              <Alert variant="error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription>
                  <span className="wrap-anywhere">{submitError}</span>
                </AlertDescription>
              </Alert>
            </div>
          ) : null}

          <DialogFooter>
            <DialogClose render={<Button variant="ghost-muted" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <DialogAction type="submit" disabled={!canOperate || submitting || !changed}>
              {submitting ? <T>Creating experiment…</T> : <T>Create experiment</T>}
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
