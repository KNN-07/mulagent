import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CloudAccount } from "@t3tools/contracts/research";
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
import { CloudAccountPanel } from "./CloudAccountPanel";
import { getResearchCloudAccounts } from "./researchStore";
import { useLoaded } from "./useLoaded";

function CloudAccountStatus({
  account,
  pending,
}: {
  readonly account: CloudAccount | null;
  readonly pending: boolean;
}) {
  if (account?.connected) {
    return (
      <>
        <Badge size="sm" variant="success">
          <T>Connected</T>
        </Badge>
        {account.balance ? (
          <span className="truncate text-2xs text-muted-foreground tabular-nums">
            {account.balance.unit === "usd" ? (
              `$${account.balance.amount.toFixed(2)}`
            ) : (
              <T>
                <Var>{String(Number(account.balance.amount.toFixed(2)))}</Var> compute units
              </T>
            )}
          </span>
        ) : null}
      </>
    );
  }
  return (
    <span className="truncate text-2xs text-muted-foreground">
      {account ? <T>Not connected</T> : pending ? <T>Checking…</T> : <T>Could not check</T>}
    </span>
  );
}

function CloudAccountCell({
  environmentId,
  provider,
  version,
  expanded,
  onToggle,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: CloudProviderChoice;
  readonly version: string;
  readonly expanded: boolean;
  /** Absent for people who may see accounts but not change them. */
  readonly onToggle: (() => void) | undefined;
}) {
  const { data, pending } = useLoaded(`${environmentId}:${provider}:${version}`, () =>
    getResearchCloudAccounts(environmentId).getCloudAccount(provider),
  );
  const content = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-xs font-medium text-foreground">
          {CLOUD_PROVIDER_LABELS[provider]}
        </span>
        <span className="flex min-h-4 min-w-0 items-center gap-1.5">
          <CloudAccountStatus account={data} pending={pending} />
        </span>
      </span>
      {onToggle ? (
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-180",
          )}
        />
      ) : null}
    </>
  );
  const className = "flex w-full min-w-0 items-center gap-2 bg-card px-3.5 py-3 text-left";
  return onToggle ? (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls="compute-cloud-account-panel"
      onClick={onToggle}
      className={cn(
        className,
        "cursor-pointer transition-colors outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        expanded && "bg-accent/40",
      )}
    >
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

/** Which cloud providers this environment can rent from, without opening the backend setup. */
export function CloudAccountsStrip({
  environmentId,
  canManage,
  version,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  /** Changing it checks every account again. */
  readonly version: number;
}) {
  const gt = useGT();
  const [openProvider, setOpenProvider] = useState<CloudProviderChoice | null>(null);
  const [changes, setChanges] = useState<Partial<Record<CloudProviderChoice, number>>>({});

  return (
    <section aria-labelledby="compute-cloud-accounts-heading" className="flex flex-col gap-3">
      <h2 id="compute-cloud-accounts-heading" className="text-sm font-semibold text-foreground">
        <T>Cloud accounts</T>
      </h2>
      <ul
        aria-label={gt`Cloud account status`}
        className="m-0 grid list-none grid-cols-1 gap-px overflow-hidden rounded-xl border border-border bg-border p-0 @[24rem]:grid-cols-2 @[44rem]:grid-cols-4"
      >
        {CLOUD_PROVIDERS.map((provider) => (
          <li key={provider} className="flex min-w-0">
            <CloudAccountCell
              environmentId={environmentId}
              provider={provider}
              version={`${version}:${changes[provider] ?? 0}`}
              expanded={openProvider === provider}
              onToggle={
                canManage
                  ? () => setOpenProvider(openProvider === provider ? null : provider)
                  : undefined
              }
            />
          </li>
        ))}
      </ul>
      <div id="compute-cloud-account-panel" hidden={!canManage || openProvider === null}>
        {canManage && openProvider ? (
          <CloudAccountPanel
            key={openProvider}
            environmentId={environmentId}
            provider={openProvider}
            onAccountChange={() =>
              setChanges((previous) => ({
                ...previous,
                [openProvider]: (previous[openProvider] ?? 0) + 1,
              }))
            }
          />
        ) : null}
      </div>
    </section>
  );
}
