import type {
  BackendConfig,
  BackendId,
  BackendSetup,
  BackendTestResult,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDashedIcon,
  PlugZapIcon,
  XCircleIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import {
  BACKEND_CHECK_LABELS,
  BACKEND_CHECK_NAMES,
  BACKEND_KIND_DESCRIPTIONS,
  BACKEND_KINDS,
  createDefaultBackendDraft,
  draftFromBackendConfig,
  hasAdvancedConfigValues,
  isAdvancedField,
  switchDraftKind,
  validateAndBuildBackendConfig,
  type BackendFormDraft,
  type BackendFormField,
  type CloudProviderChoice,
  type ContainerRuntimeChoice,
} from "./backendSetup.logic";
import { BACKEND_KIND_LABELS } from "./researchPresentation";
import { errorMessage, getResearchClient, reportMutationError } from "./researchStore";
import { useCanManageBackends } from "./rpcClient";

interface BackendSetupDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly initialConfig: BackendConfig | null;
  readonly existingIds: ReadonlySet<string>;
  readonly onSaved: (setup: BackendSetup, savedId: BackendId) => void;
}

function FieldError({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive-foreground">
      {message}
    </p>
  );
}

function TestConnectionSection({
  testing,
  disabled,
  testResult,
  testStale,
  onTest,
}: {
  readonly testing: boolean;
  readonly disabled: boolean;
  readonly testResult: BackendTestResult | null;
  readonly testStale: boolean;
  readonly onTest: () => void;
}) {
  const m = useMessages();
  const firstFailedIndex = testResult
    ? BACKEND_CHECK_NAMES.findIndex((name) => {
        const found = testResult.checks.find((item) => item.name === name);
        return found !== undefined && !found.ok;
      })
    : -1;

  return (
    <section className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold text-foreground">
            <T>Connection test</T>
          </h3>
          {testing ? (
            <Badge size="sm" variant="info">
              <T>Testing…</T>
            </Badge>
          ) : !testResult ? (
            <Badge size="sm" variant="outline">
              <T>Not tested</T>
            </Badge>
          ) : testStale ? (
            <Badge size="sm" variant="warning">
              <T>Outdated</T>
            </Badge>
          ) : testResult.healthy ? (
            <Badge size="sm" variant="success">
              <T>Healthy</T>
            </Badge>
          ) : (
            <Badge size="sm" variant="error">
              <T>Checks failed</T>
            </Badge>
          )}
        </div>
        <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onTest}>
          <PlugZapIcon aria-hidden="true" />
          {testing ? <T>Testing…</T> : <T>Test connection</T>}
        </Button>
      </div>

      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {BACKEND_CHECK_NAMES.map((checkName, index) => {
          const check = testResult?.checks.find((item) => item.name === checkName);
          const skippedAfterFailure =
            check !== undefined &&
            !check.ok &&
            check.detail === undefined &&
            firstFailedIndex !== -1 &&
            index > firstFailedIndex;
          const status =
            check === undefined || skippedAfterFailure ? "not-run" : check.ok ? "ok" : "failed";
          return (
            <li
              key={checkName}
              className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-xs"
            >
              <div className="flex min-w-0 items-start gap-2">
                {status === "not-run" ? (
                  <CircleDashedIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : status === "ok" ? (
                  <CheckCircle2Icon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-success"
                  />
                ) : (
                  <XCircleIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-destructive"
                  />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    {m(BACKEND_CHECK_LABELS[checkName])}
                  </div>
                  {check?.detail ? (
                    <div
                      className={cn(
                        "mt-0.5 break-words text-2xs",
                        status === "ok" ? "text-muted-foreground" : "text-destructive-foreground",
                      )}
                    >
                      {check.detail}
                    </div>
                  ) : null}
                </div>
              </div>
              <span
                className={cn(
                  "shrink-0 text-2xs font-medium",
                  status === "not-run"
                    ? "text-muted-foreground"
                    : status === "ok"
                      ? "text-success-foreground"
                      : "text-destructive-foreground",
                )}
              >
                {status === "not-run" ? (
                  <T>Not run</T>
                ) : status === "ok" ? (
                  <T>OK</T>
                ) : (
                  <T>Failed</T>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      {testResult?.description ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Detected capacity</T>
          </span>
          <span className="font-mono tabular-nums">
            {testResult.description.gpusTotal === 0 ? (
              <T>CPU only</T>
            ) : testResult.description.gpusFree !== undefined ? (
              <T>
                <Var>{testResult.description.gpusFree}</Var> /{" "}
                <Var>{testResult.description.gpusTotal}</Var> GPUs free
              </T>
            ) : (
              <T>
                <Var>{testResult.description.gpusTotal}</Var> GPUs total (free unknown)
              </T>
            )}
          </span>
          {testResult.description.queueDepth !== undefined ? (
            <span className="font-mono tabular-nums">
              <T>
                Queue depth: <Var>{testResult.description.queueDepth}</Var>
              </T>
            </span>
          ) : null}
        </div>
      ) : null}

      {testStale ? (
        <p className="text-2xs text-warning-foreground">
          <T>Configuration changed since the last test. Re-test or save directly.</T>
        </p>
      ) : null}
    </section>
  );
}

export function BackendSetupDialog(props: BackendSetupDialogProps) {
  return props.open ? <BackendSetupForm {...props} /> : null;
}

function BackendSetupForm({
  open,
  onOpenChange,
  environmentId,
  initialConfig,
  existingIds,
  onSaved,
}: BackendSetupDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const canManage = useCanManageBackends(environmentId);

  const isEditing = initialConfig !== null;
  const replaceId = initialConfig?.description.id;

  const [draft, setDraft] = useState<BackendFormDraft>(() =>
    initialConfig ? draftFromBackendConfig(initialConfig) : createDefaultBackendDraft("local"),
  );
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(() =>
    initialConfig ? hasAdvancedConfigValues(initialConfig) : false,
  );
  const [showValidation, setShowValidation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testState, setTestState] = useState<{
    readonly fingerprint: string;
    readonly result: BackendTestResult;
  } | null>(null);

  const validation = validateAndBuildBackendConfig(draft, {
    existingIds,
    replaceId,
    resolve: m,
  });
  const visibleErrors = showValidation ? validation.errors : {};
  const currentFingerprint = JSON.stringify(draft);
  const testResult = testState?.result ?? null;
  const testStale = testState !== null && testState.fingerprint !== currentFingerprint;

  const updateField = <K extends keyof BackendFormDraft>(field: K, value: BackendFormDraft[K]) => {
    setDraft((prev) => ({
      ...prev,
      [field]: value,
      ...(field === "containerRuntime" && !value ? { network: "" } : {}),
    }));
    setSubmitError(null);
  };

  const handleKindChange = (nextKind: BackendFormDraft["kind"]) => {
    setDraft((prev) => switchDraftKind(prev, nextKind));
    setSubmitError(null);
  };

  const handleCloudProviderChange = (nextProvider: CloudProviderChoice) => {
    setDraft((prev) => ({
      ...prev,
      cloudProvider: nextProvider,
      ...(nextProvider === "runpod" ? { nodes: "" } : {}),
    }));
    setSubmitError(null);
  };

  const ensureValidConfig = (): BackendConfig | null => {
    if (validation.config) return validation.config;
    setShowValidation(true);
    const errorKeys = Object.keys(validation.errors) as BackendFormField[];
    if (errorKeys.some((field) => isAdvancedField(draft.kind, field))) {
      setAdvancedOpen(true);
    }
    return null;
  };

  const handleTestConnection = () => {
    if (!canManage || testing || saving) return;
    const config = ensureValidConfig();
    if (!config) return;
    const fingerprint = currentFingerprint;
    setTesting(true);
    setSubmitError(null);
    void getResearchClient()
      .testBackend(config, environmentId)
      .then(
        (result) => {
          setTestState({ fingerprint, result });
          setTesting(false);
        },
        (error) => {
          setSubmitError(errorMessage(error));
          reportMutationError(error);
          setTesting(false);
        },
      );
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || saving || testing) return;
    const config = ensureValidConfig();
    if (!config) return;
    setSaving(true);
    setSubmitError(null);
    void getResearchClient()
      .saveBackend(config, replaceId, environmentId)
      .then(
        (setup) => {
          setSaving(false);
          onOpenChange(false);
          onSaved(setup, config.description.id);
        },
        (error) => {
          setSubmitError(errorMessage(error));
          reportMutationError(error);
          setSaving(false);
        },
      );
  };

  const containerRuntimeValue = draft.containerRuntime || "none";
  const containerRuntimeLabel =
    draft.containerRuntime === "docker"
      ? "Docker"
      : draft.containerRuntime === "podman"
        ? "Podman"
        : gt("None", { $context: "no container runtime selected" });
  const cloudProviderLabel = draft.cloudProvider === "runpod" ? "RunPod" : "Modal";

  const showHostField = draft.kind === "ssh" || draft.kind === "slurm" || draft.kind === "pbs";
  const showContainerRuntimeMain = draft.kind === "local" || draft.kind === "ssh";
  const showContainerRuntimeAdvanced = draft.kind === "slurm" || draft.kind === "pbs";
  const showNetworksAdvanced =
    draft.kind === "local" ||
    draft.kind === "ssh" ||
    draft.kind === "slurm" ||
    draft.kind === "pbs";
  const showNodesAdvanced =
    draft.kind !== "slurm" && !(draft.kind === "cloud" && draft.cloudProvider === "runpod");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving && !testing) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-h-[calc(100dvh-3rem)] overflow-hidden sm:max-w-xl">
        <form
          className="flex max-h-[calc(100dvh-3rem)] min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={handleSubmit}
          noValidate
        >
          <DialogHeader>
            <DialogTitle>
              {isEditing ? <T>Edit compute backend</T> : <T>Add compute backend</T>}
            </DialogTitle>
            <DialogDescription>
              {isEditing ? (
                <T>
                  Update the compute backend configuration and optionally verify connectivity before
                  saving.
                </T>
              ) : (
                <T>
                  Choose a backend type, set its workspace and capacity, and optionally test
                  connectivity.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            {submitError ? (
              <Alert variant="error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            ) : null}

            <fieldset className="flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 text-sm font-medium text-foreground">
                <T>Backend type</T>
              </legend>
              <RadioGroup
                value={draft.kind}
                onValueChange={(next) => {
                  if (BACKEND_KINDS.includes(next as BackendFormDraft["kind"])) {
                    handleKindChange(next as BackendFormDraft["kind"]);
                  }
                }}
              >
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {BACKEND_KINDS.map((kind) => {
                    const id = `backend-kind-${kind}`;
                    const selected = draft.kind === kind;
                    return (
                      <label
                        key={kind}
                        htmlFor={id}
                        className={cn(
                          "flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 transition-colors",
                          selected
                            ? "border-info/70 bg-accent/40"
                            : "border-border hover:bg-accent/30",
                        )}
                      >
                        <Radio id={id} value={kind} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-foreground">
                            {m(BACKEND_KIND_LABELS[kind])}
                          </div>
                          <div className="mt-0.5 text-2xs leading-snug text-muted-foreground">
                            {m(BACKEND_KIND_DESCRIPTIONS[kind])}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </RadioGroup>
            </fieldset>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-id">
                  <T>Backend ID</T>
                </Label>
                <Input
                  id="backend-id"
                  font="mono"
                  value={draft.id}
                  onChange={(event) => updateField("id", event.target.value)}
                  placeholder="local-gpu"
                  aria-invalid={visibleErrors.id ? true : undefined}
                  aria-describedby={visibleErrors.id ? "backend-id-error" : undefined}
                />
                <FieldError id="backend-id-error" message={visibleErrors.id} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-label">
                  <T>Display label</T>
                </Label>
                <Input
                  id="backend-label"
                  value={draft.label}
                  onChange={(event) => updateField("label", event.target.value)}
                  placeholder={gt("e.g. Local workstation")}
                  aria-invalid={visibleErrors.label ? true : undefined}
                  aria-describedby={visibleErrors.label ? "backend-label-error" : undefined}
                />
                <FieldError id="backend-label-error" message={visibleErrors.label} />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="backend-work-root">
                <T>Workspace root</T>
              </Label>
              <Input
                id="backend-work-root"
                font="mono"
                value={draft.workRoot}
                onChange={(event) => updateField("workRoot", event.target.value)}
                placeholder="/var/tmp/mulagent-jobs"
                aria-invalid={visibleErrors.workRoot ? true : undefined}
                aria-describedby={visibleErrors.workRoot ? "backend-work-root-error" : undefined}
              />
              <FieldError id="backend-work-root-error" message={visibleErrors.workRoot} />
            </div>

            {showHostField ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-host">
                  {draft.kind === "ssh" ? <T>SSH host</T> : <T>SSH host (optional)</T>}
                </Label>
                <Input
                  id="backend-host"
                  font="mono"
                  value={draft.host}
                  onChange={(event) => updateField("host", event.target.value)}
                  placeholder="user@gpu-box.example.com"
                  aria-invalid={visibleErrors.host ? true : undefined}
                  aria-describedby={visibleErrors.host ? "backend-host-error" : undefined}
                />
                <FieldError id="backend-host-error" message={visibleErrors.host} />
              </div>
            ) : null}

            {showContainerRuntimeMain ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-container-runtime">
                  <T>Container runtime</T>
                </Label>
                <Select
                  value={containerRuntimeValue}
                  onValueChange={(next) => {
                    const value: ContainerRuntimeChoice =
                      next === "docker" || next === "podman" ? next : "";
                    updateField("containerRuntime", value);
                  }}
                >
                  <SelectTrigger id="backend-container-runtime">
                    <SelectValue>{containerRuntimeLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="none">
                      <T>None</T>
                    </SelectItem>
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- container runtime product name */}
                    <SelectItem value="docker">Docker</SelectItem>
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- container runtime product name */}
                    <SelectItem value="podman">Podman</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            {draft.kind === "slurm" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-partition">
                      <T>Partition</T>
                    </Label>
                    <Input
                      id="backend-partition"
                      font="mono"
                      value={draft.partition}
                      onChange={(event) => updateField("partition", event.target.value)}
                      placeholder="gpu-h100"
                      aria-invalid={visibleErrors.partition ? true : undefined}
                    />
                    <FieldError id="backend-partition-error" message={visibleErrors.partition} />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-account">
                      <T>Account</T>
                    </Label>
                    <Input
                      id="backend-account"
                      font="mono"
                      value={draft.account}
                      onChange={(event) => updateField("account", event.target.value)}
                      placeholder="ml-lab"
                      aria-invalid={visibleErrors.account ? true : undefined}
                    />
                    <FieldError id="backend-account-error" message={visibleErrors.account} />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-qos">QoS</Label>
                    <Input
                      id="backend-qos"
                      font="mono"
                      value={draft.qos}
                      onChange={(event) => updateField("qos", event.target.value)}
                      placeholder="normal"
                      aria-invalid={visibleErrors.qos ? true : undefined}
                    />
                    <FieldError id="backend-qos-error" message={visibleErrors.qos} />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-nodes">
                      <T>Nodes</T>
                    </Label>
                    <Input
                      id="backend-nodes"
                      type="number"
                      min={1}
                      step={1}
                      font="mono"
                      value={draft.nodes}
                      onChange={(event) => updateField("nodes", event.target.value)}
                      aria-invalid={visibleErrors.nodes ? true : undefined}
                    />
                    <FieldError id="backend-nodes-error" message={visibleErrors.nodes} />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-gpus-per-node">
                      <T>GPUs per node</T>
                    </Label>
                    <Input
                      id="backend-gpus-per-node"
                      type="number"
                      min={0}
                      step={1}
                      font="mono"
                      value={draft.gpusPerNode}
                      onChange={(event) => updateField("gpusPerNode", event.target.value)}
                      aria-invalid={visibleErrors.gpusPerNode ? true : undefined}
                    />
                    <FieldError
                      id="backend-gpus-per-node-error"
                      message={visibleErrors.gpusPerNode}
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {draft.kind === "kubernetes" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-namespace">
                      <T>Namespace</T>
                    </Label>
                    <Input
                      id="backend-namespace"
                      font="mono"
                      value={draft.namespace}
                      onChange={(event) => updateField("namespace", event.target.value)}
                      placeholder="default"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-workspace-claim">
                      <T>Workspace PVC claim</T>
                    </Label>
                    <Input
                      id="backend-workspace-claim"
                      font="mono"
                      value={draft.workspaceClaim}
                      onChange={(event) => updateField("workspaceClaim", event.target.value)}
                      placeholder="mulagent-work-pvc"
                      aria-invalid={visibleErrors.workspaceClaim ? true : undefined}
                    />
                    <FieldError
                      id="backend-workspace-claim-error"
                      message={visibleErrors.workspaceClaim}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="backend-default-image">
                    <T>Default image</T>
                  </Label>
                  <Input
                    id="backend-default-image"
                    font="mono"
                    value={draft.defaultImage}
                    onChange={(event) => updateField("defaultImage", event.target.value)}
                    placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                  />
                </div>
              </div>
            ) : null}

            {draft.kind === "cloud" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="backend-cloud-provider">
                      <T>Cloud provider</T>
                    </Label>
                    <Select
                      value={draft.cloudProvider}
                      onValueChange={(next) => {
                        if (next === "modal" || next === "runpod") {
                          handleCloudProviderChange(next);
                        }
                      }}
                    >
                      <SelectTrigger id="backend-cloud-provider">
                        <SelectValue>{cloudProviderLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- cloud provider product name */}
                        <SelectItem value="modal">Modal</SelectItem>
                        <SelectItem value="runpod">RunPod</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>

                  {draft.cloudProvider === "runpod" ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-endpoint">
                        <T>RunPod endpoint ID</T>
                      </Label>
                      <Input
                        id="backend-endpoint"
                        font="mono"
                        value={draft.endpoint}
                        onChange={(event) => updateField("endpoint", event.target.value)}
                        placeholder="abc123xyz"
                        aria-invalid={visibleErrors.endpoint ? true : undefined}
                      />
                      <FieldError id="backend-endpoint-error" message={visibleErrors.endpoint} />
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="backend-default-image">
                    <T>Default image</T>
                  </Label>
                  <Input
                    id="backend-default-image"
                    font="mono"
                    value={draft.defaultImage}
                    onChange={(event) => updateField("defaultImage", event.target.value)}
                    placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                    aria-invalid={visibleErrors.defaultImage ? true : undefined}
                  />
                  <FieldError
                    id="backend-default-image-error"
                    message={visibleErrors.defaultImage}
                  />
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-gpus-total">
                  <T>Total GPUs</T>
                </Label>
                <Input
                  id="backend-gpus-total"
                  type="number"
                  min={0}
                  step={1}
                  font="mono"
                  value={draft.gpusTotal}
                  onChange={(event) => updateField("gpusTotal", event.target.value)}
                  aria-invalid={visibleErrors.gpusTotal ? true : undefined}
                />
                <FieldError id="backend-gpus-total-error" message={visibleErrors.gpusTotal} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-max-concurrent">
                  <T>Max concurrent</T>
                </Label>
                <Input
                  id="backend-max-concurrent"
                  type="number"
                  min={1}
                  step={1}
                  font="mono"
                  value={draft.maxConcurrent}
                  onChange={(event) => updateField("maxConcurrent", event.target.value)}
                  aria-invalid={visibleErrors.maxConcurrent ? true : undefined}
                />
                <FieldError
                  id="backend-max-concurrent-error"
                  message={visibleErrors.maxConcurrent}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-spend-cap">
                  <T>Spend cap (USD)</T>
                </Label>
                <Input
                  id="backend-spend-cap"
                  type="number"
                  min={0}
                  step="any"
                  font="mono"
                  value={draft.spendCapUsd}
                  onChange={(event) => updateField("spendCapUsd", event.target.value)}
                  aria-invalid={visibleErrors.spendCapUsd ? true : undefined}
                />
                <FieldError id="backend-spend-cap-error" message={visibleErrors.spendCapUsd} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-accelerator">
                  <T>Accelerator</T>
                </Label>
                <Input
                  id="backend-accelerator"
                  value={draft.accelerator}
                  onChange={(event) => updateField("accelerator", event.target.value)}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- GPU model example
                  placeholder="H100 80GB"
                  aria-invalid={visibleErrors.accelerator ? true : undefined}
                />
                <FieldError id="backend-accelerator-error" message={visibleErrors.accelerator} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backend-usd-per-gpu-hour">
                  <T>USD / GPU-hour</T>
                </Label>
                <Input
                  id="backend-usd-per-gpu-hour"
                  type="number"
                  min={0}
                  step="any"
                  font="mono"
                  value={draft.usdPerGpuHour}
                  onChange={(event) => updateField("usdPerGpuHour", event.target.value)}
                  aria-invalid={visibleErrors.usdPerGpuHour ? true : undefined}
                />
                <FieldError
                  id="backend-usd-per-gpu-hour-error"
                  message={visibleErrors.usdPerGpuHour}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
              <div className="min-w-0">
                <Label htmlFor="backend-preemptible">
                  <T>Preemptible capacity</T>
                </Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <T>Jobs may be interrupted or reclaimed when higher-priority demand arrives.</T>
                </p>
              </div>
              <Switch
                id="backend-preemptible"
                checked={draft.preemptible}
                onCheckedChange={(checked) => updateField("preemptible", checked)}
              />
            </div>

            {showNetworksAdvanced && (
              <div>
                <Label htmlFor="backend-image">
                  <T>Default image</T>
                </Label>
                <Input
                  id="backend-image"
                  value={draft.defaultImage}
                  onChange={(event) => updateField("defaultImage", event.target.value)}
                />
              </div>
            )}
            {showNetworksAdvanced && !draft.defaultImage.trim() && (
              <div className="flex items-center justify-between">
                <Label htmlFor="backend-allowBare">
                  <T>Allow jobs without a container</T>
                </Label>
                <Switch
                  id="backend-allowBare"
                  checked={draft.allowBare ?? false}
                  onCheckedChange={(checked) => updateField("allowBare", checked)}
                />
              </div>
            )}
            {(draft.kind === "kubernetes" ||
              (draft.kind === "cloud" && draft.cloudProvider === "runpod")) && (
              <div className="flex items-center justify-between">
                <Label htmlFor="backend-isolatedNetwork">
                  <T>Network isolation is configured</T>
                </Label>
                <Switch
                  id="backend-isolatedNetwork"
                  checked={draft.isolatedNetwork ?? false}
                  onCheckedChange={(checked) => updateField("isolatedNetwork", checked)}
                />
              </div>
            )}
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger render={<Button type="button" variant="ghost-muted" size="xs" />}>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn("transition-transform", !advancedOpen && "-rotate-90")}
                />
                <T>Advanced</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="mt-2.5 flex flex-col gap-3 rounded-xl border border-border p-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-max-wall-hours">
                        <T>Max wall time (hours)</T>
                      </Label>
                      <Input
                        id="backend-max-wall-hours"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.maxWallHours}
                        onChange={(event) => updateField("maxWallHours", event.target.value)}
                        aria-invalid={visibleErrors.maxWallHours ? true : undefined}
                      />
                      <FieldError
                        id="backend-max-wall-hours-error"
                        message={visibleErrors.maxWallHours}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-base-usd">
                        <T>Base USD / hour</T>
                      </Label>
                      <Input
                        id="backend-base-usd"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.baseUsdPerHour}
                        onChange={(event) => updateField("baseUsdPerHour", event.target.value)}
                        aria-invalid={visibleErrors.baseUsdPerHour ? true : undefined}
                      />
                      <FieldError
                        id="backend-base-usd-error"
                        message={visibleErrors.baseUsdPerHour}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-gpu-mem-gb">
                        <T>GPU memory (GB)</T>
                      </Label>
                      <Input
                        id="backend-gpu-mem-gb"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.gpuMemGb}
                        onChange={(event) => updateField("gpuMemGb", event.target.value)}
                        aria-invalid={visibleErrors.gpuMemGb ? true : undefined}
                      />
                      <FieldError id="backend-gpu-mem-gb-error" message={visibleErrors.gpuMemGb} />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-cpus-per-node">
                        <T>CPUs per node</T>
                      </Label>
                      <Input
                        id="backend-cpus-per-node"
                        type="number"
                        min={0}
                        step={1}
                        font="mono"
                        value={draft.cpusPerNode}
                        onChange={(event) => updateField("cpusPerNode", event.target.value)}
                        aria-invalid={visibleErrors.cpusPerNode ? true : undefined}
                      />
                      <FieldError
                        id="backend-cpus-per-node-error"
                        message={visibleErrors.cpusPerNode}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-mem-gb-per-node">
                        <T>Memory per node (GB)</T>
                      </Label>
                      <Input
                        id="backend-mem-gb-per-node"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.memGbPerNode}
                        onChange={(event) => updateField("memGbPerNode", event.target.value)}
                        aria-invalid={visibleErrors.memGbPerNode ? true : undefined}
                      />
                      <FieldError
                        id="backend-mem-gb-per-node-error"
                        message={visibleErrors.memGbPerNode}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-queue-minutes">
                        <T>Expected queue minutes / job</T>
                      </Label>
                      <Input
                        id="backend-queue-minutes"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.queueMinutesPerJob}
                        onChange={(event) => updateField("queueMinutesPerJob", event.target.value)}
                        aria-invalid={visibleErrors.queueMinutesPerJob ? true : undefined}
                      />
                      <FieldError
                        id="backend-queue-minutes-error"
                        message={visibleErrors.queueMinutesPerJob}
                      />
                    </div>

                    {showNodesAdvanced ? (
                      <>
                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="backend-advanced-nodes">
                            <T>Nodes</T>
                          </Label>
                          <Input
                            id="backend-advanced-nodes"
                            type="number"
                            min={1}
                            step={1}
                            font="mono"
                            value={draft.nodes}
                            onChange={(event) => updateField("nodes", event.target.value)}
                            aria-invalid={visibleErrors.nodes ? true : undefined}
                          />
                          <FieldError
                            id="backend-advanced-nodes-error"
                            message={visibleErrors.nodes}
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="backend-advanced-gpus-per-node">
                            <T>GPUs per node</T>
                          </Label>
                          <Input
                            id="backend-advanced-gpus-per-node"
                            type="number"
                            min={0}
                            step={1}
                            font="mono"
                            value={draft.gpusPerNode}
                            onChange={(event) => updateField("gpusPerNode", event.target.value)}
                            aria-invalid={visibleErrors.gpusPerNode ? true : undefined}
                          />
                          <FieldError
                            id="backend-advanced-gpus-per-node-error"
                            message={visibleErrors.gpusPerNode}
                          />
                        </div>
                      </>
                    ) : null}
                  </div>

                  {showContainerRuntimeAdvanced ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-advanced-container-runtime">
                        <T>Container runtime</T>
                      </Label>
                      <Select
                        value={containerRuntimeValue}
                        onValueChange={(next) => {
                          const value: ContainerRuntimeChoice =
                            next === "docker" || next === "podman" ? next : "";
                          updateField("containerRuntime", value);
                        }}
                      >
                        <SelectTrigger id="backend-advanced-container-runtime">
                          <SelectValue>{containerRuntimeLabel}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="none">
                            <T>None</T>
                          </SelectItem>
                          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- container runtime product name */}
                          <SelectItem value="docker">Docker</SelectItem>
                          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- container runtime product name */}
                          <SelectItem value="podman">Podman</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                  ) : null}

                  {draft.preemptible && (
                    <div>
                      <Label htmlFor="backend-retries">
                        <T>Retries after preemption</T>
                      </Label>
                      <Input
                        id="backend-retries"
                        type="number"
                        min={0}
                        step={1}
                        value={draft.preemptionRetries}
                        onChange={(event) => updateField("preemptionRetries", event.target.value)}
                      />
                      <FieldError
                        id="backend-retries-error"
                        message={visibleErrors.preemptionRetries}
                      />
                    </div>
                  )}
                  {showNetworksAdvanced && draft.containerRuntime && (
                    <div>
                      <Label htmlFor="backend-network">
                        <T>Job network</T>
                      </Label>
                      <Select
                        value={draft.network}
                        onValueChange={(next) => updateField("network", next ?? "")}
                      >
                        <SelectTrigger id="backend-network">
                          <SelectValue>{draft.network || <T>None</T>}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="">
                            <T>None</T>
                          </SelectItem>
                          {Array.from(
                            new Set(
                              draft.networks
                                .split(",")
                                .map((name) => name.trim())
                                .filter(Boolean),
                            ),
                          ).map((name) => (
                            <SelectItem key={name} value={name}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <FieldError id="backend-network-error" message={visibleErrors.network} />
                    </div>
                  )}
                  {showNetworksAdvanced ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="backend-networks">
                        <T>Allowed container networks</T>
                      </Label>
                      <Input
                        id="backend-networks"
                        font="mono"
                        value={draft.networks}
                        onChange={(event) => updateField("networks", event.target.value)}
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- container network driver names
                        placeholder="bridge, host"
                      />
                    </div>
                  ) : null}
                </div>
              </CollapsiblePanel>
            </Collapsible>

            <TestConnectionSection
              testing={testing}
              disabled={!canManage || testing || saving}
              testResult={testResult}
              testStale={testStale}
              onTest={handleTestConnection}
            />
          </DialogPanel>

          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" type="button" disabled={saving || testing} />}
            >
              <T>Cancel</T>
            </DialogClose>
            <DialogAction type="submit" disabled={!canManage || saving || testing}>
              {saving ? <T>Saving…</T> : isEditing ? <T>Save changes</T> : <T>Add backend</T>}
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
