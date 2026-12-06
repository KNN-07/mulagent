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
import { useRef, useState, type FormEvent, type ReactNode } from "react";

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
import { Separator } from "~/components/ui/separator";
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
  parseConfiguredNetworks,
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

function describedBy(...ids: ReadonlyArray<string | false | undefined>): string | undefined {
  const joined = ids.filter(Boolean).join(" ");
  return joined || undefined;
}

function FormSection({
  headingId,
  title,
  children,
}: {
  readonly headingId: string;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <h3
        id={headingId}
        className="text-xs font-semibold tracking-wide uppercase text-muted-foreground"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="m-0 text-2xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="m-0 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function SwitchField({
  id,
  label,
  description,
  checked,
  onCheckedChange,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly description: ReactNode;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const descriptionId = `${id}-description`;
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id}>{label}</Label>
        <p id={descriptionId} className="m-0 mt-0.5 text-xs leading-snug text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="shrink-0 pt-0.5">
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-describedby={descriptionId}
        />
      </div>
    </div>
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
    <section
      aria-labelledby="backend-connection-test-heading"
      aria-busy={testing || undefined}
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            id="backend-connection-test-heading"
            className="text-xs font-semibold text-foreground"
          >
            <T>Connection test</T>
          </h3>
          <span aria-live="polite">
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
          </span>
        </div>
        <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onTest}>
          <PlugZapIcon aria-hidden="true" />
          {testing ? <T>Testing…</T> : <T>Test connection</T>}
        </Button>
      </div>

      {!testResult ? (
        <p className="m-0 text-2xs text-muted-foreground">
          <T>Verifies configuration, connectivity, workspace access, and capacity before saving.</T>
        </p>
      ) : null}

      <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-live="polite">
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
              className={cn(
                "flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs",
                status === "failed"
                  ? "border-error/32 bg-error-surface"
                  : "border-border/70 bg-background/60",
              )}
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
                        "mt-0.5 wrap-anywhere text-2xs",
                        status === "ok"
                          ? "font-mono text-muted-foreground"
                          : "text-destructive-foreground",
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
        <p className="m-0 text-2xs text-warning-foreground">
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
  const formRef = useRef<HTMLFormElement | null>(null);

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
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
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
  const supportsContainerRuntime =
    draft.kind === "local" ||
    draft.kind === "ssh" ||
    draft.kind === "slurm" ||
    draft.kind === "pbs";
  const configuredNetworks = supportsContainerRuntime
    ? parseConfiguredNetworks(draft.networks)
    : [];
  const showContainerNetworks =
    supportsContainerRuntime &&
    (Boolean(draft.containerRuntime) ||
      draft.networks.trim().length > 0 ||
      draft.network.length > 0);
  const showNodesAdvanced =
    draft.kind !== "slurm" && !(draft.kind === "cloud" && draft.cloudProvider === "runpod");
  const showPreemptionRetries = draft.preemptible || draft.preemptionRetries.trim().length > 0;

  const workRootHint =
    draft.kind === "local" ? (
      <T>Absolute path outside the project directory where jobs stage files.</T>
    ) : draft.kind === "ssh" ? (
      <T>Absolute path on the remote host, outside the project directory.</T>
    ) : draft.kind === "kubernetes" ? (
      <T>Absolute mount path outside the project directory.</T>
    ) : draft.kind === "cloud" ? (
      <T>Local absolute path outside the project directory for staging job files.</T>
    ) : (
      <T>Absolute shared path outside the project directory.</T>
    );

  const workRootPlaceholder =
    draft.kind === "slurm" || draft.kind === "pbs"
      ? "/scratch/mulagent-jobs"
      : draft.kind === "kubernetes"
        ? "/workspace/mulagent-jobs"
        : "/var/tmp/mulagent-jobs";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving && !testing) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-h-[calc(100dvh-3rem)] overflow-hidden sm:max-w-2xl">
        <form
          ref={formRef}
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

            <FormSection headingId="backend-section-basics" title={<T>Basics</T>}>
              <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0">
                <legend className="mb-1 text-xs font-medium text-foreground">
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
                  <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:grid-cols-3">
                    {BACKEND_KINDS.map((kind) => {
                      const id = `backend-kind-${kind}`;
                      const selected = draft.kind === kind;
                      return (
                        <label
                          key={kind}
                          htmlFor={id}
                          className={cn(
                            "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border p-2.5 transition-colors",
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
                <Field id="backend-id" label={<T>Backend ID</T>} error={visibleErrors.id}>
                  <Input
                    id="backend-id"
                    font="mono"
                    value={draft.id}
                    onChange={(event) => updateField("id", event.target.value)}
                    placeholder="local-gpu"
                    aria-invalid={visibleErrors.id ? true : undefined}
                    aria-describedby={describedBy(visibleErrors.id && "backend-id-error")}
                  />
                </Field>

                <Field id="backend-label" label={<T>Display label</T>} error={visibleErrors.label}>
                  <Input
                    id="backend-label"
                    value={draft.label}
                    onChange={(event) => updateField("label", event.target.value)}
                    placeholder={gt("e.g. Local workstation")}
                    aria-invalid={visibleErrors.label ? true : undefined}
                    aria-describedby={describedBy(visibleErrors.label && "backend-label-error")}
                  />
                </Field>
              </div>
            </FormSection>

            <Separator />

            <FormSection
              headingId="backend-section-connection"
              title={draft.kind === "local" ? <T>Workspace</T> : <T>Connection</T>}
            >
              {showHostField ? (
                <Field
                  id="backend-host"
                  label={draft.kind === "ssh" ? <T>SSH host</T> : <T>SSH host (optional)</T>}
                  hint={
                    draft.kind === "slurm" ? (
                      <T>Leave blank when running directly on a Slurm login node.</T>
                    ) : draft.kind === "pbs" ? (
                      <T>Leave blank when running directly on a PBS submission host.</T>
                    ) : undefined
                  }
                  error={visibleErrors.host}
                >
                  <Input
                    id="backend-host"
                    font="mono"
                    value={draft.host}
                    onChange={(event) => updateField("host", event.target.value)}
                    placeholder={
                      draft.kind === "ssh" ? "user@gpu-box.example.com" : "user@login.cluster.edu"
                    }
                    aria-invalid={visibleErrors.host ? true : undefined}
                    aria-describedby={describedBy(
                      draft.kind !== "ssh" && "backend-host-hint",
                      visibleErrors.host && "backend-host-error",
                    )}
                  />
                </Field>
              ) : null}

              {draft.kind === "kubernetes" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field id="backend-namespace" label={<T>Namespace</T>}>
                    <Input
                      id="backend-namespace"
                      font="mono"
                      value={draft.namespace}
                      onChange={(event) => updateField("namespace", event.target.value)}
                      placeholder="default"
                    />
                  </Field>

                  <Field
                    id="backend-workspace-claim"
                    label={<T>Workspace PVC claim</T>}
                    hint={<T>Shared PersistentVolumeClaim mounted at the workspace root.</T>}
                    error={visibleErrors.workspaceClaim}
                  >
                    <Input
                      id="backend-workspace-claim"
                      font="mono"
                      value={draft.workspaceClaim}
                      onChange={(event) => updateField("workspaceClaim", event.target.value)}
                      placeholder="mulagent-work-pvc"
                      aria-invalid={visibleErrors.workspaceClaim ? true : undefined}
                      aria-describedby={describedBy(
                        "backend-workspace-claim-hint",
                        visibleErrors.workspaceClaim && "backend-workspace-claim-error",
                      )}
                    />
                  </Field>
                </div>
              ) : null}

              {draft.kind === "cloud" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field id="backend-cloud-provider" label={<T>Cloud provider</T>}>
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
                  </Field>

                  {draft.cloudProvider === "runpod" ? (
                    <Field
                      id="backend-endpoint"
                      label={<T>RunPod endpoint ID</T>}
                      error={visibleErrors.endpoint}
                    >
                      <Input
                        id="backend-endpoint"
                        font="mono"
                        value={draft.endpoint}
                        onChange={(event) => updateField("endpoint", event.target.value)}
                        placeholder="abc123xyz"
                        aria-invalid={visibleErrors.endpoint ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.endpoint && "backend-endpoint-error",
                        )}
                      />
                    </Field>
                  ) : null}
                </div>
              ) : null}

              <Field
                id="backend-work-root"
                label={<T>Workspace root</T>}
                hint={workRootHint}
                error={visibleErrors.workRoot}
              >
                <Input
                  id="backend-work-root"
                  font="mono"
                  value={draft.workRoot}
                  onChange={(event) => updateField("workRoot", event.target.value)}
                  placeholder={workRootPlaceholder}
                  aria-invalid={visibleErrors.workRoot ? true : undefined}
                  aria-describedby={describedBy(
                    "backend-work-root-hint",
                    visibleErrors.workRoot && "backend-work-root-error",
                  )}
                />
              </Field>

              {draft.kind === "slurm" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field
                    id="backend-partition"
                    label={<T>Partition</T>}
                    error={visibleErrors.partition}
                  >
                    <Input
                      id="backend-partition"
                      font="mono"
                      value={draft.partition}
                      onChange={(event) => updateField("partition", event.target.value)}
                      placeholder="gpu-h100"
                      aria-invalid={visibleErrors.partition ? true : undefined}
                      aria-describedby={describedBy(
                        visibleErrors.partition && "backend-partition-error",
                      )}
                    />
                  </Field>

                  <Field id="backend-account" label={<T>Account</T>} error={visibleErrors.account}>
                    <Input
                      id="backend-account"
                      font="mono"
                      value={draft.account}
                      onChange={(event) => updateField("account", event.target.value)}
                      placeholder="ml-lab"
                      aria-invalid={visibleErrors.account ? true : undefined}
                      aria-describedby={describedBy(
                        visibleErrors.account && "backend-account-error",
                      )}
                    />
                  </Field>

                  <Field id="backend-qos" label="QoS" error={visibleErrors.qos}>
                    <Input
                      id="backend-qos"
                      font="mono"
                      value={draft.qos}
                      onChange={(event) => updateField("qos", event.target.value)}
                      placeholder="normal"
                      aria-invalid={visibleErrors.qos ? true : undefined}
                      aria-describedby={describedBy(visibleErrors.qos && "backend-qos-error")}
                    />
                  </Field>
                </div>
              ) : null}
            </FormSection>

            <Separator />

            <FormSection headingId="backend-section-capacity" title={<T>Capacity &amp; cost</T>}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field
                  id="backend-gpus-total"
                  label={<T>Total GPUs</T>}
                  error={visibleErrors.gpusTotal}
                >
                  <Input
                    id="backend-gpus-total"
                    type="number"
                    min={0}
                    step={1}
                    font="mono"
                    value={draft.gpusTotal}
                    onChange={(event) => updateField("gpusTotal", event.target.value)}
                    aria-invalid={visibleErrors.gpusTotal ? true : undefined}
                    aria-describedby={describedBy(
                      visibleErrors.gpusTotal && "backend-gpus-total-error",
                    )}
                  />
                </Field>

                <Field
                  id="backend-max-concurrent"
                  label={<T>Max concurrent</T>}
                  error={visibleErrors.maxConcurrent}
                >
                  <Input
                    id="backend-max-concurrent"
                    type="number"
                    min={1}
                    step={1}
                    font="mono"
                    value={draft.maxConcurrent}
                    onChange={(event) => updateField("maxConcurrent", event.target.value)}
                    aria-invalid={visibleErrors.maxConcurrent ? true : undefined}
                    aria-describedby={describedBy(
                      visibleErrors.maxConcurrent && "backend-max-concurrent-error",
                    )}
                  />
                </Field>

                <Field
                  id="backend-spend-cap"
                  label={<T>Spend cap (USD)</T>}
                  error={visibleErrors.spendCapUsd}
                >
                  <Input
                    id="backend-spend-cap"
                    type="number"
                    min={0}
                    step="any"
                    font="mono"
                    value={draft.spendCapUsd}
                    onChange={(event) => updateField("spendCapUsd", event.target.value)}
                    aria-invalid={visibleErrors.spendCapUsd ? true : undefined}
                    aria-describedby={describedBy(
                      visibleErrors.spendCapUsd && "backend-spend-cap-error",
                    )}
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  id="backend-accelerator"
                  label={<T>Accelerator</T>}
                  hint={
                    draft.kind === "cloud" ? (
                      <T>Required when total GPUs is greater than 0.</T>
                    ) : undefined
                  }
                  error={visibleErrors.accelerator}
                >
                  <Input
                    id="backend-accelerator"
                    value={draft.accelerator}
                    onChange={(event) => updateField("accelerator", event.target.value)}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- GPU model example
                    placeholder="H100 80GB"
                    aria-invalid={visibleErrors.accelerator ? true : undefined}
                    aria-describedby={describedBy(
                      draft.kind === "cloud" && "backend-accelerator-hint",
                      visibleErrors.accelerator && "backend-accelerator-error",
                    )}
                  />
                </Field>

                <Field
                  id="backend-usd-per-gpu-hour"
                  label={<T>USD / GPU-hour</T>}
                  error={visibleErrors.usdPerGpuHour}
                >
                  <Input
                    id="backend-usd-per-gpu-hour"
                    type="number"
                    min={0}
                    step="any"
                    font="mono"
                    value={draft.usdPerGpuHour}
                    onChange={(event) => updateField("usdPerGpuHour", event.target.value)}
                    aria-invalid={visibleErrors.usdPerGpuHour ? true : undefined}
                    aria-describedby={describedBy(
                      visibleErrors.usdPerGpuHour && "backend-usd-per-gpu-hour-error",
                    )}
                  />
                </Field>
              </div>

              {draft.kind === "slurm" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field id="backend-nodes" label={<T>Nodes</T>} error={visibleErrors.nodes}>
                    <Input
                      id="backend-nodes"
                      type="number"
                      min={1}
                      step={1}
                      font="mono"
                      value={draft.nodes}
                      onChange={(event) => updateField("nodes", event.target.value)}
                      aria-invalid={visibleErrors.nodes ? true : undefined}
                      aria-describedby={describedBy(visibleErrors.nodes && "backend-nodes-error")}
                    />
                  </Field>

                  <Field
                    id="backend-gpus-per-node"
                    label={<T>GPUs per node</T>}
                    error={visibleErrors.gpusPerNode}
                  >
                    <Input
                      id="backend-gpus-per-node"
                      type="number"
                      min={0}
                      step={1}
                      font="mono"
                      value={draft.gpusPerNode}
                      onChange={(event) => updateField("gpusPerNode", event.target.value)}
                      aria-invalid={visibleErrors.gpusPerNode ? true : undefined}
                      aria-describedby={describedBy(
                        visibleErrors.gpusPerNode && "backend-gpus-per-node-error",
                      )}
                    />
                  </Field>
                </div>
              ) : null}

              <SwitchField
                id="backend-preemptible"
                label={<T>Preemptible capacity</T>}
                description={
                  <T>Jobs may be interrupted or reclaimed when higher-priority demand arrives.</T>
                }
                checked={draft.preemptible}
                onCheckedChange={(checked) => updateField("preemptible", checked)}
              />
            </FormSection>

            <Separator />

            <FormSection headingId="backend-section-sandbox" title={<T>Sandbox &amp; network</T>}>
              {supportsContainerRuntime ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field
                      id="backend-container-runtime"
                      label={<T>Container runtime</T>}
                      hint={<T>Required to run jobs inside a container image.</T>}
                    >
                      <Select
                        value={containerRuntimeValue}
                        onValueChange={(next) => {
                          const value: ContainerRuntimeChoice =
                            next === "docker" || next === "podman" ? next : "";
                          updateField("containerRuntime", value);
                        }}
                      >
                        <SelectTrigger
                          id="backend-container-runtime"
                          aria-describedby="backend-container-runtime-hint"
                        >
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
                    </Field>

                    <Field
                      id="backend-image"
                      label={<T>Default image</T>}
                      hint={<T>Optional container image for sandboxed runs.</T>}
                    >
                      <Input
                        id="backend-image"
                        font="mono"
                        value={draft.defaultImage}
                        onChange={(event) => updateField("defaultImage", event.target.value)}
                        placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                        aria-describedby="backend-image-hint"
                      />
                    </Field>
                  </div>

                  {!draft.defaultImage.trim() ? (
                    <SwitchField
                      id="backend-allowBare"
                      label={<T>Allow jobs without a container</T>}
                      description={
                        <T>Runs directly on the host without a container when no image is set.</T>
                      }
                      checked={draft.allowBare ?? false}
                      onCheckedChange={(checked) => updateField("allowBare", checked)}
                    />
                  ) : null}

                  {showContainerNetworks ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field
                        id="backend-networks"
                        label={<T>Allowed container networks</T>}
                        hint={<T>Comma-separated container networks jobs may attach to.</T>}
                      >
                        <Input
                          id="backend-networks"
                          font="mono"
                          value={draft.networks}
                          onChange={(event) => updateField("networks", event.target.value)}
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- container network driver names
                          placeholder="bridge, host"
                          aria-describedby="backend-networks-hint"
                        />
                      </Field>

                      <Field
                        id="backend-network"
                        label={<T>Job network</T>}
                        hint={
                          configuredNetworks.length > 0 ? (
                            <T>Default network chosen from the configured networks.</T>
                          ) : (
                            <T>Add allowed container networks first to select a default.</T>
                          )
                        }
                        error={visibleErrors.network}
                      >
                        <Select
                          value={draft.network}
                          onValueChange={(next) => updateField("network", next ?? "")}
                        >
                          <SelectTrigger
                            id="backend-network"
                            aria-invalid={visibleErrors.network ? true : undefined}
                            aria-describedby={describedBy(
                              "backend-network-hint",
                              visibleErrors.network && "backend-network-error",
                            )}
                          >
                            <SelectValue>{draft.network || <T>None</T>}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="">
                              <T>None</T>
                            </SelectItem>
                            {configuredNetworks.map((name) => (
                              <SelectItem key={name} value={name}>
                                {name}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </Field>
                    </div>
                  ) : null}
                </>
              ) : null}

              {draft.kind === "kubernetes" ? (
                <>
                  <Field
                    id="backend-default-image"
                    label={<T>Default image</T>}
                    hint={<T>Container image used for Kubernetes batch Jobs.</T>}
                  >
                    <Input
                      id="backend-default-image"
                      font="mono"
                      value={draft.defaultImage}
                      onChange={(event) => updateField("defaultImage", event.target.value)}
                      placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                      aria-describedby="backend-default-image-hint"
                    />
                  </Field>

                  <SwitchField
                    id="backend-isolatedNetwork"
                    label={<T>Network isolation is configured</T>}
                    description={
                      <T>Enable only after egress isolation is configured on this cluster.</T>
                    }
                    checked={draft.isolatedNetwork ?? false}
                    onCheckedChange={(checked) => updateField("isolatedNetwork", checked)}
                  />
                </>
              ) : null}

              {draft.kind === "cloud" ? (
                <>
                  <Field
                    id="backend-default-image"
                    label={<T>Default image</T>}
                    hint={<T>Required container image for serverless runs.</T>}
                    error={visibleErrors.defaultImage}
                  >
                    <Input
                      id="backend-default-image"
                      font="mono"
                      value={draft.defaultImage}
                      onChange={(event) => updateField("defaultImage", event.target.value)}
                      placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                      aria-invalid={visibleErrors.defaultImage ? true : undefined}
                      aria-describedby={describedBy(
                        "backend-default-image-hint",
                        visibleErrors.defaultImage && "backend-default-image-error",
                      )}
                    />
                  </Field>

                  {draft.cloudProvider === "runpod" ? (
                    <SwitchField
                      id="backend-isolatedNetwork"
                      label={<T>Network isolation is configured</T>}
                      description={
                        <T>Enable only after egress isolation is configured on this endpoint.</T>
                      }
                      checked={draft.isolatedNetwork ?? false}
                      onCheckedChange={(checked) => updateField("isolatedNetwork", checked)}
                    />
                  ) : (
                    <p className="m-0 text-xs text-muted-foreground">
                      <T>Modal runs each job in an isolated container automatically.</T>
                    </p>
                  )}
                </>
              ) : null}
            </FormSection>

            <Separator />

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger render={<Button type="button" variant="ghost-muted" size="xs" />}>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn("transition-transform", !advancedOpen && "-rotate-90")}
                />
                <T>Advanced</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="mt-2.5 flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field
                      id="backend-max-wall-hours"
                      label={<T>Max wall time (hours)</T>}
                      error={visibleErrors.maxWallHours}
                    >
                      <Input
                        id="backend-max-wall-hours"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.maxWallHours}
                        onChange={(event) => updateField("maxWallHours", event.target.value)}
                        aria-invalid={visibleErrors.maxWallHours ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.maxWallHours && "backend-max-wall-hours-error",
                        )}
                      />
                    </Field>

                    <Field
                      id="backend-base-usd"
                      label={<T>Base USD / hour</T>}
                      error={visibleErrors.baseUsdPerHour}
                    >
                      <Input
                        id="backend-base-usd"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.baseUsdPerHour}
                        onChange={(event) => updateField("baseUsdPerHour", event.target.value)}
                        aria-invalid={visibleErrors.baseUsdPerHour ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.baseUsdPerHour && "backend-base-usd-error",
                        )}
                      />
                    </Field>

                    <Field
                      id="backend-gpu-mem-gb"
                      label={<T>GPU memory (GB)</T>}
                      error={visibleErrors.gpuMemGb}
                    >
                      <Input
                        id="backend-gpu-mem-gb"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.gpuMemGb}
                        onChange={(event) => updateField("gpuMemGb", event.target.value)}
                        aria-invalid={visibleErrors.gpuMemGb ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.gpuMemGb && "backend-gpu-mem-gb-error",
                        )}
                      />
                    </Field>

                    <Field
                      id="backend-cpus-per-node"
                      label={<T>CPUs per node</T>}
                      error={visibleErrors.cpusPerNode}
                    >
                      <Input
                        id="backend-cpus-per-node"
                        type="number"
                        min={0}
                        step={1}
                        font="mono"
                        value={draft.cpusPerNode}
                        onChange={(event) => updateField("cpusPerNode", event.target.value)}
                        aria-invalid={visibleErrors.cpusPerNode ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.cpusPerNode && "backend-cpus-per-node-error",
                        )}
                      />
                    </Field>

                    <Field
                      id="backend-mem-gb-per-node"
                      label={<T>Memory per node (GB)</T>}
                      error={visibleErrors.memGbPerNode}
                    >
                      <Input
                        id="backend-mem-gb-per-node"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.memGbPerNode}
                        onChange={(event) => updateField("memGbPerNode", event.target.value)}
                        aria-invalid={visibleErrors.memGbPerNode ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.memGbPerNode && "backend-mem-gb-per-node-error",
                        )}
                      />
                    </Field>

                    <Field
                      id="backend-queue-minutes"
                      label={<T>Expected queue minutes / job</T>}
                      error={visibleErrors.queueMinutesPerJob}
                    >
                      <Input
                        id="backend-queue-minutes"
                        type="number"
                        min={0}
                        step="any"
                        font="mono"
                        value={draft.queueMinutesPerJob}
                        onChange={(event) => updateField("queueMinutesPerJob", event.target.value)}
                        aria-invalid={visibleErrors.queueMinutesPerJob ? true : undefined}
                        aria-describedby={describedBy(
                          visibleErrors.queueMinutesPerJob && "backend-queue-minutes-error",
                        )}
                      />
                    </Field>

                    {showNodesAdvanced ? (
                      <>
                        <Field
                          id="backend-advanced-nodes"
                          label={<T>Nodes</T>}
                          error={visibleErrors.nodes}
                        >
                          <Input
                            id="backend-advanced-nodes"
                            type="number"
                            min={1}
                            step={1}
                            font="mono"
                            value={draft.nodes}
                            onChange={(event) => updateField("nodes", event.target.value)}
                            aria-invalid={visibleErrors.nodes ? true : undefined}
                            aria-describedby={describedBy(
                              visibleErrors.nodes && "backend-advanced-nodes-error",
                            )}
                          />
                        </Field>

                        <Field
                          id="backend-advanced-gpus-per-node"
                          label={<T>GPUs per node</T>}
                          error={visibleErrors.gpusPerNode}
                        >
                          <Input
                            id="backend-advanced-gpus-per-node"
                            type="number"
                            min={0}
                            step={1}
                            font="mono"
                            value={draft.gpusPerNode}
                            onChange={(event) => updateField("gpusPerNode", event.target.value)}
                            aria-invalid={visibleErrors.gpusPerNode ? true : undefined}
                            aria-describedby={describedBy(
                              visibleErrors.gpusPerNode && "backend-advanced-gpus-per-node-error",
                            )}
                          />
                        </Field>
                      </>
                    ) : null}

                    {showPreemptionRetries ? (
                      <Field
                        id="backend-retries"
                        label={<T>Retries after preemption</T>}
                        hint={<T>Automatic retries after a job is reclaimed (defaults to 1).</T>}
                        error={visibleErrors.preemptionRetries}
                      >
                        <Input
                          id="backend-retries"
                          type="number"
                          min={0}
                          step={1}
                          font="mono"
                          placeholder="1"
                          value={draft.preemptionRetries}
                          onChange={(event) => updateField("preemptionRetries", event.target.value)}
                          aria-invalid={visibleErrors.preemptionRetries ? true : undefined}
                          aria-describedby={describedBy(
                            "backend-retries-hint",
                            visibleErrors.preemptionRetries && "backend-retries-error",
                          )}
                        />
                      </Field>
                    ) : null}
                  </div>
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
