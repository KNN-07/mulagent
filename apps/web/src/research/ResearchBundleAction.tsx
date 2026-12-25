import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResearchProjectId } from "@t3tools/contracts/research";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { ArchiveIcon, ImportIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

import { errorMessage } from "./researchStore";
import { exportBundle, importBundle } from "./rpcClient";

export function ResearchBundleAction({
  environmentId,
  researchProjectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId?: ResearchProjectId;
}) {
  const canUse = useAtomValue(
    (researchProjectId ? exportBundle : importBundle).permissionAtom(environmentId),
  );
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  if (!canUse) return null;
  const saved = !!researchProjectId && !!path;
  const action = researchProjectId ? <T>Export bundle</T> : <T>Import bundle</T>;
  const submit = () => {
    if (busy || saved || (!researchProjectId && !path.trim())) return;
    setError("");
    setBusy(true);
    const failed = (e: unknown) => {
      setBusy(false);
      setError(errorMessage(e));
    };
    if (researchProjectId) {
      void exportBundle({ researchProjectId }, environmentId).then((result) => {
        setBusy(false);
        setPath(result.path);
      }, failed);
    } else {
      void importBundle({ path: path.trim() }, environmentId).then((created) => {
        setBusy(false);
        setOpen(false);
        void navigate({
          to: "/research/env/$environmentId/projects/$projectId/report",
          params: { environmentId, projectId: created.projectId },
        });
      }, failed);
    }
  };
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setError("");
          setPath("");
          setOpen(true);
        }}
      >
        {researchProjectId ? <ArchiveIcon aria-hidden="true" /> : <ImportIcon aria-hidden="true" />}
        <span className={researchProjectId ? undefined : "max-sm:sr-only"}>{action}</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogPopup showCloseButton={!saved}>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {saved ? (
                  <T>Bundle saved on the project machine</T>
                ) : researchProjectId ? (
                  <T>Export research project</T>
                ) : (
                  <T>Import research project</T>
                )}
              </DialogTitle>
              <DialogDescription>
                {researchProjectId ? (
                  <T>
                    This saves committed history, run checkpoints and evidence on the project
                    machine. Check the code and history for secrets before sharing.
                  </T>
                ) : (
                  <T>
                    Enter the full path to a MulAgent bundle on this machine. Import creates a new
                    project and keeps past runs as historical evidence. No jobs will start.
                  </T>
                )}
              </DialogDescription>
            </DialogHeader>
            {saved || !researchProjectId || error ? (
              <DialogPanel>
                {saved || !researchProjectId ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="research-bundle-path">
                      <T>Bundle path</T>
                    </Label>
                    <Input
                      id="research-bundle-path"
                      value={path}
                      onChange={(e) => setPath(e.target.value)}
                      readOnly={saved}
                      disabled={busy}
                      onFocus={(e) => {
                        if (saved) e.currentTarget.select();
                      }}
                    />
                  </div>
                ) : null}
                {error ? (
                  <p role="alert" className="mt-2 text-xs text-destructive-foreground">
                    {error}
                  </p>
                ) : null}
              </DialogPanel>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                {saved ? <T>Close</T> : <T>Cancel</T>}
              </Button>
              {!saved ? (
                <Button type="submit" disabled={busy || (!researchProjectId && !path.trim())}>
                  {busy ? <T>Working…</T> : action}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
