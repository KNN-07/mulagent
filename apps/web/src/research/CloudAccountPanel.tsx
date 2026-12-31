import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CloudAccount } from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { AlertTriangleIcon, ExternalLinkIcon, LogOutIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";

import { Field } from "./BackendFormControls";
import {
  CLOUD_PROVIDER_KEY_URLS,
  CLOUD_PROVIDER_LABELS,
  COLAB_SIGN_IN_TTL_MS,
  type CloudGpuOption,
  type CloudProviderChoice,
} from "./backendSetup.logic";
import { errorMessage, getResearchCloudAccounts } from "./researchStore";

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

export type CloudAccountStatus =
  | { readonly state: "checking" }
  | { readonly state: "ready"; readonly account: CloudAccount }
  | { readonly state: "error" };

interface ColabFlowState {
  readonly flowId: string;
  readonly verificationUrl: string;
  readonly expiresAt: number;
}

export function CloudAccountPanel({
  environmentId,
  provider,
  selectedAccelerator,
  version = 0,
  onAccountChange,
  onStatusChange,
  onSelectGpu,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: CloudProviderChoice;
  readonly selectedAccelerator?: string;
  /** Changing it checks the account again and keeps anything typed. */
  readonly version?: number;
  /** The account was connected or disconnected here, even if this panel has closed since. */
  readonly onAccountChange?: () => void;
  readonly onStatusChange?: (status: CloudAccountStatus) => void;
  /** Omit to manage the account alone, without a GPU to pick. */
  readonly onSelectGpu?: (gpu: CloudGpuOption) => void;
}) {
  const gt = useGT();
  const providerName = CLOUD_PROVIDER_LABELS[provider];
  // The setup dialog can show the same provider over the page's own panel.
  const fieldId = useId();

  const [refreshTick, setRefreshTick] = useState(0);
  const [loadState, setLoadState] = useState<{
    readonly request: string;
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

  const request = `${version}:${refreshTick}`;
  // Stable, so a sign-in answered after a recheck reports under the version now on screen.
  const reportStatus = useStableCallback((status: CloudAccountStatus) => onStatusChange?.(status));

  const mountedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets sign-in answers that arrive after this panel closed be dropped
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch selected cloud provider account status only when Cloud GPU card is active
  useEffect(() => {
    let cancelled = false;
    reportStatus({ state: "checking" });
    void getResearchCloudAccounts(environmentId)
      .getCloudAccount(provider)
      .then(
        (account) => {
          if (cancelled) return;
          setLoadState({ request, account, error: null });
          reportStatus({ state: "ready", account });
        },
        (error) => {
          if (cancelled) return;
          reportStatus({ state: "error" });
          setLoadState((prev) => ({
            request,
            account: prev?.account ?? null,
            error: cloudErrorMessage(error),
          }));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [environmentId, provider, request, reportStatus]);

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

  const loading = loadState === null || loadState.request !== request;
  const account = loadState?.account ?? null;
  const replacing = replaceLogin && account?.serverLogin;
  const loadError = loading ? null : loadState.error;
  const visibleError = actionError ?? loadError;

  const showConnected = (nextAccount: CloudAccount) => {
    setReplaceLogin(false);
    // A check may be running, so keep its request pending instead of marking it answered.
    setLoadState((prev) => ({
      request: prev?.request ?? request,
      account: nextAccount,
      error: null,
    }));
    reportStatus({ state: "ready", account: nextAccount });
    setSubmitting(false);
  };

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
          onAccountChange?.();
          if (!mountedRef.current) return;
          setApiKey("");
          showConnected(nextAccount);
        },
        (error) => {
          if (!mountedRef.current) return;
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
          onAccountChange?.();
          if (!mountedRef.current) return;
          setTokenId("");
          setTokenSecret("");
          showConnected(nextAccount);
        },
        (error) => {
          if (!mountedRef.current) return;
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
          if (!mountedRef.current) return;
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
          if (!mountedRef.current) return;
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
          onAccountChange?.();
          if (!mountedRef.current) return;
          setColabFlow(null);
          setColabCode("");
          setColabExpired(false);
          showConnected(nextAccount);
        },
        (error) => {
          if (!mountedRef.current) return;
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
          onAccountChange?.();
          if (!mountedRef.current) return;
          setApiKey("");
          setTokenId("");
          setTokenSecret("");
          setColabFlow(null);
          setColabCode("");
          setColabExpired(false);
          setLoadState(null);
          setRefreshTick((prev) => prev + 1);
          setSubmitting(false);
        },
        (error) => {
          if (!mountedRef.current) return;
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
          {loadError ? (
            <Badge size="sm" variant="warning">
              <T>Could not check</T>
            </Badge>
          ) : account?.connected ? (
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

          {onSelectGpu && account.gpuTypes.length > 0 ? (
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
            id={`${fieldId}-api-key`}
            label={provider === "hf" ? <T>Hugging Face token</T> : <T>RunPod API key</T>}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <Input
                  id={`${fieldId}-api-key`}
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
            <Field id={`${fieldId}-modal-token-id`} label={<T>Modal token ID</T>}>
              <Input
                id={`${fieldId}-modal-token-id`}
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
            <Field id={`${fieldId}-modal-token-secret`} label={<T>Modal token secret</T>}>
              <Input
                id={`${fieldId}-modal-token-secret`}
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
              <Field id={`${fieldId}-colab-code`} label={<T>Google verification code</T>}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <Input
                      id={`${fieldId}-colab-code`}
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
