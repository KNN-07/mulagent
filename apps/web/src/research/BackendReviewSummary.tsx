import type { BackendConfig } from "@t3tools/contracts/research";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import {
  BACKEND_CARD_LABELS,
  backendCardForKind,
  CLOUD_PROVIDER_LABELS,
  formatSshDestination,
  isQueueKind,
  QUEUE_SCHEDULER_LABELS,
} from "./backendSetup.logic";
import { BACKEND_CARD_ICONS } from "./BackendTypeStep";

function SummaryRow({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(6rem,2fr)_minmax(0,5fr)] items-baseline gap-3 py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

/** Where a backend's jobs go, including the jumps on the way there. */
export function SshDestination({ config }: { readonly config: BackendConfig }) {
  const destination = formatSshDestination(config);
  if (!destination) return null;
  return (
    <>
      <span dir="ltr" className="font-mono">
        {destination}
      </span>
      {config.sshJumpHost ? (
        <>
          {" "}
          <span className="text-muted-foreground">
            <T>
              via{" "}
              <Var>
                <bdi dir="ltr" className="font-mono">
                  {config.sshJumpHost}
                </bdi>
              </Var>
            </T>
          </span>
        </>
      ) : null}
    </>
  );
}

export function BackendReviewSummary({
  config,
  machineLabel,
}: {
  readonly config: BackendConfig;
  readonly machineLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { description } = config;
  const card = backendCardForKind(description.kind);
  const Icon = BACKEND_CARD_ICONS[card];
  const detail = config.cloudProvider
    ? CLOUD_PROVIDER_LABELS[config.cloudProvider]
    : isQueueKind(description.kind)
      ? QUEUE_SCHEDULER_LABELS[description.kind]
      : null;

  return (
    <section
      aria-labelledby="backend-review-heading"
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h3
          id="backend-review-heading"
          tabIndex={-1}
          dir="auto"
          className="min-w-0 truncate text-sm font-semibold text-foreground outline-none"
        >
          {description.label}
        </h3>
      </div>
      <dl className="m-0 divide-y divide-border/60 text-xs">
        <SummaryRow label={<T>Type</T>}>
          {m(BACKEND_CARD_LABELS[card])}
          {detail ? ` · ${detail}` : null}
        </SummaryRow>
        <SummaryRow label={card === "queue" ? <T>Submits from</T> : <T>Destination</T>}>
          {config.host ? (
            <SshDestination config={config} />
          ) : config.cloudProvider ? (
            CLOUD_PROVIDER_LABELS[config.cloudProvider]
          ) : (
            <bdi>{machineLabel}</bdi>
          )}
        </SummaryRow>
        {config.sshHostKeyAlias ? (
          <SummaryRow label={<T>Host key alias</T>}>
            <span dir="ltr" className="font-mono">
              {config.sshHostKeyAlias}
            </span>
          </SummaryRow>
        ) : null}
        <SummaryRow label={<T>GPUs</T>}>
          {description.gpusTotal === 0 ? (
            <T>CPU only</T>
          ) : (
            <span dir="ltr">
              {description.accelerator
                ? `${description.gpusTotal} × ${description.accelerator}`
                : description.gpusTotal}
            </span>
          )}
        </SummaryRow>
        <SummaryRow label={<T>Cost</T>}>
          <span className="tabular-nums">
            {gt`$${{ rate: description.usdPerGpuHour.toFixed(2) }}/GPU-h, up to $${{ cap: config.spendCapUsd }} in total`}
          </span>
        </SummaryRow>
        <SummaryRow label={<T>Concurrency</T>}>
          {gt`${plural({ count: config.maxConcurrent }, { one: part`${{ count: config.maxConcurrent }} job at a time`, other: part`${{ count: config.maxConcurrent }} jobs at a time` })}`}
        </SummaryRow>
        <SummaryRow label={<T>Job environment</T>}>
          {config.defaultImage ? (
            <span dir="ltr" className="font-mono">
              {config.defaultImage}
            </span>
          ) : config.cloudProvider ? (
            <T>Provider VM</T>
          ) : (
            <T>Directly on the host</T>
          )}
        </SummaryRow>
        <SummaryRow label={<T>Workspace root</T>}>
          <span dir="ltr" className="font-mono">
            {config.workRoot}
          </span>
        </SummaryRow>
      </dl>
    </section>
  );
}
