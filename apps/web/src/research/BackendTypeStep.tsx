import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowRightIcon,
  CloudIcon,
  LayersIcon,
  MonitorIcon,
  ServerIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { InlineButton } from "~/components/ui/button";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { cn } from "~/lib/utils";

import {
  BACKEND_CARD_LABELS,
  BACKEND_CARD_TYPES,
  type BackendCardType,
  type LocalComputeProbe,
} from "./backendSetup.logic";

export const BACKEND_CARD_ICONS: Record<BackendCardType, LucideIcon> = {
  local: MonitorIcon,
  ssh: ServerIcon,
  queue: LayersIcon,
  cloud: CloudIcon,
};

/** What the server found on its own machine, as short facts to show side by side. */
export function LocalProbeFacts({ probe }: { readonly probe: LocalComputeProbe }) {
  const gt = useGT();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge size="sm" variant="secondary">
        {probe.gpusDetected > 0
          ? gt`${plural({ count: probe.gpusDetected }, { one: part`${{ count: probe.gpusDetected }} GPU`, other: part`${{ count: probe.gpusDetected }} GPUs` })}`
          : gt`CPU only`}
      </Badge>
      {probe.dockerAvailable || probe.podmanAvailable ? (
        <Badge size="sm" variant="secondary">
          {probe.dockerAvailable ? gt`Docker installed` : gt`Podman installed`}
        </Badge>
      ) : null}
    </span>
  );
}

export function BackendTypeStep({
  value,
  machineLabel,
  localProbe,
  onChange,
}: {
  readonly value: BackendCardType;
  readonly machineLabel: string;
  readonly localProbe: LocalComputeProbe | null;
  readonly onChange: (card: BackendCardType) => void;
}) {
  const m = useMessages();
  const descriptions: Record<BackendCardType, ReactNode> = {
    local: (
      <T>
        Run jobs on <Var>{machineLabel}</Var> itself.
      </T>
    ),
    ssh: (
      <T>
        Compute only, with no install on the node. Connect over SSH, a saved alias, or a VPN
        gateway.
      </T>
    ),
    queue: (
      <T>
        Slurm, PBS, Kubernetes, or Ray. Submit from <Var>{machineLabel}</Var> directly or over SSH.
      </T>
    ),
    cloud: <T>Modal, RunPod, Colab, or Hugging Face Jobs. Rent a GPU for each job.</T>,
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <fieldset className="min-w-0 border-0 p-0">
        <legend className="mb-2.5 text-sm font-medium text-foreground">
          <T>Choose how jobs run</T>
        </legend>
        <RadioGroup
          value={value}
          onValueChange={(next) => {
            const card = BACKEND_CARD_TYPES.find((candidate) => candidate === next);
            if (card) onChange(card);
          }}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {BACKEND_CARD_TYPES.map((card) => {
              const id = `backend-card-${card}`;
              const selected = value === card;
              const Icon = BACKEND_CARD_ICONS[card];
              return (
                <label
                  key={card}
                  htmlFor={id}
                  className={cn(
                    "flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors",
                    selected
                      ? "border-info/70 bg-accent/40"
                      : "border-border bg-card hover:bg-accent/30",
                  )}
                >
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      selected ? "text-foreground" : "text-muted-foreground",
                    )}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-sm font-medium text-foreground">
                      {m(BACKEND_CARD_LABELS[card])}
                    </span>
                    <span className="text-xs leading-relaxed text-muted-foreground">
                      {descriptions[card]}
                    </span>
                    {card === "local" && localProbe ? (
                      <span className="mt-1">
                        <LocalProbeFacts probe={localProbe} />
                      </span>
                    ) : null}
                  </div>
                  <Radio id={id} value={card} className="mt-0.5" />
                </label>
              );
            })}
          </div>
        </RadioGroup>
      </fieldset>

      <p className="m-0 border-t border-border/60 pt-3.5 text-xs leading-relaxed text-muted-foreground">
        <T>Want agents and files on the GPU node itself, or is it behind a strict VPN?</T>{" "}
        <InlineButton
          className="[--inline-button-text-align:start] [--inline-button-white-space:normal]"
          render={<Link to="/settings/connections" />}
        >
          <T>Install MulAgent there and connect it as a host</T>
          <ArrowRightIcon aria-hidden="true" className="size-3 shrink-0" />
        </InlineButton>
      </p>
    </div>
  );
}
