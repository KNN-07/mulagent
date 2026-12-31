import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResearchHostDiscovery } from "@t3tools/contracts/research";
import { T, useGT, Var } from "gt-react";
import { ScanSearchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Separator } from "~/components/ui/separator";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import { DraftField, FormSection, SwitchField, type BackendForm } from "./BackendFormControls";
import { BackendSshFields } from "./BackendSshFields";
import { LocalProbeFacts } from "./BackendTypeStep";
import { CloudAccountPanel } from "./CloudAccountPanel";
import {
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  CONTAINER_RUNTIME_LABELS,
  isQueueKind,
  matchesLocalProbe,
  QUEUE_SCHEDULER_LABELS,
  QUEUE_SCHEDULERS,
  supportsContainerRuntime,
  usesSshHost,
  type CloudGpuOption,
  type CloudProviderChoice,
  type QueueScheduler,
  type SavedSshHost,
} from "./backendSetup.logic";

const IMAGE_PLACEHOLDER = "pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime";

export interface HostDiscoveryState {
  readonly data: ResearchHostDiscovery | null;
  readonly error: string | null;
  readonly pending: boolean;
}

function LocalCapacityPanel({
  form,
  machineLabel,
  discovery,
  onUseDetected,
}: {
  readonly form: BackendForm;
  readonly machineLabel: string;
  readonly discovery: HostDiscoveryState;
  readonly onUseDetected: () => void;
}) {
  const probe = discovery.data?.localProbe;
  return (
    <div
      aria-busy={discovery.pending || undefined}
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-border bg-muted/30 px-3.5 py-3"
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">
          <T>
            Detected on <Var>{machineLabel}</Var>
          </T>
        </span>
        {probe ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <LocalProbeFacts probe={probe} />
            {probe.accelerator ? (
              <span dir="ltr" className="min-w-0 truncate text-xs text-muted-foreground">
                {probe.accelerator}
              </span>
            ) : null}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">
            {discovery.pending ? (
              <T>Checking hardware…</T>
            ) : (
              <T>Could not check this machine. Enter its capacity below.</T>
            )}
          </span>
        )}
      </div>
      {!probe ? null : matchesLocalProbe(form.draft, probe) ? (
        <span className="text-xs text-muted-foreground">
          <T>Filled in below</T>
        </span>
      ) : (
        <Button type="button" size="xs" variant="outline" onClick={onUseDetected}>
          <ScanSearchIcon aria-hidden="true" />
          <T>Use detected values</T>
        </Button>
      )}
    </div>
  );
}

