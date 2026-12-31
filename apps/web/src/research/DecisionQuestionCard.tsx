import { researchBudgetRequest } from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Gate } from "@t3tools/contracts/research";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { textDirection } from "~/textDirection";

import { BudgetRequestSummary } from "./BudgetRequestSummary";
import type { ResearchWorkspaceSnapshot } from "./client";
import { reportMutationError } from "./researchStore";
import { useCanOperateResearch } from "./rpcClient";

interface DecisionQuestionCardProps {
  readonly gate: Gate;
  /** Names the branch and run a budget request is for. */
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly environmentId?: EnvironmentId | null;
  readonly onAnswer: (optionIds: ReadonlyArray<string>, note?: string) => Promise<void>;
  readonly onSkip: () => Promise<void>;
  readonly compact?: boolean;
  /** The caller already shows the gate's title and body around the options. */
  readonly embedded?: boolean;
}

function initialSelectedIds(gate: Gate): ReadonlyArray<string> {
  if (gate.answer && gate.answer.optionIds.length > 0) return gate.answer.optionIds;
  const recommended = gate.options.find((option) => option.recommended);
  if (recommended) return [recommended.id];
  const first = gate.options[0];
  return first ? [first.id] : [];
}

export function DecisionQuestionCard({
  gate,
  snapshot,
  environmentId,
  onAnswer,
  onSkip,
  compact = false,
  embedded = false,
}: DecisionQuestionCardProps) {
  const gt = useGT();
  const canOperate = useCanOperateResearch(environmentId);
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>(() =>
    initialSelectedIds(gate),
  );
  const [note, setNote] = useState(gate.answer?.note ?? "");
  const [submitting, setSubmitting] = useState(false);
  const canAnswer =
    canOperate &&
    !submitting &&
    (selectedIds.length > 0 ||
      (gate.options.length === 0 && gate.kind === "question" && note.trim().length > 0));
  const selectionFull =
    gate.selectionLimit !== undefined && selectedIds.length >= gate.selectionLimit;

  const budgetRequest = researchBudgetRequest(gate, snapshot);

  const headingId = `research-gate-${gate.id}`;
  const noteInputId = `research-gate-note-${gate.id}`;

  const toggleMultiOption = (optionId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        return prev.includes(optionId) ? prev : [...prev, optionId];
      }
      return prev.filter((id) => id !== optionId);
    });
  };

  const handleContinue = () => {
    if (!canAnswer) return;
    setSubmitting(true);
    void onAnswer(selectedIds, note.trim() || undefined).then(
      () => setSubmitting(false),
      (error) => {
        reportMutationError(error);
        setSubmitting(false);
      },
    );
  };

  const handleSkip = () => {
    if (!canOperate || submitting) return;
    setSubmitting(true);
    void onSkip().then(
      () => setSubmitting(false),
      (error) => {
        reportMutationError(error);
        setSubmitting(false);
      },
    );
  };

  const selectionBadge = gate.multiSelect ? (
    <Badge size="sm" variant="outline">
      {gate.selectionLimit !== undefined ? (
        <T>
          Select up to <Var>{gate.selectionLimit}</Var>
        </T>
      ) : (
        <T>Select one or more</T>
      )}
    </Badge>
  ) : null;

  if (gate.status !== "open") {
    const selectedLabels = gate.options
      .filter((option) => gate.answer?.optionIds.includes(option.id))
      .map((option) => option.label)
      .join(", ");

    return (
      <section
        aria-labelledby={headingId}
        className="rounded-xl border border-border bg-card p-3.5 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              <T>Decision recorded</T>
            </p>
            <h2 id={headingId} className="mt-0.5 font-medium text-foreground">
              {gate.title}
            </h2>
          </div>
          <Badge size="sm" variant={gate.status === "answered" ? "success" : "secondary"}>
            {gate.status === "answered" ? <T>Answered</T> : <T>Skipped</T>}
          </Badge>
        </div>
        {selectedLabels ? (
          <p className="mt-2 text-xs text-muted-foreground">
            <T>
              Selected: <Var>{selectedLabels}</Var>
            </T>
          </p>
        ) : null}
        {gate.answer?.note ? (
          <p className="mt-1 text-xs text-muted-foreground">
            <T>
              Note: <Var>{gate.answer.note}</Var>
            </T>
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section
      {...(embedded ? { "aria-label": gate.title } : { "aria-labelledby": headingId })}
      className={
        embedded
          ? "text-sm"
          : compact
            ? "rounded-xl border border-warning/30 bg-warning-surface/60 p-3.5 text-sm"
            : "rounded-xl border border-warning/30 bg-card p-4 text-sm"
      }
    >
      {embedded ? (
        selectionBadge
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
              <T>Agent asks</T>
            </span>
            {selectionBadge}
          </div>
          <h2 id={headingId} className="mt-1.5 font-medium text-foreground">
            {gate.title}
          </h2>
          {budgetRequest ? (
            <div className="mt-1.5">
              <BudgetRequestSummary request={budgetRequest} />
            </div>
          ) : gate.body ? (
            <p
              dir={textDirection(gate.body)}
              className="mt-1 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"
            >
              {gate.body}
            </p>
          ) : null}
        </>
      )}

      <fieldset className="mt-3 flex flex-col gap-1 border-0 p-0">
        <legend className="sr-only">{gate.title}</legend>
        {gate.multiSelect ? (
          gate.options.map((option) => {
            const checked = selectedIds.includes(option.id);
            const controlId = `${headingId}-${option.id}`;
            return (
              <label
                key={option.id}
                htmlFor={controlId}
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground hover:bg-accent/50"
              >
                <Checkbox
                  id={controlId}
                  checked={checked}
                  disabled={!canOperate || submitting || (!checked && selectionFull)}
                  onCheckedChange={(next) => toggleMultiOption(option.id, next === true)}
                />
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
                  <span>{option.label}</span>
                  {option.recommended ? (
                    <Badge size="sm" variant="secondary">
                      <T>recommended</T>
                    </Badge>
                  ) : null}
                </span>
              </label>
            );
          })
        ) : (
          <RadioGroup
            disabled={!canOperate || submitting}
            value={selectedIds[0] ?? ""}
            onValueChange={(value) => {
              if (typeof value === "string" && value.length > 0) {
                setSelectedIds([value]);
              }
            }}
          >
            {gate.options.map((option) => {
              const controlId = `${headingId}-${option.id}`;
              return (
                <label
                  key={option.id}
                  htmlFor={controlId}
                  className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground hover:bg-accent/50"
                >
                  <Radio id={controlId} value={option.id} />
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
                    <span>{option.label}</span>
                    {option.recommended ? (
                      <Badge size="sm" variant="secondary">
                        <T>recommended</T>
                      </Badge>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </RadioGroup>
        )}
      </fieldset>

      {!compact || gate.options.length === 0 ? (
        <div className="mt-3 flex flex-col gap-1.5">
          <Label htmlFor={noteInputId} className="sr-only">
            <T>Optional note for the agent</T>
          </Label>
          <Input
            id={noteInputId}
            size="sm"
            value={note}
            disabled={!canOperate || submitting}
            onChange={(event) => setNote(event.target.value)}
            placeholder={gt`Optional note or constraint`}
          />
        </div>
      ) : null}

      <div className="mt-3 flex items-center justify-end gap-2">
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={!canOperate || submitting}
          onClick={handleSkip}
        >
          <T>Skip</T>
        </Button>
        <Button size="sm" variant="default" disabled={!canAnswer} onClick={handleContinue}>
          <T>Continue</T>
        </Button>
      </div>
    </section>
  );
}
