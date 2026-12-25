import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ResearchProjectId,
  ResearchOverleafRequest,
  ResearchOverleafState,
} from "@t3tools/contracts/research";
import { T } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { downloadResearchFile } from "./reportExport";
import { errorMessage } from "./researchStore";
import { syncOverleaf } from "./rpcClient";

export function OverleafSync({
  environmentId,
  researchProjectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId: ResearchProjectId;
}) {
  const canSync = useAtomValue(syncOverleaf.permissionAtom(environmentId));
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ResearchOverleafState | null>(null);
  const [remote, setRemote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [last, setLast] = useState<ResearchOverleafRequest["action"]>("status");
  const review = state?.review;
  const existing = review?.existing;
  const inSync = review?.proposed !== undefined && existing === review.proposed;

  function perform(action: ResearchOverleafRequest["action"]) {
    if (busy || !canSync) return;
    setBusy(true);
    setError("");
    setConfirmed(false);
    void syncOverleaf(
      {
        researchProjectId,
        action,
        remote: action === "status" ? undefined : (state?.remote ?? remote.trim()),
        revision: review?.revision,
        replace: action === "publish" && confirmed,
      },
      environmentId,
    ).then(
      (result) => {
        setState(result);
        setRemote(result.remote ?? "");
        setLast(action);
        setBusy(false);
      },
      (failure) => {
        setError(errorMessage(failure));
        setState((current) => current && { ...current, review: undefined });
        setBusy(false);
      },
    );
  }

  if (!canSync) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (next) {
          setState(null);
          setLast("status");
          perform("status");
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="xs" />}>
        <T>Overleaf</T>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Sync manuscript</T>
          </DialogTitle>
          <DialogDescription>
            <T>Only mulagent.tex is synced. Pulled edits stay separate from research findings.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm" aria-busy={busy}>
            {state && !state.configured ? (
              <p className="text-muted-foreground">
                <T>Set OVERLEAF_GIT_TOKEN on the server to use Overleaf.</T>
              </p>
            ) : null}
            {state?.remote ? (
              <div className="flex items-center justify-between gap-2">
                <a
                  className="min-w-0 truncate underline underline-offset-4"
                  href={`https://www.overleaf.com/project/${state.remote}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {state.remote}
                </a>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => perform("unlink")}
                >
                  <T>Unlink</T>
                </Button>
              </div>
            ) : state?.configured ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="overleaf-project">
                  <T>Overleaf project URL or ID</T>
                </Label>
                <Input
                  id="overleaf-project"
                  value={remote}
                  disabled={busy}
                  maxLength={256}
                  onChange={(event) => setRemote(event.target.value)}
                  placeholder="https://www.overleaf.com/project/…"
                />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {state?.configured ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !remote.trim()}
                  onClick={() => perform("review")}
                >
                  {state.remote ? <T>Check for changes</T> : <T>Link and review</T>}
                </Button>
              ) : null}
              {state?.saved !== undefined ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => downloadResearchFile("overleaf", "tex", state.saved!)}
                >
                  <T>Download saved copy</T>
                </Button>
              ) : null}
            </div>
            {error ? (
              <p role="alert" className="text-destructive-foreground">
                {error}
              </p>
            ) : null}
            {!error && last === "pull" ? (
              <p role="status">
                <T>Saved on this server.</T>
              </p>
            ) : null}
            {!error && last === "publish" ? (
              <p role="status">
                <T>Published to Overleaf.</T>
              </p>
            ) : null}
            {existing !== undefined ? (
              <details>
                <summary className="cursor-pointer font-medium">
                  <T>Overleaf copy</T>
                </summary>
                <pre className="mt-2 max-h-52 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap wrap-anywhere">
                  {existing}
                </pre>
              </details>
            ) : null}
            {review ? (
              !review.approved ? (
                <p>
                  <T>Approve a finding before publishing.</T>
                </p>
              ) : review.proposed === undefined ? (
                <p className="text-warning-foreground">
                  <T>Edits overlap. Resolve them in Overleaf and check again.</T>
                </p>
              ) : inSync ? (
                <p>
                  <T>Already in sync.</T>
                </p>
              ) : (
                <>
                  <p className="font-medium">
                    <T>Publish preview</T>
                  </p>
                  <pre className="max-h-52 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap wrap-anywhere">
                    {review.proposed}
                  </pre>
                  {existing !== undefined ? (
                    <label className="flex items-start gap-2 text-xs">
                      <Checkbox
                        checked={confirmed}
                        onCheckedChange={setConfirmed}
                        disabled={busy}
                      />
                      <T>I reviewed the preview and agree to replace mulagent.tex on Overleaf.</T>
                    </label>
                  ) : null}
                </>
              )
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>
            <T>Close</T>
          </DialogClose>
          {existing !== undefined ? (
            <Button variant="outline" disabled={busy} onClick={() => perform("pull")}>
              <T>Pull from Overleaf</T>
            </Button>
          ) : null}
          {review?.approved && review.proposed !== undefined && !inSync ? (
            <Button
              disabled={busy || (existing !== undefined && !confirmed)}
              onClick={() => perform("publish")}
            >
              <T>Publish to Overleaf</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