function ChoiceRow({
  id,
  label,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="text-sm/4 font-medium">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function SelectedCloudGpu({ form }: { readonly form: BackendForm }) {
  const { draft, errors } = form;
  const accelerator = draft.accelerator.trim();
  const rate = Number(draft.usdPerGpuHour);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-muted-foreground">
            <T>Selected GPU</T>
          </span>
          {accelerator ? (
            <span className="font-mono font-medium text-foreground">{accelerator}</span>
          ) : (
            <span className="text-muted-foreground">
              <T>None selected</T>
            </span>
          )}
          {draft.gpuMemGb.trim() ? (
            <span className="font-mono text-muted-foreground tabular-nums">
              <T>
                · <Var>{draft.gpuMemGb.trim()}</Var> GB
              </T>
            </span>
          ) : null}
          {accelerator && draft.usdPerGpuHour.trim() ? (
            <span className="font-mono text-muted-foreground tabular-nums">
              <T>
                · $<Var>{Number.isFinite(rate) ? rate.toFixed(2) : draft.usdPerGpuHour}</Var>/GPU-h
              </T>
            </span>
          ) : null}
        </div>
        <span className="text-2xs text-muted-foreground">
          <T>Editable under Advanced</T>
        </span>
      </div>
      {errors.accelerator ? (
        <p className="m-0 text-xs text-destructive-foreground">{errors.accelerator}</p>
      ) : null}
    </>
  );
}

function LabelField({ form }: { readonly form: BackendForm }) {
  const gt = useGT();
  const { kind, cloudProvider } = form.draft;
  return (
    <DraftField
      form={form}
      field="label"
      id="backend-label"
      prose
      label={<T>Display label</T>}
      placeholder={
        kind === "cloud"
          ? `${CLOUD_PROVIDER_LABELS[cloudProvider]} A100`
          : kind === "ssh"
            ? gt`e.g. Lab GPU server`
            : kind === "local"
              ? gt`e.g. Local workstation`
              : gt`e.g. University cluster`
      }
    />
  );
}

function CloudEssentials({
  form,
  environmentId,
  canManage,
  onProviderChange,
  onAccountChange,
  onSelectGpu,
}: {
  readonly form: BackendForm;
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly onProviderChange: (provider: CloudProviderChoice) => void;
  readonly onAccountChange: () => void;
  readonly onSelectGpu: (gpu: CloudGpuOption) => void;
}) {
  const { draft, errors, update } = form;
  const provider = draft.cloudProvider;
  return (
    <>
      <ChoiceRow id="backend-cloud-provider-label" label={<T>Cloud provider</T>}>
        <ToggleGroup
          aria-labelledby="backend-cloud-provider-label"
          value={[provider]}
          onValueChange={(next) => {
            const chosen = CLOUD_PROVIDERS.find((value) => value === next[0]);
            if (chosen) onProviderChange(chosen);
          }}
        >
          {CLOUD_PROVIDERS.map((value) => (
            <Toggle key={value} value={value}>
              {CLOUD_PROVIDER_LABELS[value]}
            </Toggle>
          ))}
        </ToggleGroup>
      </ChoiceRow>

      {canManage ? (
        <CloudAccountPanel
          key={`${environmentId}:${provider}`}
          environmentId={environmentId}
          provider={provider}
          selectedAccelerator={draft.accelerator}
          onAccountChange={onAccountChange}
          onSelectGpu={onSelectGpu}
        />
      ) : null}
      <SelectedCloudGpu form={form} />

      <LabelField form={form} />

      {provider === "runpod" ? (
        <DraftField
          form={form}
          field="endpoint"
          id="backend-endpoint"
          label={<T>RunPod endpoint ID</T>}
          placeholder="abc123xyz"
        />
      ) : null}
      {provider !== "colab" ? (
        <DraftField
          form={form}
          field="defaultImage"
          id="backend-default-image"
          label={<T>Default image</T>}
          hint={<T>Required container image for serverless runs.</T>}
          placeholder={IMAGE_PLACEHOLDER}
        />
      ) : null}
      {provider === "runpod" ? (
        <SwitchField
          id="backend-isolatedNetwork"
          label={<T>Network isolation is configured</T>}
          description={<T>Enable only after egress isolation is configured on this endpoint.</T>}
          error={errors.isolatedNetwork}
          checked={draft.isolatedNetwork ?? false}
          onCheckedChange={(checked) => update("isolatedNetwork", checked)}
        />
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          {provider === "hf" ? (
            <T>
              Jobs have open network access. Hugging Face releases the GPU when the job ends or
              times out.
            </T>
          ) : provider === "modal" ? (
            <T>Modal runs each job in an isolated container automatically.</T>
          ) : (
            <T>Colab runs use a disposable VM with open network access, recorded in the ledger.</T>
          )}
        </p>
      )}
    </>
  );
}

function JobEnvironmentFields({ form }: { readonly form: BackendForm }) {
  const { draft, errors, update } = form;
  if (draft.kind === "ray") {
    return (
      <SwitchField
        id="backend-allowBare"
        label={<T>Allow jobs without a container</T>}
        description={<T>Ray runs the command directly in the worker’s runtime environment.</T>}
        error={errors.allowBare}
        checked={draft.allowBare ?? false}
        onCheckedChange={(checked) => update("allowBare", checked)}
      />
    );
  }
  if (draft.kind === "kubernetes") {
    return (
      <>
        <DraftField
          form={form}
          field="defaultImage"
          id="backend-default-image"
          label={<T>Default image</T>}
          hint={<T>Container image used for Kubernetes batch Jobs.</T>}
          placeholder={IMAGE_PLACEHOLDER}
        />
        <SwitchField
          id="backend-isolatedNetwork"
          label={<T>Network isolation is configured</T>}
          description={<T>Enable only after egress isolation is configured on this cluster.</T>}
          error={errors.isolatedNetwork}
          checked={draft.isolatedNetwork ?? false}
          onCheckedChange={(checked) => update("isolatedNetwork", checked)}
        />
      </>
    );
  }
  return (
    <>
      <DraftField
        form={form}
        field="defaultImage"
        id="backend-default-image"
        label={<T>Default image</T>}
        hint={
          draft.containerRuntime ? (
            <T>
              Jobs run in this image with{" "}
              <Var>{CONTAINER_RUNTIME_LABELS[draft.containerRuntime]}</Var>. Change the runtime
              under Advanced.
            </T>
          ) : (
            <T>The container image jobs run in.</T>
          )
        }
        placeholder={IMAGE_PLACEHOLDER}
      />
      {!draft.defaultImage.trim() ? (
        <SwitchField
          id="backend-allowBare"
          label={<T>Allow jobs without a container</T>}
          description={<T>Runs directly on the host without a container when no image is set.</T>}
          checked={draft.allowBare ?? false}
          onCheckedChange={(checked) => update("allowBare", checked)}
        />
      ) : null}
    </>
  );
}

export function BackendEssentialFields({
  form,
  environmentId,
  machineLabel,
  canManage,
  discovery,
  queueScheduler,
  gatewayOpen,
  onGatewayOpenChange,
  onUseDetected,
  onSelectSavedHost,
  onQueueSchedulerChange,
  onCloudProviderChange,
  onCloudAccountChange,
  onSelectCloudGpu,
}: {
  readonly form: BackendForm;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly canManage: boolean;
  readonly discovery: HostDiscoveryState;
  readonly queueScheduler: QueueScheduler;
  readonly gatewayOpen: boolean;
  readonly onGatewayOpenChange: (open: boolean) => void;
  readonly onUseDetected: () => void;
  readonly onSelectSavedHost: (host: SavedSshHost | null) => void;
  readonly onQueueSchedulerChange: (scheduler: QueueScheduler) => void;
  readonly onCloudProviderChange: (provider: CloudProviderChoice) => void;
  readonly onCloudAccountChange: () => void;
  readonly onSelectCloudGpu: (gpu: CloudGpuOption) => void;
}) {
  const { kind, cloudProvider } = form.draft;
  const isCloud = kind === "cloud";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {isCloud ? (
        <CloudEssentials
          form={form}
          environmentId={environmentId}
          canManage={canManage}
          onProviderChange={onCloudProviderChange}
          onAccountChange={onCloudAccountChange}
          onSelectGpu={onSelectCloudGpu}
        />
      ) : (
        <>
          {isQueueKind(kind) ? (
            <ChoiceRow id="backend-queue-scheduler-label" label={<T>Scheduler</T>}>
              <ToggleGroup
                aria-labelledby="backend-queue-scheduler-label"
                value={[queueScheduler]}
                onValueChange={(next) => {
                  const chosen = QUEUE_SCHEDULERS.find((value) => value === next[0]);
                  if (chosen) onQueueSchedulerChange(chosen);
                }}
              >
                {QUEUE_SCHEDULERS.map((value) => (
                  <Toggle key={value} value={value}>
                    {QUEUE_SCHEDULER_LABELS[value]}
                  </Toggle>
                ))}
              </ToggleGroup>
            </ChoiceRow>
          ) : null}

          <LabelField form={form} />

          {kind === "local" ? (
            <LocalCapacityPanel
              form={form}
              machineLabel={machineLabel}
              discovery={discovery}
              onUseDetected={onUseDetected}
            />
          ) : null}

          {kind === "ray" ? (
            <DraftField
              form={form}
              field="endpoint"
              id="backend-ray-endpoint"
              label={<T>Ray dashboard URL</T>}
              hint={
                <T>
                  Use the address reachable from the submission host. All workers must share the
                  workspace path.
                </T>
              }
              placeholder="http://127.0.0.1:8265"
            />
          ) : null}

          {usesSshHost(kind) ? (
            <BackendSshFields
              form={form}
              savedHosts={discovery.data?.sshHosts ?? []}
              machineLabel={machineLabel}
              gatewayOpen={gatewayOpen}
              onGatewayOpenChange={onGatewayOpenChange}
              onSelectSavedHost={onSelectSavedHost}
            />
          ) : null}

          {kind === "kubernetes" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <DraftField
                form={form}
                field="namespace"
                id="backend-namespace"
                label={<T>Namespace</T>}
                placeholder="default"
              />
              <DraftField
                form={form}
                field="workspaceClaim"
                id="backend-workspace-claim"
                label={<T>Workspace PVC claim</T>}
                hint={<T>Shared PersistentVolumeClaim mounted at the workspace root.</T>}
                placeholder="mulagent-work-pvc"
              />
            </div>
          ) : null}

          {kind === "slurm" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <DraftField
                form={form}
                field="partition"
                id="backend-partition"
                label={<T>Partition</T>}
                placeholder="gpu-h100"
              />
              <DraftField
                form={form}
                field="account"
                id="backend-account"
                label={<T>Account</T>}
                placeholder="ml-lab"
              />
              <DraftField
                form={form}
                field="qos"
                id="backend-qos"
                label="QoS"
                placeholder="normal"
              />
            </div>
          ) : null}

          <Separator />
          <FormSection
            headingId="backend-section-environment"
            title={
              supportsContainerRuntime(kind) ? <T>Job environment</T> : <T>Sandbox &amp; network</T>
            }
          >
            <JobEnvironmentFields form={form} />
          </FormSection>
        </>
      )}

      <Separator />
      <FormSection headingId="backend-section-capacity" title={<T>Capacity &amp; cost</T>}>
        {kind === "slurm" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
          </div>
        ) : null}
        {!isCloud ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DraftField
              form={form}
              field="gpusTotal"
              id="backend-gpus-total"
              label={<T>Total GPUs</T>}
              number={{ min: 0, step: 1 }}
            />
            <DraftField
              form={form}
              field="accelerator"
              id="backend-accelerator"
              prose
              label={<T>Accelerator</T>}
              // oxlint-disable-next-line t3code/no-untranslated-copy -- GPU model example
              placeholder="H100 80GB"
            />
          </div>
        ) : null}
        <div
          className={cn(
            "grid grid-cols-1 gap-3",
            isCloud && cloudProvider !== "colab" ? "sm:grid-cols-3" : "sm:grid-cols-2",
          )}
        >
          {isCloud && cloudProvider !== "colab" ? (
            <DraftField
              form={form}
              field="gpusTotal"
              id="backend-gpus-total"
              label={<T>Total GPUs</T>}
              number={{ min: 0, step: 1 }}
            />
          ) : null}
          <DraftField
            form={form}
            field="maxConcurrent"
            id="backend-max-concurrent"
            label={<T>Max concurrent</T>}
            number={{ min: 1, step: 1 }}
          />
          <DraftField
            form={form}
            field="spendCapUsd"
            id="backend-spend-cap"
            label={<T>Spend cap (USD)</T>}
            number={{ min: 0, step: "any" }}
          />
        </div>
      </FormSection>
    </div>
  );
}
