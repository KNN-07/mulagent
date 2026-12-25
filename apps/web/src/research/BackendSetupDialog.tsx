import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BackendConfig,
  BackendId,
  BackendSetup,
  BackendTestResult,
  CloudAccount,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDashedIcon,
  ExternalLinkIcon,
  LogOutIcon,
  PlugZapIcon,
  RefreshCwIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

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
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import {
  applyCloudGpuSelection,
  BACKEND_CARD_DESCRIPTIONS,
  BACKEND_CARD_LABELS,
  BACKEND_CARD_TYPES,
  BACKEND_CHECK_LABELS,
  BACKEND_CHECK_NAMES,
  backendCardForKind,
  CLOUD_PROVIDER_KEY_URLS,
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  COLAB_SIGN_IN_TTL_MS,
  createDefaultBackendDraft,
  draftFromBackendConfig,
  hasAdvancedConfigValues,
  isAdvancedField,
  isQueueKind,
  kindForBackendCard,
  parseConfiguredNetworks,
  QUEUE_SCHEDULER_LABELS,
  QUEUE_SCHEDULERS,
  queueSchedulerForKind,
  suggestBackendId,
  switchCloudProvider,
  switchDraftKind,
  validateAndBuildBackendConfig,
  type BackendCardType,
  type BackendFormDraft,
  type BackendFormField,
  type CloudGpuOption,
  type CloudProviderChoice,
  type ContainerRuntimeChoice,
  type QueueScheduler,
} from "./backendSetup.logic";
import {
  errorMessage,
  getResearchClient,
  getResearchCloudAccounts,
  reportMutationError,
} from "./researchStore";
import { useCanManageBackends } from "./rpcClient";

interface BackendSetupDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly initialConfig: BackendConfig | null;
  readonly existingIds: ReadonlySet<string>;
  readonly onSaved: (setup: BackendSetup, savedId: BackendId) => void;
}

function describedBy(...ids: ReadonlyArray<string | false | undefined>): string | undefined {
  const joined = ids.filter(Boolean).join(" ");
  return joined || undefined;
}

const isResearchOperationError = Schema.is(ResearchOperationError);

/** Setup instructions arrive as whole sentences; every other operation is a verb phrase that needs the wrapper. */
function cloudErrorMessage(error: unknown): string {
  return isResearchOperationError(error) && error.operation.endsWith(".")
    ? error.operation
    : errorMessage(error);
}

function formatCompactNumber(value: number): string {
  return String(Number(value.toFixed(2)));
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
  error,
  checked,
  onCheckedChange,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly description: ReactNode;
  readonly error?: string | undefined;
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
        {error ? (
          <p id={`${id}-error`} className="mt-1 text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </div>
      <div className="shrink-0 pt-0.5">
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(descriptionId, error && `${id}-error`)}
        />
      </div>
    </div>
  );
}

interface ColabFlowState {
  readonly flowId: string;
  readonly verificationUrl: string;
  readonly expiresAt: number;
}

