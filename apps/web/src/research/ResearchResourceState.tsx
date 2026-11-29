import { T, Var } from "gt-react";
import { AlertTriangleIcon, LockIcon, RefreshCwIcon, UnplugIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { ResearchResourceStatus } from "./researchStore";

export function ResearchStaleBanner({
  status,
  onRetry,
}: {
  readonly status: ResearchResourceStatus;
  readonly onRetry?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning-surface px-4 py-1.5 text-xs text-warning-foreground"
    >
      <div className="flex items-center gap-2">
        <UnplugIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span>
          {status === "disconnected" ? (
            <T>Environment disconnected. Showing last confirmed ledger state.</T>
          ) : (
            <T>Showing last confirmed state. Live updates paused.</T>
          )}
        </span>
      </div>
      {onRetry ? (
        <Button size="xs" variant="ghost-muted" onClick={onRetry}>
          <RefreshCwIcon aria-hidden="true" />
          <T>Retry</T>
        </Button>
      ) : null}
    </div>
  );
}

export function ResearchStatePanel({
  status,
  error,
  subject,
  onRetry,
}: {
  readonly status: Exclude<ResearchResourceStatus, "ready">;
  readonly error?: string | null;
  readonly subject?: string;
  readonly onRetry?: () => void;
}) {
  if (status === "loading") {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        {subject ? (
          <T>
            Loading <Var>{subject}</Var>…
          </T>
        ) : (
          <T>Loading research state…</T>
        )}
      </div>
    );
  }

  const icon =
    status === "denied" ? (
      <LockIcon aria-hidden="true" className="size-5 text-warning-foreground" />
    ) : status === "disconnected" ? (
      <UnplugIcon aria-hidden="true" className="size-5 text-muted-foreground" />
    ) : (
      <AlertTriangleIcon aria-hidden="true" className="size-5 text-warning-foreground" />
    );

  const title =
    status === "denied" ? (
      <T>Access denied</T>
    ) : status === "unsupported" ? (
      <T>Not supported on this server</T>
    ) : status === "missing" ? (
      <T>Research project not found</T>
    ) : status === "disconnected" ? (
      <T>Environment disconnected</T>
    ) : (
      <T>Could not load research data</T>
    );

  const detail =
    status === "denied" ? (
      <T>
        Your current session does not have permission to read research state on this environment.
      </T>
    ) : status === "unsupported" ? (
      <T>Update the connected MulAgent server to enable this research view.</T>
    ) : status === "missing" ? (
      <T>This research project does not exist or has not been initialized yet.</T>
    ) : status === "disconnected" ? (
      <T>Reconnect to the environment to resume live updates.</T>
    ) : (
      (error ?? "")
    );

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="flex max-w-md flex-col items-center gap-3 rounded-xl border border-border bg-card p-6 text-center">
        {icon}
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          <Badge size="sm" variant="outline">
            {status}
          </Badge>
        </div>
        {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
        {onRetry ? (
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RefreshCwIcon aria-hidden="true" />
            <T>Try again</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
