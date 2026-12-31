import { msg, T, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  FileCheckIcon,
  LibraryIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  PencilLineIcon,
  SigmaIcon,
  TrendingUpIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { cn } from "~/lib/utils";

const RESEARCH_GOALS = [
  {
    workflow: "research.yaml",
    icon: MessageCircleQuestionIcon,
    title: msg("Ask a research question"),
    description: msg("Survey papers, compare hypotheses, run experiments, and review the claims."),
  },
  {
    workflow: "reproduce.yaml",
    icon: FileCheckIcon,
    title: msg("Reproduce a paper"),
    description: msg("Paste an arXiv or alphaXiv link to check a result it reports."),
  },
  {
    workflow: "hillclimb.yaml",
    icon: TrendingUpIcon,
    title: msg("Optimize a metric"),
    description: msg("Run an overnight loop against a pinned evaluation."),
  },
] as const;

const MORE_WORKFLOWS = [
  {
    workflow: "survey.yaml",
    icon: LibraryIcon,
    title: msg("Literature survey"),
    description: msg("Map prior work, published baselines, and open questions."),
  },
  {
    workflow: "prove.yaml",
    icon: SigmaIcon,
    title: msg("Formal proof"),
    description: msg("State a theorem in Lean 4 and work toward a checked proof."),
  },
  {
    workflow: "custom",
    icon: PencilLineIcon,
    title: msg("Custom workflow"),
    description: msg("Describe the steps you want, or write the YAML yourself."),
  },
] as const;

const WORKFLOWS = [...RESEARCH_GOALS, ...MORE_WORKFLOWS];
type ResearchGoalOption = (typeof WORKFLOWS)[number];
export type ResearchGoalWorkflow = ResearchGoalOption["workflow"];

function GoalCard({
  option,
  showFile,
}: {
  readonly option: ResearchGoalOption;
  readonly showFile: boolean;
}) {
  const m = useMessages();
  const id = useId();
  const Icon: LucideIcon = option.icon;
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3 transition-colors hover:bg-accent/40 has-data-checked:border-ring has-data-checked:bg-accent/40 has-data-disabled:cursor-default sm:flex-col"
    >
      <span className="flex items-center justify-between gap-2 sm:w-full">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Radio
          id={id}
          value={option.workflow}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-description`}
          className="max-sm:order-first"
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-medium text-foreground">
          {m(option.title)}
        </span>
        <span id={`${id}-description`} className="text-xs text-muted-foreground">
          {m(option.description)}
        </span>
        {showFile && option.workflow !== "custom" ? (
          <code dir="ltr" className="mt-1 text-start font-mono text-2xs text-muted-foreground">
            {option.workflow}
          </code>
        ) : null}
      </span>
    </label>
  );
}

export function ResearchGoalPicker({
  value,
  disabled,
  onChange,
}: {
  readonly value: ResearchGoalWorkflow;
  readonly disabled: boolean;
  readonly onChange: (workflow: ResearchGoalWorkflow) => void;
}) {
  const m = useMessages();
  const moreId = useId();
  const [showMore, setShowMore] = useState(false);
  const hiddenChoice = showMore
    ? undefined
    : MORE_WORKFLOWS.find((option) => option.workflow === value);
  const cards = (options: readonly ResearchGoalOption[]) => (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {options.map((option) => (
        <GoalCard key={option.workflow} option={option} showFile={showMore} />
      ))}
    </div>
  );

  return (
    <fieldset className="border-0 p-0">
      <legend className="mb-2 text-sm font-medium text-foreground">
        <T>What do you want to do?</T>
      </legend>
      <RadioGroup
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const option = WORKFLOWS.find(({ workflow }) => workflow === next);
          if (option) onChange(option.workflow);
        }}
      >
        {cards(RESEARCH_GOALS)}
        <div className="-ms-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={showMore}
            aria-controls={showMore ? moreId : undefined}
            onClick={() => setShowMore(!showMore)}
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={cn("transition-transform", showMore && "rotate-180")}
            />
            <T>More workflows</T>
            {hiddenChoice ? (
              <span className="font-normal text-foreground">{m(hiddenChoice.title)}</span>
            ) : null}
          </Button>
        </div>
        {showMore ? <div id={moreId}>{cards(MORE_WORKFLOWS)}</div> : null}
      </RadioGroup>
    </fieldset>
  );
}
