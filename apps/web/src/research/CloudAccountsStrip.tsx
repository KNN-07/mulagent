import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";

import {
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  type CloudProviderChoice,
} from "./backendSetup.logic";
import { CloudAccountPanel, type CloudAccountStatus } from "./CloudAccountPanel";

function CloudAccountStatusLine({ status }: { readonly status: CloudAccountStatus | undefined }) {
  if (status?.state === "ready" && status.account.connected) {
    const { balance } = status.account;
    return (
      <>
        <Badge size="sm" variant="success">
          <T>Connected</T>
        </Badge>
        {balance ? (
          <span className="truncate text-2xs text-muted-foreground tabular-nums">
            {balance.unit === "usd" ? (
              `$${balance.amount.toFixed(2)}`
            ) : (
              <T>
                <Var>{String(Number(balance.amount.toFixed(2)))}</Var> compute units
              </T>
            )}
          </span>
        ) : null}
      </>
    );
  }
  if (status?.state === "error") {
    return (
      <Badge size="sm" variant="warning">
        <T>Could not check</T>
      </Badge>
    );
  }
  return (
    <span className="truncate text-2xs text-muted-foreground">
      {status === undefined ? (
        <T>Check status</T>
      ) : status.state === "checking" ? (
        <T>Checking…</T>
      ) : (
        <T>Not connected</T>
      )}
    </span>
  );
}

/**
 * The cloud providers this environment can rent from, without opening the backend setup. The server
 * checks accounts one at a time and each can take many seconds, so only an opened provider is
 * checked.
 */
export function CloudAccountsStrip({
  environmentId,
  version,
}: {
  readonly environmentId: EnvironmentId;
  /** Changing it checks the open account again and forgets what the others last reported. */
  readonly version: number;
}) {
  const gt = useGT();
  const [openProvider, setOpenProvider] = useState<CloudProviderChoice | null>(null);
  const [reported, setReported] = useState<
    Partial<
      Record<
        CloudProviderChoice,
        { readonly version: number; readonly status: CloudAccountStatus } | undefined
      >
    >
  >({});

  const statusOf = (provider: CloudProviderChoice): CloudAccountStatus | undefined => {
    const last = reported[provider];
    if (provider === openProvider) {
      return last?.version === version ? last.status : { state: "checking" };
    }
    // Closing a provider drops its running check, so "checking" would never end.
    return last?.version === version && last.status.state !== "checking" ? last.status : undefined;
  };

  return (
    <section aria-labelledby="compute-cloud-accounts-heading" className="flex flex-col gap-3">
      <h2 id="compute-cloud-accounts-heading" className="text-sm font-semibold text-foreground">
        <T>Cloud accounts</T>
      </h2>
      <ul
        aria-label={gt`Cloud account status`}
        className="m-0 grid list-none grid-cols-1 gap-px overflow-hidden rounded-xl border border-border bg-border p-0 @[24rem]:grid-cols-2 @[44rem]:grid-cols-4"
      >
        {CLOUD_PROVIDERS.map((provider) => {
          const expanded = openProvider === provider;
          return (
            <li key={provider} className="flex min-w-0">
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls="compute-cloud-account-panel"
                onClick={() => setOpenProvider(expanded ? null : provider)}
                className={cn(
                  "flex w-full min-w-0 cursor-pointer items-center gap-2 bg-card px-3.5 py-3 text-left transition-colors outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  expanded && "bg-accent/40",
                )}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-xs font-medium text-foreground">
                    {CLOUD_PROVIDER_LABELS[provider]}
                  </span>
                  <span className="flex min-h-4 min-w-0 items-center gap-1.5">
                    <CloudAccountStatusLine status={statusOf(provider)} />
                  </span>
                </span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    expanded && "rotate-180",
                  )}
                />
              </button>
            </li>
          );
        })}
      </ul>
      <div id="compute-cloud-account-panel" hidden={openProvider === null}>
        {openProvider ? (
          <CloudAccountPanel
            key={`${environmentId}:${openProvider}`}
            environmentId={environmentId}
            provider={openProvider}
            version={version}
            // Closing the panel mid-request drops its answer, so the old status has to go here.
            onAccountChange={() =>
              setReported((previous) => ({ ...previous, [openProvider]: undefined }))
            }
            onStatusChange={(status) =>
              setReported((previous) => ({ ...previous, [openProvider]: { version, status } }))
            }
          />
        ) : null}
      </div>
    </section>
  );
}
