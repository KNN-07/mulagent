import { T, useGT } from "gt-react";
import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

import { computeWorkflowLineDiff, summarizeWorkflowYaml } from "./workflowSummary.logic";

export function WorkflowNodeSummaryStrip({
  source,
  className,
}: {
  readonly source: string;
  readonly className?: string;
}) {
  const gt = useGT();
  const summary = summarizeWorkflowYaml(source);
  if (!summary) return null;

  return (
    <div
      aria-label={gt("Workflow steps summary")}
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {summary.nodes.map((node) => (
        <span
          key={node.key}
          className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/80 bg-background/80 px-2 py-0.5 font-mono text-2xs text-foreground"
        >
          <span className="font-medium">{node.key}</span>
          {node.agent ? <span className="text-muted-foreground">· {node.agent}</span> : null}
          {node.needs.length > 0 ? (
            <span className="truncate text-muted-foreground">← {node.needs.join(", ")}</span>
          ) : null}
        </span>
      ))}
    </div>
  );
}

export function WorkflowYamlCodeEditor({
  className,
  ...props
}: ComponentProps<"textarea"> & { readonly className?: string }) {
  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-code focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/24",
        className,
      )}
    >
      <textarea
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="block w-full resize-y bg-transparent p-3 font-mono text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-64"
        {...props}
      />
    </div>
  );
}

export function WorkflowYamlDiffPreview({
  before,
  after,
}: {
  readonly before: string;
  readonly after: string;
}) {
  const diff = computeWorkflowLineDiff(before, after);

  if (diff.added === 0 && diff.removed === 0) {
    return (
      <p className="rounded-lg border border-border bg-background/60 px-3 py-2 text-xs text-muted-foreground">
        <T>Proposed YAML matches the current workflow.</T>
      </p>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-code">
      <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-card/60 px-3 py-1.5 text-2xs">
        <span className="font-medium text-muted-foreground">
          <T>Proposed diff</T>
        </span>
        <span className="font-mono tabular-nums">
          <span className="text-success-foreground">+{diff.added}</span>{" "}
          <span className="text-destructive-foreground">−{diff.removed}</span>
        </span>
      </div>
      <div className="max-h-60 overflow-auto py-1 font-mono text-xs leading-relaxed">
        {diff.lines.map((line) => (
          <div
            key={line.id}
            className={cn(
              "px-3 whitespace-pre",
              line.kind === "added" && "bg-success/10 text-success-foreground",
              line.kind === "removed" && "bg-destructive/10 text-destructive-foreground",
              line.kind === "context" && "text-muted-foreground",
            )}
          >
            <span aria-hidden="true" className="mr-2 inline-block w-3 select-none">
              {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
            </span>
            {line.text}
          </div>
        ))}
      </div>
    </div>
  );
}
