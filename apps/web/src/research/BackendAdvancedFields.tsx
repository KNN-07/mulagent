import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Separator } from "~/components/ui/separator";
import { cn } from "~/lib/utils";

import {
  describedBy,
  DraftField,
  Field,
  FormSection,
  SwitchField,
  type BackendForm,
} from "./BackendFormControls";
import {
  CONTAINER_RUNTIME_LABELS,
  parseConfiguredNetworks,
  supportsContainerRuntime,
} from "./backendSetup.logic";

function ContainerFields({ form }: { readonly form: BackendForm }) {
  const gt = useGT();
  const { draft, errors, update } = form;
  const networks = parseConfiguredNetworks(draft.networks);
  const showNetworks =
    Boolean(draft.containerRuntime) || draft.networks.trim().length > 0 || draft.network.length > 0;
  return (
    <FormSection headingId="backend-section-container" title={<T>Container</T>}>
      <Field
        id="backend-container-runtime"
        label={<T>Container runtime</T>}
        hint={<T>Required to run jobs inside a container image.</T>}
        error={errors.containerRuntime}
      >
        <Select
          value={draft.containerRuntime || "none"}
          onValueChange={(next) =>
            update("containerRuntime", next === "docker" || next === "podman" ? next : "")
          }
        >
          <SelectTrigger
            id="backend-container-runtime"
            aria-invalid={errors.containerRuntime ? true : undefined}
            aria-describedby={describedBy(
              "backend-container-runtime-hint",
              errors.containerRuntime && "backend-container-runtime-error",
            )}
          >
            <SelectValue>
              {draft.containerRuntime
                ? CONTAINER_RUNTIME_LABELS[draft.containerRuntime]
                : gt({ context: "no container runtime selected" })`None`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="none">
              <T>None</T>
            </SelectItem>
            <SelectItem value="docker">{CONTAINER_RUNTIME_LABELS.docker}</SelectItem>
            <SelectItem value="podman">{CONTAINER_RUNTIME_LABELS.podman}</SelectItem>
          </SelectPopup>
        </Select>
      </Field>

      {showNetworks ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DraftField
            form={form}
            field="networks"
            id="backend-networks"
            label={<T>Allowed container networks</T>}
            hint={<T>Comma-separated container networks jobs may attach to.</T>}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- container network driver names
            placeholder="bridge, host"
          />
          <Field
            id="backend-network"
            label={<T>Job network</T>}
            hint={
              networks.length > 0 ? (
                <T>Default network chosen from the configured networks.</T>
              ) : (
                <T>Add allowed container networks first to select a default.</T>
              )
            }
            error={errors.network}
          >
            <Select value={draft.network} onValueChange={(next) => update("network", next ?? "")}>
              <SelectTrigger
                id="backend-network"
                aria-invalid={errors.network ? true : undefined}
                aria-describedby={describedBy(
                  "backend-network-hint",
                  errors.network && "backend-network-error",
                )}
              >
                <SelectValue>{draft.network || <T>None</T>}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">
                  <T>None</T>
                </SelectItem>
                {networks.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
        </div>
      ) : null}
    </FormSection>
  );
}

function CostFields({ form }: { readonly form: BackendForm }) {
  const { draft, update } = form;
  const isCloud = draft.kind === "cloud";
  const isColab = isCloud && draft.cloudProvider === "colab";
  return (
    <FormSection headingId="backend-section-cost" title={<T>Cost &amp; preemption</T>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {isCloud ? (
          <DraftField
            form={form}
            field="accelerator"
            id="backend-accelerator"
            prose
            label={<T>Accelerator</T>}
            hint={
              isColab ? (
                <T>Supported Colab GPUs: T4, L4, G4, H100, or A100.</T>
              ) : (
                <T>Provider GPU identifier filled when picking from the list above.</T>
              )
            }
            placeholder={isColab ? "T4" : "H100"}
          />
        ) : null}
        <DraftField
          form={form}
          field="usdPerGpuHour"
          id="backend-usd-per-gpu-hour"
          label={<T>USD / GPU-hour</T>}
          hint={isColab ? <T>Estimated hourly rate used for Colab budget checks.</T> : undefined}
          number={{ min: 0, step: "any" }}
        />
        <DraftField
          form={form}
          field="baseUsdPerHour"
          id="backend-base-usd"
          label={<T>Base USD / hour</T>}
          number={{ min: 0, step: "any" }}
        />
      </div>
      <SwitchField
        id="backend-preemptible"
        label={<T>Preemptible capacity</T>}
        description={
          <T>Jobs may be interrupted or reclaimed when higher-priority demand arrives.</T>
        }
        checked={draft.preemptible}
        onCheckedChange={(checked) => update("preemptible", checked)}
      />
      {draft.preemptible || draft.preemptionRetries.trim() ? (
        <DraftField
          form={form}
          field="preemptionRetries"
          id="backend-retries"
          label={<T>Retries after preemption</T>}
          hint={<T>Automatic retries after a job is reclaimed (defaults to 1).</T>}
          placeholder="1"
          number={{ min: 0, step: 1 }}
        />
      ) : null}
    </FormSection>
  );
}

export function BackendAdvancedFields({
  form,
  suggestedId,
  open,
  onOpenChange,
}: {
  readonly form: BackendForm;
  /** The ID saved when the field is left blank. */
  readonly suggestedId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { kind, cloudProvider } = form.draft;
  const showNodeShape =
    kind !== "slurm" && kind !== "ray" && !(kind === "cloud" && cloudProvider !== "modal");

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger render={<Button type="button" variant="ghost-muted" size="xs" />}>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("transition-transform", !open && "-rotate-90")}
        />
        <T>Advanced</T>
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div className="mt-2 flex min-w-0 flex-col gap-4 rounded-xl border border-border p-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DraftField
              form={form}
              field="id"
              id="backend-id"
              label={<T>Backend ID</T>}
              placeholder={suggestedId || gt`Generated from the label`}
            />
            <DraftField
              form={form}
              field="workRoot"
              id="backend-work-root"
              label={<T>Workspace root</T>}
              hint={
                kind === "local" ? (
                  <T>Absolute path outside the project directory where jobs stage files.</T>
                ) : kind === "ssh" ? (
                  <T>Absolute path on the remote host, outside the project directory.</T>
                ) : kind === "kubernetes" ? (
                  <T>Absolute mount path outside the project directory.</T>
                ) : kind === "cloud" ? (
                  <T>Local absolute path outside the project directory for staging job files.</T>
                ) : (
                  <T>Absolute shared path outside the project directory.</T>
                )
              }
            />
          </div>

          {supportsContainerRuntime(kind) ? (
            <>
              <Separator />
              <ContainerFields form={form} />
            </>
          ) : null}

          <Separator />
          <CostFields form={form} />

          <Separator />
          <FormSection headingId="backend-section-limits" title={<T>Limits &amp; node shape</T>}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <DraftField
                form={form}
                field="maxWallHours"
                id="backend-max-wall-hours"
                label={<T>Max wall time (hours)</T>}
                number={{ min: 0, step: "any" }}
              />
              <DraftField
                form={form}
                field="queueMinutesPerJob"
                id="backend-queue-minutes"
                label={<T>Expected queue minutes / job</T>}
                number={{ min: 0, step: "any" }}
              />
              {showNodeShape ? (
                <>
                  <DraftField
                    form={form}
                    field="nodes"
                    id="backend-nodes"
                    label={<T>Nodes</T>}
                    number={{ min: 1, step: 1 }}
                  />
                  <DraftField
                    form={form}
                    field="gpusPerNode"
                    id="backend-gpus-per-node"
                    label={<T>GPUs per node</T>}
                    number={{ min: 0, step: 1 }}
                  />
                </>
              ) : null}
              <DraftField
                form={form}
                field="gpuMemGb"
                id="backend-gpu-mem-gb"
                label={<T>GPU memory (GB)</T>}
                number={{ min: 0, step: "any" }}
              />
              <DraftField
                form={form}
                field="cpusPerNode"
                id="backend-cpus-per-node"
                label={<T>CPUs per node</T>}
                number={{ min: 0, step: 1 }}
              />
              <DraftField
                form={form}
                field="memGbPerNode"
                id="backend-mem-gb-per-node"
                label={<T>Memory per node (GB)</T>}
                number={{ min: 0, step: "any" }}
              />
            </div>
          </FormSection>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