function CloudAccountPanel({
  environmentId,
  provider,
  selectedAccelerator,
  onAccountChange,
  onSelectGpu,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: CloudProviderChoice;
  readonly selectedAccelerator: string;
  readonly onAccountChange: () => void;
  readonly onSelectGpu: (gpu: CloudGpuOption) => void;
}) {
  const gt = useGT();
  const providerName = CLOUD_PROVIDER_LABELS[provider];

  const [refreshTick, setRefreshTick] = useState(0);
  const [loadState, setLoadState] = useState<{
    readonly tick: number;
    readonly account: CloudAccount | null;
    readonly error: string | null;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [replaceLogin, setReplaceLogin] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [tokenId, setTokenId] = useState("");
  const [tokenSecret, setTokenSecret] = useState("");
  const [colabFlow, setColabFlow] = useState<ColabFlowState | null>(null);
  const [colabCode, setColabCode] = useState("");
  const [colabExpired, setColabExpired] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch selected cloud provider account status only when Cloud GPU card is active
  useEffect(() => {
    let cancelled = false;
    void getResearchCloudAccounts(environmentId)
      .getCloudAccount(provider)
      .then(
        (account) => {
          if (cancelled) return;
          setLoadState({ tick: refreshTick, account, error: null });
        },
        (error) => {
          if (cancelled) return;
          setLoadState((prev) => ({
            tick: refreshTick,
            account: prev?.account ?? null,
            error: cloudErrorMessage(error),
          }));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [environmentId, provider, refreshTick]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire active Google Colab sign-in flow after its 10-minute TTL
  useEffect(() => {
    if (!colabFlow || colabExpired) return;
    const remaining = Math.max(0, colabFlow.expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      setColabExpired(true);
    }, remaining);
    return () => {
      window.clearTimeout(timer);
    };
  }, [colabFlow, colabExpired]);

  const loading = loadState === null || loadState.tick !== refreshTick;
  const account = loadState?.account ?? null;
  const replacing = replaceLogin && account?.serverLogin;
  const visibleError =
    actionError ?? (loadState !== null && loadState.tick === refreshTick ? loadState.error : null);

  const handleRefresh = () => {
    if (loading || submitting) return;
    setActionError(null);
    setRefreshTick((prev) => prev + 1);
  };

  const handleConnectApiKey = () => {
    if (submitting || (provider !== "runpod" && provider !== "hf")) return;
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      setActionError(
        provider === "hf" ? gt`Enter your Hugging Face token.` : gt`Enter your RunPod API key.`,
      );
      return;
    }
    setSubmitting(true);
    setActionError(null);
    void getResearchCloudAccounts(environmentId)
      .connectCloudProvider({ provider, credentials: { apiKey: trimmedKey } })
      .then(
        (nextAccount) => {
          setApiKey("");
          onAccountChange();
          setReplaceLogin(false);
          setLoadState({ tick: refreshTick, account: nextAccount, error: null });
          setSubmitting(false);
        },
        (error) => {
          setActionError(cloudErrorMessage(error));
          setSubmitting(false);
        },
      );
  };

  const handleConnectModal = () => {
    if (submitting) return;
    const trimmedId = tokenId.trim();
    const trimmedSecret = tokenSecret.trim();
    if (!trimmedId || !trimmedSecret) {
      setActionError(gt`Enter both your Modal token ID and token secret.`);
      return;
    }
    setSubmitting(true);
    setActionError(null);
    void getResearchCloudAccounts(environmentId)
      .connectCloudProvider({
        provider: "modal",
        credentials: { tokenId: trimmedId, tokenSecret: trimmedSecret },
      })
      .then(
        (nextAccount) => {
          setTokenId("");
          setTokenSecret("");
          onAccountChange();
          setReplaceLogin(false);
          setLoadState({ tick: refreshTick, account: nextAccount, error: null });
          setSubmitting(false);
        },
        (error) => {
          setActionError(cloudErrorMessage(error));
          setSubmitting(false);
        },
      );
  };

  const handleStartColab = () => {
    if (submitting) return;
    setSubmitting(true);
    setActionError(null);
    void getResearchCloudAccounts(environmentId)
      .startColabSignIn()
      .then(
        (started) => {
          setColabFlow({
            flowId: started.flowId,
            verificationUrl: started.verificationUrl,
            expiresAt: Date.now() + COLAB_SIGN_IN_TTL_MS,
          });
          setColabCode("");
          setColabExpired(false);
          setSubmitting(false);
          window.open(started.verificationUrl, "_blank", "noopener,noreferrer");
        },
        (error) => {
          setActionError(cloudErrorMessage(error));
          setSubmitting(false);
        },
      );
  };

  const handleCompleteColab = () => {
    if (submitting) return;
    if (!colabFlow || colabExpired || Date.now() >= colabFlow.expiresAt) {
      setColabExpired(true);
      setActionError(gt`Google sign-in expired. Start again to get a new verification code.`);
      return;
    }
    const trimmedCode = colabCode.trim();
    if (!trimmedCode) {
      setActionError(gt`Paste the verification code displayed by Google.`);
      return;
    }
    setSubmitting(true);
    setActionError(null);
    void getResearchCloudAccounts(environmentId)
      .connectCloudProvider({
        provider: "colab",
        credentials: { flowId: colabFlow.flowId, code: trimmedCode },
      })
      .then(
        (nextAccount) => {
          setColabFlow(null);
          setColabCode("");
          setColabExpired(false);
          onAccountChange();
          setReplaceLogin(false);
          setLoadState({ tick: refreshTick, account: nextAccount, error: null });
          setSubmitting(false);
        },
        (error) => {
          const message = cloudErrorMessage(error);
          if (/expired/i.test(message)) {
            setColabExpired(true);
          }
          setActionError(message);
          setSubmitting(false);
        },
      );
  };

  const handleDisconnect = () => {
    if (submitting) return;
    setSubmitting(true);
    setActionError(null);
    void getResearchCloudAccounts(environmentId)
      .disconnectCloudProvider(provider)
      .then(
        () => {
          setApiKey("");
          setTokenId("");
          setTokenSecret("");
          setColabFlow(null);
          setColabCode("");
          setColabExpired(false);
          onAccountChange();
          setLoadState(null);
          setRefreshTick((prev) => prev + 1);
          setSubmitting(false);
        },
        (error) => {
          setActionError(cloudErrorMessage(error));
          setSubmitting(false);
        },
      );
  };

  return (
    <div
      aria-busy={loading || submitting || undefined}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-muted/30 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-foreground">
            <T>
              <Var>{providerName}</Var> account
            </T>
          </span>
          {account?.connected ? (
            <>
              <Badge size="sm" variant="success">
                <T>Connected</T>
              </Badge>
              {account.serverLogin ? (
                <span className="text-xs text-muted-foreground">
                  <T>Server login</T>
                </span>
              ) : null}
              {account.accountLabel ? (
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {account.accountLabel}
                </span>
              ) : null}
            </>
          ) : loading ? (
            <Badge size="sm" variant="info">
              <T>Checking…</T>
            </Badge>
          ) : (
            <Badge size="sm" variant="outline">
              <T>Not connected</T>
            </Badge>
          )}
        </div>

        {account?.connected ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={loading || submitting}
              onClick={handleRefresh}
            >
              <RefreshCwIcon aria-hidden="true" />
              {loading ? <T>Refreshing…</T> : <T>Refresh</T>}
            </Button>
            {account.serverLogin ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={loading || submitting}
                onClick={() => {
                  setApiKey("");
                  setTokenId("");
                  setTokenSecret("");
                  setActionError(null);
                  setReplaceLogin(!replacing);
                }}
              >
                {replacing ? <T>Use server login</T> : <T>Use another account</T>}
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="ghost-destructive"
                disabled={submitting}
                onClick={handleDisconnect}
              >
                <LogOutIcon aria-hidden="true" />
                <T>Disconnect</T>
              </Button>
            )}
          </div>
        ) : null}
      </div>

      {visibleError ? (
        <Alert variant={actionError ? "error" : "warning"}>
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription>{visibleError}</AlertDescription>
        </Alert>
      ) : null}

      {loading && !account ? (
        <p className="m-0 text-xs text-muted-foreground">
          <T>
            Checking <Var>{providerName}</Var> account status…
          </T>
        </p>
      ) : account?.connected && !replacing ? (
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
            {account.balance ? (
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">
                  <T>Balance</T>
                </span>
                <span className="font-mono font-medium text-foreground tabular-nums">
                  {account.balance.unit === "usd" ? (
                    `$${account.balance.amount.toFixed(2)}`
                  ) : (
                    <T>
                      <Var>{formatCompactNumber(account.balance.amount)}</Var> compute units
                    </T>
                  )}
                </span>
              </div>
            ) : account.balanceUnavailableReason ? (
              <span className="text-muted-foreground">{account.balanceUnavailableReason}</span>
            ) : null}

            {account.spendPerHour !== undefined ? (
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">
                  {provider === "colab" || account.balance?.unit === "compute_units" ? (
                    <T>Account usage</T>
                  ) : (
                    <T>Spend</T>
                  )}
                </span>
                <span className="font-mono font-medium text-foreground tabular-nums">
                  {provider === "colab" || account.balance?.unit === "compute_units" ? (
                    <T>
                      <Var>{formatCompactNumber(account.spendPerHour)}</Var> CU/hr
                    </T>
                  ) : (
                    <T>
                      $<Var>{account.spendPerHour.toFixed(2)}</Var>/hr
                    </T>
                  )}
                </span>
              </div>
            ) : null}
          </div>

          {account.gpuTypes.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {provider === "modal" ? <T>GPU prices</T> : <T>Available GPUs</T>}
                </span>
                <span className="text-2xs text-muted-foreground">
                  <T>Select a GPU to fill accelerator, memory, and rate</T>
                </span>
              </div>

              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 overflow-hidden rounded-lg border border-border bg-background/60">
                {provider === "modal" ? (
                  <div
                    aria-hidden="true"
                    className="col-span-full grid grid-cols-subgrid items-center border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs font-medium text-muted-foreground"
                  >
                    <span>
                      <T>GPU</T>
                    </span>
                    <span className="text-right">
                      <T>Memory</T>
                    </span>
                    <span className="text-right">
                      <T>Rate</T>
                    </span>
                  </div>
                ) : null}

                <div className="col-span-full grid grid-cols-subgrid divide-y divide-border/60">
                  {account.gpuTypes.map((gpu) => {
                    const selected = selectedAccelerator === gpu.id;
                    return (
                      <button
                        key={gpu.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onSelectGpu(gpu)}
                        className={cn(
                          "col-span-full grid min-w-0 cursor-pointer grid-cols-subgrid items-center px-3 py-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          selected ? "bg-accent/50 text-foreground" : "hover:bg-accent/30",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate font-medium text-foreground">
                            {gpu.displayName}
                          </span>
                          {selected ? (
                            <Badge size="sm" variant="info">
                              <T>Selected</T>
                            </Badge>
                          ) : null}
                          {gpu.available === false ? (
                            <Badge size="sm" variant="outline">
                              <T>Unavailable</T>
                            </Badge>
                          ) : null}
                        </div>

                        <span className="text-right font-mono text-2xs text-muted-foreground tabular-nums">
                          {gpu.memoryGb !== undefined ? (
                            <T>
                              <Var>{gpu.memoryGb}</Var> GB
                            </T>
                          ) : provider === "modal" ? (
                            "-"
                          ) : null}
                        </span>
                        <span className="text-right font-mono text-2xs text-foreground tabular-nums">
                          {gpu.usdPerGpuHour !== undefined ? (
                            <T>
                              $<Var>{gpu.usdPerGpuHour.toFixed(2)}</Var>/GPU-h
                            </T>
                          ) : gpu.computeUnitsPerHour !== undefined ? (
                            <T>
                              <Var>{formatCompactNumber(gpu.computeUnitsPerHour)}</Var> CU/h
                            </T>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {provider === "colab" ? (
                <p className="m-0 text-2xs text-muted-foreground">
                  <T>
                    Per-GPU rates are not reported by Colab. Adjust the estimated hourly rate under
                    Advanced if needed.
                  </T>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : provider === "runpod" || provider === "hf" ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {provider === "hf" ? (
                <T>Use a token with Jobs and Storage Buckets permissions.</T>
              ) : (
                <T>Connect your RunPod account to load balance and GPU options.</T>
              )}
            </span>
            <a
              href={CLOUD_PROVIDER_KEY_URLS[provider]}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground underline-offset-2 hover:underline"
            >
              {provider === "hf" ? <T>Access tokens</T> : <T>RunPod API keys</T>}
              <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0" />
            </a>
          </div>
          <Field
            id={`cloud-${provider}-api-key`}
            label={provider === "hf" ? <T>Hugging Face token</T> : <T>RunPod API key</T>}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <Input
                  id={`cloud-${provider}-api-key`}
                  type="password"
                  autoComplete="off"
                  font="mono"
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setActionError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleConnectApiKey();
                    }
                  }}
                  placeholder={provider === "hf" ? "hf_..." : "rpa_..."}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={handleConnectApiKey}
              >
                {submitting ? <T>Connecting…</T> : <T>Connect</T>}
              </Button>
            </div>
          </Field>
        </div>
      ) : provider === "modal" ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              <T>Connect your Modal workspace to load GPU pricing and verify access.</T>
            </span>
            <a
              href={CLOUD_PROVIDER_KEY_URLS.modal}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground underline-offset-2 hover:underline"
            >
              <T>Modal tokens</T>
              <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0" />
            </a>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field id="cloud-modal-token-id" label={<T>Modal token ID</T>}>
              <Input
                id="cloud-modal-token-id"
                type="text"
                autoComplete="off"
                spellCheck={false}
                font="mono"
                value={tokenId}
                onChange={(event) => {
                  setTokenId(event.target.value);
                  setActionError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleConnectModal();
                  }
                }}
                placeholder="ak-..."
              />
            </Field>
            <Field id="cloud-modal-token-secret" label={<T>Modal token secret</T>}>
              <Input
                id="cloud-modal-token-secret"
                type="password"
                autoComplete="off"
                font="mono"
                value={tokenSecret}
                onChange={(event) => {
                  setTokenSecret(event.target.value);
                  setActionError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleConnectModal();
                  }
                }}
                placeholder="as-..."
              />
            </Field>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={handleConnectModal}
            >
              {submitting ? <T>Connecting…</T> : <T>Connect</T>}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5">
          <p className="m-0 text-xs text-muted-foreground">
            <T>
              Sign in with Google to connect your Colab account and check available compute units.
            </T>
          </p>

          {!colabFlow ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={handleStartColab}
              >
                {submitting ? <T>Starting sign-in…</T> : <T>Sign in with Google</T>}
              </Button>
            </div>
          ) : colabExpired ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-xs text-warning-foreground">
                <T>This sign-in code expired after 10 minutes. Start again to get a new code.</T>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={submitting}
                  onClick={handleStartColab}
                >
                  <T>Retry sign-in</T>
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>
                  <T>Paste the code Google displays. Sign-in expires after 10 minutes.</T>
                </span>
                <a
                  href={colabFlow.verificationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground underline-offset-2 hover:underline"
                >
                  <T>Open Google sign-in</T>
                  <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0" />
                </a>
              </div>
              <Field id="cloud-colab-code" label={<T>Google verification code</T>}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <Input
                      id="cloud-colab-code"
                      type="password"
                      autoComplete="off"
                      font="mono"
                      value={colabCode}
                      onChange={(event) => {
                        setColabCode(event.target.value);
                        setActionError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleCompleteColab();
                        }
                      }}
                      placeholder={gt`Paste code from Google`}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={submitting}
                      onClick={handleCompleteColab}
                    >
                      {submitting ? <T>Verifying…</T> : <T>Complete sign-in</T>}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost-muted"
                      disabled={submitting}
                      onClick={handleStartColab}
                    >
                      <T>Retry</T>
                    </Button>
                  </div>
                </div>
              </Field>
            </div>
          )}
        </div>
      )}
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
          <T>Configuration changed since the last test.</T>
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
  machineLabel,
  initialConfig,
  existingIds,
  onSaved,
}: BackendSetupDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const canManage = useCanManageBackends(environmentId);
  const formRef = useRef<HTMLFormElement | null>(null);
  const labelRef = useRef<HTMLInputElement | null>(null);

  const isEditing = initialConfig !== null;
  const replaceId = initialConfig?.description.id;

  const [draft, setDraft] = useState<BackendFormDraft>(() =>
    initialConfig ? draftFromBackendConfig(initialConfig) : createDefaultBackendDraft("local"),
  );
  const [lastQueueScheduler, setLastQueueScheduler] = useState<QueueScheduler>(
    () => (initialConfig ? queueSchedulerForKind(initialConfig.description.kind) : null) ?? "slurm",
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

  const activeCard = backendCardForKind(draft.kind);
  const activeQueueScheduler = queueSchedulerForKind(draft.kind) ?? lastQueueScheduler;

  const suggestedId = isEditing ? "" : suggestBackendId(draft.label, existingIds);
  const validation = validateAndBuildBackendConfig(
    { ...draft, id: draft.id.trim() || suggestedId },
    {
      existingIds,
      replaceId,
      resolve: m,
    },
  );
  const visibleErrors = showValidation ? validation.errors : {};
  const currentFingerprint = JSON.stringify(validation.config);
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

  const handleCardChange = (nextCard: BackendCardType) => {
    const nextKind = kindForBackendCard(nextCard, lastQueueScheduler);
    setDraft((prev) => switchDraftKind(prev, nextKind));
    setSubmitError(null);
  };

  const handleQueueSchedulerChange = (nextScheduler: QueueScheduler) => {
    setLastQueueScheduler(nextScheduler);
    setDraft((prev) => switchDraftKind(prev, nextScheduler));
    setSubmitError(null);
  };

  const handleCloudProviderChange = (nextProvider: CloudProviderChoice) => {
    setDraft((prev) => switchCloudProvider(prev, nextProvider));
    setSubmitError(null);
  };

  const handleSelectCloudGpu = (gpu: CloudGpuOption) => {
    setDraft((prev) => applyCloudGpuSelection(prev, gpu));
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

  const submit = async (mode: "test" | "save") => {
    if (!canManage || testing || saving) return;
    const config = ensureValidConfig();
    if (!config) return;
    setSubmitError(null);
    try {
      if (mode === "test" || (!isEditing && (testStale || !testResult?.healthy))) {
        setTestState(null);
        setTesting(true);
        const result = await getResearchClient().testBackend(config, environmentId);
        setTesting(false);
        setTestState({ fingerprint: currentFingerprint, result });
        if (mode === "test" || !result.healthy) {
          requestAnimationFrame(() => {
            formRef.current
              ?.querySelector("#backend-connection-test-heading")
              ?.scrollIntoView({ block: "center" });
          });
          return;
        }
        if (!formRef.current) return;
      }
      setSaving(true);
      const setup = await getResearchClient().saveBackend(config, replaceId, environmentId);
      onOpenChange(false);
      onSaved(setup, config.description.id);
    } catch (error) {
      setTesting(false);
      setSaving(false);
      setSubmitError(errorMessage(error));
      reportMutationError(error);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit("save");
  };

  const isCloud = draft.kind === "cloud";
  const isQueue = isQueueKind(draft.kind);
  const isColab = isCloud && draft.cloudProvider === "colab";
  const containerRuntimeValue = draft.containerRuntime || "none";
  const containerRuntimeLabel =
    draft.containerRuntime === "docker"
      ? "Docker"
      : draft.containerRuntime === "podman"
        ? "Podman"
        : gt({ context: "no container runtime selected" })`None`;

  const showHostField =
    draft.kind === "ssh" || draft.kind === "slurm" || draft.kind === "pbs" || draft.kind === "ray";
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
    draft.kind !== "slurm" &&
    draft.kind !== "ray" &&
    !(isCloud && (draft.cloudProvider === "runpod" || draft.cloudProvider === "hf" || isColab));
  const showPreemptionRetries = draft.preemptible || draft.preemptionRetries.trim().length > 0;

  const workRootHint =
    draft.kind === "local" ? (
      <T>Absolute path outside the project directory where jobs stage files.</T>
    ) : draft.kind === "ssh" ? (
      <T>Absolute path on the remote host, outside the project directory.</T>
    ) : draft.kind === "kubernetes" ? (
      <T>Absolute mount path outside the project directory.</T>
    ) : isCloud ? (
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

  const connectionSectionTitle =
    activeCard === "local" ? (
      <T>Workspace</T>
    ) : activeCard === "ssh" ? (
      <T>Connection</T>
    ) : activeCard === "queue" ? (
      <T>Queue system</T>
    ) : (
      <T>Cloud GPU</T>
    );

  const parsedRate = Number(draft.usdPerGpuHour);
  const formattedRate = Number.isFinite(parsedRate) ? parsedRate.toFixed(2) : draft.usdPerGpuHour;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving && !testing) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup
        className="max-h-[calc(100dvh-3rem)] overflow-hidden sm:max-w-2xl"
        initialFocus={labelRef}
      >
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
                  <Var>{machineLabel}</Var> will test the connection before adding this backend.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel inert={testing || saving}>
            <div className="flex min-w-0 flex-col gap-3">
              <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0">
                <legend className="mb-1 text-sm font-medium text-foreground">
                  <T>Backend type</T>
                </legend>
                <RadioGroup
                  value={activeCard}
                  onValueChange={(next) => {
                    if (BACKEND_CARD_TYPES.includes(next as BackendCardType)) {
                      handleCardChange(next as BackendCardType);
                    }
                  }}
                >
                  <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
                    {BACKEND_CARD_TYPES.map((card) => {
                      const id = `backend-card-${card}`;
                      const selected = activeCard === card;
                      return (
                        <label
                          key={card}
                          htmlFor={id}
                          className={cn(
                            "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border p-2.5 transition-colors",
                            selected
                              ? "border-info/70 bg-accent/40"
                              : "border-border hover:bg-accent/30",
                          )}
                        >
                          <Radio id={id} value={card} className="mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-foreground">
                              {m(BACKEND_CARD_LABELS[card])}
                            </div>
                            <div className="mt-0.5 text-2xs leading-snug text-muted-foreground">
                              {m(BACKEND_CARD_DESCRIPTIONS[card])}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </RadioGroup>
              </fieldset>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="backend-label" label={<T>Display label</T>} error={visibleErrors.label}>
                  <Input
                    ref={labelRef}
                    id="backend-label"
                    value={draft.label}
                    onChange={(event) => updateField("label", event.target.value)}
                    placeholder={
                      isCloud
                        ? `${CLOUD_PROVIDER_LABELS[draft.cloudProvider]} A100`
                        : draft.kind === "ssh"
                          ? gt`e.g. Lab GPU server`
                          : draft.kind === "local"
                            ? gt`e.g. Local workstation`
                            : gt`e.g. University cluster`
                    }
                    aria-invalid={visibleErrors.label ? true : undefined}
                    aria-describedby={describedBy(visibleErrors.label && "backend-label-error")}
                  />
                </Field>

                <Field id="backend-id" label={<T>Backend ID</T>} error={visibleErrors.id}>
                  <Input
                    id="backend-id"
                    font="mono"
                    value={draft.id}
                    onChange={(event) => updateField("id", event.target.value)}
                    placeholder={
                      suggestedId ||
                      (isEditing ? initialConfig.description.id : gt`Generated from the label`)
                    }
                    aria-invalid={visibleErrors.id ? true : undefined}
                    aria-describedby={describedBy(visibleErrors.id && "backend-id-error")}
                  />
                </Field>
              </div>
            </div>

            <Separator />

            <FormSection headingId="backend-section-connection" title={connectionSectionTitle}>
              {isQueue ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span id="backend-queue-scheduler-label" className="text-sm/4 font-medium">
                    <T>Scheduler</T>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <ToggleGroup
                      aria-labelledby="backend-queue-scheduler-label"
                      value={[activeQueueScheduler]}
                      onValueChange={(next) => {
                        const chosen = next[0];
                        if (
                          chosen === "slurm" ||
                          chosen === "pbs" ||
                          chosen === "kubernetes" ||
                          chosen === "ray"
                        ) {
                          handleQueueSchedulerChange(chosen);
                        }
                      }}
                    >
                      {QUEUE_SCHEDULERS.map((scheduler) => (
                        <Toggle key={scheduler} value={scheduler}>
                          {QUEUE_SCHEDULER_LABELS[scheduler]}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  </div>
                </div>
              ) : null}

              {draft.kind === "ray" ? (
                <Field
                  id="backend-ray-endpoint"
                  label={<T>Ray dashboard URL</T>}
                  error={visibleErrors.endpoint}
                  hint={
                    <T>
                      Use the address reachable from the submission host. All workers must share the
                      workspace path.
                    </T>
                  }
                >
                  <Input
                    id="backend-ray-endpoint"
                    font="mono"
                    value={draft.endpoint}
                    onChange={(event) => updateField("endpoint", event.target.value)}
                    placeholder="http://127.0.0.1:8265"
                    aria-invalid={visibleErrors.endpoint ? true : undefined}
                    aria-describedby={describedBy(
                      "backend-ray-endpoint-hint",
                      visibleErrors.endpoint && "backend-ray-endpoint-error",
                    )}
                  />
                </Field>
              ) : null}
              {showHostField ? (
                <Field
                  id="backend-host"
                  label={draft.kind === "ssh" ? <T>SSH host</T> : <T>SSH host (optional)</T>}
                  hint={
                    draft.kind === "ray" ? (
                      <T>
                        Leave blank to submit from this machine, or enter the Ray head node’s SSH
                        alias.
                      </T>
                    ) : draft.kind === "slurm" ? (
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

              {!isCloud ? (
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
              ) : null}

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

              {isCloud ? (
                <>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <span id="backend-cloud-provider-label" className="text-sm/4 font-medium">
                      <T>Cloud provider</T>
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <ToggleGroup
                        aria-labelledby="backend-cloud-provider-label"
                        value={[draft.cloudProvider]}
                        onValueChange={(next) => {
                          const chosen = next[0];
                          const provider = CLOUD_PROVIDERS.find((value) => value === chosen);
                          if (provider) handleCloudProviderChange(provider);
                        }}
                      >
                        {CLOUD_PROVIDERS.map((provider) => (
                          <Toggle key={provider} value={provider}>
                            {CLOUD_PROVIDER_LABELS[provider]}
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                  </div>

                  {canManage ? (
                    <CloudAccountPanel
                      key={`${environmentId}:${draft.cloudProvider}`}
                      environmentId={environmentId}
                      provider={draft.cloudProvider}
                      selectedAccelerator={draft.accelerator}
                      onAccountChange={() => setTestState(null)}
                      onSelectGpu={handleSelectCloudGpu}
                    />
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-muted-foreground">
                        <T>Selected GPU</T>
                      </span>
                      {draft.accelerator.trim() ? (
                        <span className="font-mono font-medium text-foreground">
                          {draft.accelerator.trim()}
                        </span>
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
                      {draft.accelerator.trim() && draft.usdPerGpuHour.trim() ? (
                        <span className="font-mono text-muted-foreground tabular-nums">
                          <T>
                            · $<Var>{formattedRate}</Var>/GPU-h
                          </T>
                        </span>
                      ) : null}
                    </div>
                    <span className="text-2xs text-muted-foreground">
                      <T>Editable under Advanced</T>
                    </span>
                  </div>

                  {visibleErrors.accelerator ? (
                    <p className="m-0 text-xs text-destructive-foreground">
                      {visibleErrors.accelerator}
                    </p>
                  ) : null}

                  {draft.cloudProvider === "runpod" ? (
                    <>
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

                      <SwitchField
                        id="backend-isolatedNetwork"
                        label={<T>Network isolation is configured</T>}
                        description={
                          <T>Enable only after egress isolation is configured on this endpoint.</T>
                        }
                        error={visibleErrors.isolatedNetwork}
                        checked={draft.isolatedNetwork ?? false}
                        onCheckedChange={(checked) => updateField("isolatedNetwork", checked)}
                      />
                    </>
                  ) : draft.cloudProvider === "modal" || draft.cloudProvider === "hf" ? (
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

                      <p className="m-0 text-xs text-muted-foreground">
                        {draft.cloudProvider === "hf" ? (
                          <T>
                            Jobs have open network access. Hugging Face releases the GPU when the
                            job ends or times out.
                          </T>
                        ) : (
                          <T>Modal runs each job in an isolated container automatically.</T>
                        )}
                      </p>
                    </>
                  ) : (
                    <p className="m-0 text-xs text-muted-foreground">
                      <T>
                        Colab runs use a disposable VM with open network access, recorded in the
                        ledger.
                      </T>
                    </p>
                  )}
                </>
              ) : null}
            </FormSection>

            {!isCloud ? (
              <>
                <Separator />

                <FormSection
                  headingId="backend-section-sandbox"
                  title={<T>Sandbox &amp; network</T>}
                >
                  {draft.kind === "ray" ? (
                    <SwitchField
                      id="backend-allowBare"
                      label={<T>Allow jobs without a container</T>}
                      description={
                        <T>Ray runs the command directly in the worker’s runtime environment.</T>
                      }
                      error={visibleErrors.allowBare}
                      checked={draft.allowBare ?? false}
                      onCheckedChange={(checked) => updateField("allowBare", checked)}
                    />
                  ) : null}
                  {supportsContainerRuntime ? (
                    <>
                      <Field
                        id="backend-container-runtime"
                        label={<T>Container runtime</T>}
                        hint={<T>Required to run jobs inside a container image.</T>}
                        error={visibleErrors.containerRuntime}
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
                            aria-invalid={visibleErrors.containerRuntime ? true : undefined}
                            aria-describedby={describedBy(
                              "backend-container-runtime-hint",
                              visibleErrors.containerRuntime && "backend-container-runtime-error",
                            )}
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
                        error={visibleErrors.defaultImage}
                        id="backend-image"
                        label={<T>Default image</T>}
                        hint={<T>Enter a default container image.</T>}
                      >
                        <Input
                          id="backend-image"
                          font="mono"
                          value={draft.defaultImage}
                          onChange={(event) => updateField("defaultImage", event.target.value)}
                          placeholder="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
                          aria-invalid={visibleErrors.defaultImage ? true : undefined}
                          aria-describedby={describedBy(
                            "backend-image-hint",
                            visibleErrors.defaultImage && "backend-image-error",
                          )}
                        />
                      </Field>

                      {!draft.defaultImage.trim() ? (
                        <SwitchField
                          id="backend-allowBare"
                          label={<T>Allow jobs without a container</T>}
                          description={
                            <T>
                              Runs directly on the host without a container when no image is set.
                            </T>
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
                        error={visibleErrors.defaultImage}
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
                          aria-invalid={visibleErrors.defaultImage ? true : undefined}
                          aria-describedby={describedBy(
                            "backend-default-image-hint",
                            visibleErrors.defaultImage && "backend-default-image-error",
                          )}
                        />
                      </Field>

                      <SwitchField
                        id="backend-isolatedNetwork"
                        label={<T>Network isolation is configured</T>}
                        description={
                          <T>Enable only after egress isolation is configured on this cluster.</T>
                        }
                        error={visibleErrors.isolatedNetwork}
                        checked={draft.isolatedNetwork ?? false}
                        onCheckedChange={(checked) => updateField("isolatedNetwork", checked)}
                      />
                    </>
                  ) : null}
                </FormSection>
              </>
            ) : null}

            <Separator />

            <FormSection headingId="backend-section-capacity" title={<T>Capacity &amp; cost</T>}>
              <div
                className={cn(
                  "grid grid-cols-1 gap-3",
                  isColab ? "sm:grid-cols-2" : "sm:grid-cols-3",
                )}
              >
                {!isColab ? (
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
                ) : null}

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

              {!isCloud ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    id="backend-accelerator"
                    label={<T>Accelerator</T>}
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
              ) : null}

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
                    {isCloud ? (
                      <>
                        <Field
                          id="backend-accelerator"
                          label={<T>Accelerator</T>}
                          hint={
                            isColab ? (
                              <T>Supported Colab GPUs: T4, L4, G4, H100, or A100.</T>
                            ) : (
                              <T>
                                Provider GPU identifier filled when picking from the list above.
                              </T>
                            )
                          }
                          error={visibleErrors.accelerator}
                        >
                          <Input
                            id="backend-accelerator"
                            value={draft.accelerator}
                            onChange={(event) => updateField("accelerator", event.target.value)}
                            placeholder={isColab ? "T4" : "H100"}
                            aria-invalid={visibleErrors.accelerator ? true : undefined}
                            aria-describedby={describedBy(
                              "backend-accelerator-hint",
                              visibleErrors.accelerator && "backend-accelerator-error",
                            )}
                          />
                        </Field>

                        <Field
                          id="backend-usd-per-gpu-hour"
                          label={<T>USD / GPU-hour</T>}
                          hint={
                            isColab ? (
                              <T>Estimated hourly rate used for Colab budget checks.</T>
                            ) : undefined
                          }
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
                              isColab && "backend-usd-per-gpu-hour-hint",
                              visibleErrors.usdPerGpuHour && "backend-usd-per-gpu-hour-error",
                            )}
                          />
                        </Field>
                      </>
                    ) : null}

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

                    {isCloud ? (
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
                    ) : null}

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
              onTest={() => void submit("test")}
            />
          </DialogPanel>

          {submitError ? (
            <div className="px-6 pb-4">
              <Alert variant="error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            </div>
          ) : null}

          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" type="button" disabled={saving || testing} />}
            >
              <T>Cancel</T>
            </DialogClose>
            <DialogAction type="submit" disabled={!canManage || saving || testing}>
              {testing ? (
                <T>Testing…</T>
              ) : saving ? (
                <T>Saving…</T>
              ) : isEditing ? (
                <T>Save changes</T>
              ) : (
                <T>Add backend</T>
              )}
            </DialogAction>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
