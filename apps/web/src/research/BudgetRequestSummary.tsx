import { formatGpuHours, type ResearchBudgetRequest } from "@t3tools/client-runtime/state/research";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { textDirection } from "~/textDirection";

function Row({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

/** What a budget gate asks to spend, in place of the JSON the server records in its body. */
export function BudgetRequestSummary({ request }: { readonly request: ResearchBudgetRequest }) {
  const locale = useFormattingLocale();
  const { branch, change, seed, gpuHours, maximumUsd, note } = request;
  return (
    <div className="text-xs">
      {change ? (
        <p dir={textDirection(change)} className="text-sm wrap-anywhere text-foreground">
          {change}
        </p>
      ) : null}
      {note ? (
        <p
          dir={textDirection(note)}
          className="mt-1 whitespace-pre-wrap wrap-anywhere text-muted-foreground"
        >
          {note}
        </p>
      ) : null}
      <dl className="mt-1.5 divide-y divide-border/60 border-y border-border/60">
        {branch ? (
          <Row label={<T>Branch</T>}>
            <bdi>{branch.label}</bdi> · <bdi>{branch.title}</bdi>
          </Row>
        ) : null}
        {seed !== undefined ? (
          <Row label={<T>Seed</T>}>
            <span className="font-mono tabular-nums">{seed}</span>
          </Row>
        ) : null}
        {gpuHours !== undefined ? (
          <Row label={<T>GPU-hours</T>}>
            <span className="font-mono tabular-nums">{formatGpuHours(gpuHours)}</span>
          </Row>
        ) : null}
        {maximumUsd !== undefined ? (
          <Row label={<T>Maximum cost</T>}>
            <span className="font-mono font-medium tabular-nums">
              {formatUsd(maximumUsd, locale)}
            </span>
          </Row>
        ) : null}
      </dl>
    </div>
  );
}
