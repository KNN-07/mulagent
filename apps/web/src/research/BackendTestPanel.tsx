import type { BackendTestResult } from "@t3tools/contracts/research";
import { T, useMessages, Var } from "gt-react";
import { CheckCircle2Icon, CircleDashedIcon, PlugZapIcon, XCircleIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { BACKEND_CHECK_LABELS, BACKEND_CHECK_NAMES } from "./backendSetup.logic";

export function BackendTestPanel({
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
