import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BackendConfig, BackendDescription, BackendId } from "@t3tools/contracts/research";
import { Link, useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CpuIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useEnvironments } from "~/state/environments";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { BackendSetupDialog } from "./BackendSetupDialog";
import {
  BACKEND_CARD_TYPES,
  backendCardForKind,
  CLOUD_PROVIDER_LABELS,
  COMPUTE_MODEL_LABELS,
  isQueueKind,
  QUEUE_SCHEDULER_LABELS,
} from "./backendSetup.logic";
import { SshDestination } from "./BackendReviewSummary";
import { BACKEND_CARD_ICONS } from "./BackendTypeStep";
import { CloudAccountsStrip } from "./CloudAccountsStrip";
import {
  computeGpuCapacitySummary,
  formatShortRelativeAge,
  JOB_STATE_LABELS,
  jobStateBadgeVariant,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import {
  errorMessage,
  getResearchClient,
  refreshResearchBackends,
  refreshResearchBackendSetup,
  reportMutationError,
  useResearchActivity,
  useResearchBackends,
  useResearchBackendSetup,
  useResearchProjects,
} from "./researchStore";
import { useCanManageBackends, useCanReadBackendSetup } from "./rpcClient";

type EditorState =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly config: BackendConfig };

/** How jobs reach a backend, then the scheduler or provider behind it. */
function BackendModel({
  backend,
  config,
}: {
  readonly backend: BackendDescription;
  readonly config: BackendConfig | undefined;
}) {
  const m = useMessages();
  const model = backendCardForKind(backend.kind);
  const Icon = BACKEND_CARD_ICONS[model];
  const detail = config?.cloudProvider
    ? CLOUD_PROVIDER_LABELS[config.cloudProvider]
    : isQueueKind(backend.kind)
      ? QUEUE_SCHEDULER_LABELS[backend.kind]
      : null;
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
      <Badge size="sm" variant="outline">
        <Icon aria-hidden="true" />
        {m(COMPUTE_MODEL_LABELS[model])}
      </Badge>
      {detail ? <span className="truncate">{detail}</span> : null}
    </div>
  );
}

function BackendCard({
  backend,
  config,
  selected,
  onSelect,
  canManage,
  canEdit,
  onEdit,
  onRemove,
}: {
  readonly backend: BackendDescription;
  readonly config: BackendConfig | undefined;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly onEdit: (() => void) | undefined;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const knownFree = backend.gpusFree !== undefined;
  const gpusBusy = knownFree
    ? Math.max(0, backend.gpusTotal - Math.min(backend.gpusTotal, backend.gpusFree))
    : null;
  const pct =
    gpusBusy !== null && backend.gpusTotal > 0
      ? Math.min(100, Math.round((gpusBusy / backend.gpusTotal) * 100))
      : null;

  return (
    <div
      className={cn(
        "flex w-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-colors",
        selected ? "border-info/70 bg-accent/30" : "border-border hover:bg-accent/20",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex w-full cursor-pointer flex-col gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <BackendModel backend={backend} config={config} />
            <div dir="auto" className="mt-1.5 truncate text-sm font-semibold text-foreground">
              {backend.label}
            </div>
            {config?.host ? (
              <div className="mt-0.5 truncate text-xs text-foreground">
                <SshDestination config={config} />
              </div>
            ) : null}
          </div>
          <Badge size="sm" variant={backend.healthy ? "success" : "error"}>
            {backend.healthy ? <T>Healthy</T> : <T>Degraded</T>}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {backend.accelerator ? <span>{backend.accelerator}</span> : null}
          {backend.nodes !== undefined ? (
            <span>
              {gt`${plural({ count: backend.nodes }, { one: part`${{ count: backend.nodes }} node`, other: part`${{ count: backend.nodes }} nodes` })}`}
            </span>
          ) : null}
          <span className="tabular-nums">
            <T>
              $<Var>{backend.usdPerGpuHour.toFixed(2)}</Var>/GPU-h
            </T>
          </span>
        </div>

        <div className="flex flex-col gap-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {backend.gpusTotal === 0 ? (
                <T>CPU only</T>
              ) : knownFree ? (
                <T>GPUs busy</T>
              ) : (
                <T>Free capacity unknown</T>
              )}
            </span>
            <span className="font-mono text-foreground tabular-nums">
              {backend.gpusTotal === 0 ? (
                <T>0 GPUs</T>
              ) : gpusBusy !== null ? (
                `${gpusBusy} / ${backend.gpusTotal}`
              ) : (
                gt`? / ${{ total: backend.gpusTotal }}`
              )}
            </span>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            {pct !== null ? (
              <div
                className={cn("h-full rounded-full", pct >= 90 ? "bg-warning" : "bg-info")}
                style={{ width: `${pct}%` }}
              />
            ) : null}
          </div>
        </div>

        {backend.queueDepth !== undefined ? (
          <div className="text-xs text-muted-foreground tabular-nums">
            <T>
              Queue depth: <Var>{backend.queueDepth}</Var>
            </T>
          </div>
        ) : null}
      </button>

      {canManage ? (
        <div className="flex items-center justify-end gap-1.5 border-t border-border/60 pt-2.5">
          {onEdit ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canEdit}
              aria-label={gt`Edit ${{ label: backend.label }}`}
              onClick={onEdit}
            >
              <PencilIcon aria-hidden="true" />
              <T>Edit</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-destructive"
            aria-label={gt`Remove ${{ label: backend.label }}`}
            onClick={onRemove}
          >
            <Trash2Icon aria-hidden="true" />
            <T>Remove</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Remounts per environment: an open editor or removal must not carry over to another machine. */
export function ComputeView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return <EnvironmentCompute key={environmentId} environmentId={environmentId} />;
}

function EnvironmentCompute({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const machines = environments.filter(
    (env) => env.environmentId === environmentId || env.connection.phase === "connected",
  );
  const machine = machines.find((env) => env.environmentId === environmentId);
  const machineLabel = machine ? settingsScopeEnvironmentLabel(machine, machines) : environmentId;
  const canReadSetup = useCanReadBackendSetup(environmentId);
  const canManageBackends = useCanManageBackends(environmentId);

  const backendsResource = useResearchBackends(environmentId);
  const setupResource = useResearchBackendSetup(environmentId, { enabled: canReadSetup });
  const activityResource = useResearchActivity(environmentId, { threadIds: [], view: "compute" });
  const projectsResource = useResearchProjects(environmentId);

  const [selectedBackendId, setSelectedBackendId] = useState<BackendId | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [removeTarget, setRemoveTarget] = useState<BackendDescription | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [cloudAccountsVersion, setCloudAccountsVersion] = useState(0);

  const backends = (backendsResource.data ?? []).toSorted(
    (a, b) =>
      BACKEND_CARD_TYPES.indexOf(backendCardForKind(a.kind)) -
      BACKEND_CARD_TYPES.indexOf(backendCardForKind(b.kind)),
  );
  const setupConfigs = setupResource.data?.configs ?? [];
  const configError = canReadSetup ? setupResource.data?.configError : undefined;
  const canChangeSetup =
    canManageBackends &&
    !configError &&
    (!canReadSetup || setupResource.status === "ready") &&
    backendsResource.status === "ready" &&
    !reloading;
  const jobs = activityResource.data?.jobs ?? [];
  const formatJobs = (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} job`, other: part`${{ count }} jobs` })}`;
  const gpuSummary = computeGpuCapacitySummary(backends);

  const configById = new Map(
    setupConfigs.map((config) => [config.description.id, config] as const),
  );
  const existingIds = new Set<string>([
    ...backends.map((backend) => backend.id),
    ...setupConfigs.map((config) => config.description.id),
  ]);

  const selectedBackend =
    (selectedBackendId
      ? backends.find((candidate) => candidate.id === selectedBackendId)
      : undefined) ??
    backends[0] ??
    null;
  const selectedBackendConfig = selectedBackend ? configById.get(selectedBackend.id) : undefined;
  const backendLabelById = new Map(backends.map((backend) => [backend.id, backend.label] as const));
  const selectedBackendJobs = selectedBackend
    ? jobs.filter((job) => job.backendId === selectedBackend.id)
    : [];
  const nowMinute = useNowMinute();
  const referenceMs = Date.parse(`${nowMinute}:00.000Z`);

  const refreshAll = () => {
    refreshResearchBackends(environmentId);
    if (canReadSetup) {
      refreshResearchBackendSetup(environmentId);
    }
  };

  const recheckCloudAccounts = () => setCloudAccountsVersion((version) => version + 1);

  const handleReloadFromFile = () => {
    if (!canManageBackends || reloading) return;
    setReloading(true);
    void getResearchClient()
      .reloadBackends(environmentId)
      .then(
        () => {
          setReloading(false);
          refreshAll();
        },
        (error) => {
          reportMutationError(error);
          setReloading(false);
        },
      );
  };

  const handleConfirmRemove = () => {
    if (!removeTarget || !canManageBackends || removing) return;
    const targetId = removeTarget.id;
    setRemoving(true);
    setRemoveError(null);
    void getResearchClient()
      .removeBackend(targetId, environmentId)
      .then(
        () => {
          setRemoving(false);
          setRemoveTarget(null);
          if (selectedBackendId === targetId) {
            setSelectedBackendId(null);
          }
          refreshAll();
        },
        (error) => {
          setRemoveError(errorMessage(error));
          reportMutationError(error);
          setRemoving(false);
        },
      );
  };

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-3 border-b border-border bg-background"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <CpuIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="shrink-0 text-sm font-semibold text-foreground">
            <T>Compute</T>
          </h1>
          <span className="shrink-0 text-xs text-muted-foreground @max-[40rem]:sr-only">
            <T context="label before the name of the machine that manages compute">Managed by</T>
          </span>
          {machines.length > 1 ? (
            <div className="min-w-0 max-w-56 [-webkit-app-region:no-drag]">
              <Select
                value={environmentId}
                onValueChange={(next) => {
                  if (next && next !== environmentId)
                    void navigate({
                      to: "/research/env/$environmentId/compute",
                      params: { environmentId: next },
                    });
                }}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  className="max-w-full"
                  aria-label={gt`Managed by ${{ machine: machineLabel }}. Switch environment`}
                >
                  <SelectValue>{machineLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {machines.map((env) => (
                    <SelectItem key={env.environmentId} value={env.environmentId}>
                      {settingsScopeEnvironmentLabel(env, machines)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : (
            <span dir="auto" className="truncate text-xs font-medium text-foreground">
              {machineLabel}
            </span>
          )}
          <div className="hidden shrink-0 @[56rem]:flex">
            <Badge size="sm" variant="secondary">
              {gt`${plural({ count: backends.length }, { one: part`${{ count: backends.length }} backend`, other: part`${{ count: backends.length }} backends` })}`}
            </Badge>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          <Button size="xs" variant="ghost-muted" render={<Link to="/settings/connections" />}>
            <ServerIcon aria-hidden="true" />
            <span className="@max-[48rem]:sr-only">
              <T>Connect another host</T>
            </span>
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={reloading}
            onClick={() => {
              recheckCloudAccounts();
              if (canManageBackends) handleReloadFromFile();
              else refreshAll();
            }}
          >
            <RefreshCwIcon aria-hidden="true" />
            <span className="@max-[36rem]:sr-only">
              <T>Refresh</T>
            </span>
          </Button>
          {canManageBackends ? (
            <Button
              size="xs"
              variant="default"
              disabled={!canChangeSetup}
              onClick={() => setEditorState({ mode: "add" })}
            >
              <PlusIcon aria-hidden="true" />
              <span className="@max-[28rem]:sr-only">
                <T>Add compute</T>
              </span>
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>

      {backendsResource.stale || activityResource.stale ? (
        <ResearchStaleBanner
          status={backendsResource.stale ? backendsResource.status : activityResource.status}
          {...(backendsResource.stale ? { onRetry: refreshAll } : {})}
        />
      ) : null}

      {!backendsResource.data && backendsResource.status !== "ready" ? (
        <ResearchStatePanel
          status={backendsResource.status}
          error={backendsResource.error}
          subject="compute backends"
          onRetry={refreshAll}
        />
      ) : (
        <div className="topbar-scroll-fade scrollbar-gutter-both @container min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="workspace">
            {canReadSetup &&
            setupResource.status !== "ready" &&
            setupResource.status !== "loading" ? (
              <ResearchStatePanel
                status={setupResource.status}
                error={setupResource.error}
                onRetry={refreshAll}
              />
            ) : null}
            {configError ? (
              <Alert variant="warning" controlAlignment="first-line">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle>
                  <T>Compute configuration file has an error</T>
                </AlertTitle>
                <AlertDescription>
                  <p className="m-0 wrap-anywhere font-mono text-xs">{configError}</p>
                  <p className="m-0 text-xs">
                    <T>
                      The last valid backends remain active until the file is fixed and reloaded.
                    </T>
                  </p>
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="xs"
                    variant="warning-outline"
                    disabled={reloading}
                    onClick={canManageBackends ? handleReloadFromFile : refreshAll}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {canManageBackends ? (
                      reloading ? (
                        <T>Reloading…</T>
                      ) : (
                        <T>Reload from file</T>
                      )
                    ) : (
                      <T>Refresh</T>
                    )}
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-5 @[60rem]:flex-row @[60rem]:items-start">
              <div className="flex min-w-0 flex-1 flex-col gap-5">
                <section
                  aria-label={gt`Compute totals`}
                  className="grid grid-cols-1 gap-3 @[30rem]:grid-cols-3"
                >
                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">
                      <T>Running</T>
                    </div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                      {activityResource.data ? formatJobs(activityResource.data.runningJobs) : "-"}
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">
                      <T>Queued</T>
                    </div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                      {activityResource.data ? formatJobs(activityResource.data.queuedJobs) : "-"}
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">
                      <T>GPUs in use</T>
                    </div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">
                      {gpuSummary.allKnown ? (
                        `${gpuSummary.gpusInUse} / ${gpuSummary.gpusTotal}`
                      ) : gpuSummary.gpusTotal === 0 ? (
                        <T>0 GPUs</T>
                      ) : (
                        <T>
                          <Var>{gpuSummary.gpusInUse}</Var> known
                        </T>
                      )}
                    </div>
                    {!gpuSummary.allKnown && gpuSummary.unknownBackends > 0 ? (
                      <div className="mt-0.5 text-2xs text-muted-foreground">
                        {gt`${plural({ count: gpuSummary.unknownBackends }, { one: part`${{ count: gpuSummary.unknownBackends }} backend does not report free GPUs`, other: part`${{ count: gpuSummary.unknownBackends }} backends do not report free GPUs` })}`}
                      </div>
                    ) : null}
                  </div>
                </section>

                <section aria-labelledby="compute-backends-heading" className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <h2
                      id="compute-backends-heading"
                      className="text-sm font-semibold text-foreground"
                    >
                      <T>Backends</T>
                    </h2>
                    <p className="m-0 max-w-[72ch] text-xs leading-relaxed text-muted-foreground">
                      <T>
                        <Var>{machineLabel}</Var> sends jobs to these, so they need no MulAgent
                        install. To run agents and files on a GPU node itself, connect it as another
                        host.
                      </T>
                    </p>
                  </div>

                  {backends.length === 0 ? (
                    <div className="rounded-xl border border-border bg-card">
                      <Empty size="compact">
                        <EmptyMedia variant="icon">
                          <CpuIcon aria-hidden="true" />
                        </EmptyMedia>
                        <EmptyHeader>
                          <EmptyTitle>
                            <T>No compute backends configured on this environment.</T>
                          </EmptyTitle>
                          <EmptyDescription>
                            <T>
                              Use this machine, a remote GPU server, a cluster queue, or a cloud
                              sandbox to run research jobs.
                            </T>
                          </EmptyDescription>
                        </EmptyHeader>
                        {canManageBackends ? (
                          <EmptyContent>
                            <Button
                              size="sm"
                              variant="default"
                              disabled={!canChangeSetup}
                              onClick={() => setEditorState({ mode: "add" })}
                            >
                              <PlusIcon aria-hidden="true" />
                              <T>Add compute</T>
                            </Button>
                          </EmptyContent>
                        ) : null}
                      </Empty>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 @[36rem]:grid-cols-2 @[80rem]:grid-cols-3">
                      {backends.map((backend) => {
                        const existingConfig = configById.get(backend.id);
                        return (
                          <BackendCard
                            key={backend.id}
                            backend={backend}
                            config={existingConfig}
                            selected={selectedBackend?.id === backend.id}
                            onSelect={() => setSelectedBackendId(backend.id)}
                            canManage={canChangeSetup}
                            canEdit={existingConfig !== undefined}
                            onEdit={
                              canReadSetup
                                ? () => {
                                    if (existingConfig) {
                                      setEditorState({ mode: "edit", config: existingConfig });
                                    }
                                  }
                                : undefined
                            }
                            onRemove={() => {
                              setRemoveError(null);
                              setRemoveTarget(backend);
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </section>

                {canManageBackends ? (
                  <CloudAccountsStrip
                    environmentId={environmentId}
                    version={cloudAccountsVersion}
                  />
                ) : null}

                <section aria-labelledby="compute-jobs-heading" className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 id="compute-jobs-heading" className="text-sm font-semibold text-foreground">
                      <T>Jobs</T>
                    </h2>
                    {activityResource.data ? (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {jobs.length < 50 ? formatJobs(jobs.length) : <T>Most recent 50</T>}
                      </span>
                    ) : null}
                  </div>

                  {!activityResource.data ? (
                    <ResearchStatePanel
                      status={
                        activityResource.status === "ready" ? "error" : activityResource.status
                      }
                      error={activityResource.error}
                    />
                  ) : jobs.length === 0 ? (
                    <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                      <T>No active or recent jobs reported by this environment.</T>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-border bg-card p-2">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>
                              <T>Job / Run</T>
                            </TableHead>
                            <TableHead>
                              <T>Backend</T>
                            </TableHead>
                            <TableHead>
                              <T>GPUs</T>
                            </TableHead>
                            <TableHead>
                              <T>State</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Started</T>
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {jobs.map((job) => {
                            const project = projectsResource.byResearchId.get(
                              job.researchProjectId,
                            );
                            return (
                              <TableRow key={job.jobId}>
                                <TableCell>
                                  <div className="text-xs">
                                    {project ? (
                                      <Link
                                        to="/research/env/$environmentId/projects/$projectId/experiments"
                                        params={{ environmentId, projectId: project.projectId }}
                                        className="font-mono font-medium text-foreground hover:underline"
                                      >
                                        {job.runId ?? job.jobId}
                                      </Link>
                                    ) : (
                                      <span className="font-mono text-foreground">
                                        {job.runId ?? job.jobId}
                                      </span>
                                    )}
                                    <div className="text-2xs text-muted-foreground">
                                      {project?.title ?? job.researchProjectId}
                                    </div>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <span className="font-mono text-xs text-muted-foreground">
                                    {backendLabelById.get(job.backendId) ?? job.backendId}
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <span className="font-mono text-xs tabular-nums">
                                    {job.gpus !== undefined ? job.gpus : "-"}
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <Badge size="sm" variant={jobStateBadgeVariant(job.state)}>
                                    {m(JOB_STATE_LABELS[job.state])}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                    {formatShortRelativeAge(job.startedAt, referenceMs) || "-"}
                                  </span>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              </div>

              {selectedBackend ? (
                <aside
                  aria-label={gt`Selected backend details`}
                  className="w-full shrink-0 @[60rem]:sticky @[60rem]:top-6 @[60rem]:w-80"
                >
                  <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <BackendModel backend={selectedBackend} config={selectedBackendConfig} />
                        <h2
                          dir="auto"
                          className="mt-1.5 truncate text-base font-semibold text-foreground"
                        >
                          {selectedBackend.label}
                        </h2>
                      </div>
                      <Badge size="sm" variant={selectedBackend.healthy ? "success" : "error"}>
                        {selectedBackend.healthy ? <T>Healthy</T> : <T>Degraded</T>}
                      </Badge>
                    </div>

                    <dl className="m-0 flex flex-col gap-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="shrink-0 text-muted-foreground">
                          <T>Accelerator</T>
                        </dt>
                        <dd className="m-0 min-w-0 truncate text-right font-mono text-foreground">
                          {selectedBackend.accelerator ?? "-"}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="shrink-0 text-muted-foreground">
                          <T>Capacity</T>
                        </dt>
                        <dd className="m-0 min-w-0 truncate text-right font-mono text-foreground tabular-nums">
                          {selectedBackend.gpusTotal === 0 ? (
                            <T>0 GPUs</T>
                          ) : selectedBackend.gpusFree !== undefined ? (
                            <T>
                              <Var>{selectedBackend.gpusFree}</Var> of{" "}
                              <Var>{selectedBackend.gpusTotal}</Var> free
                            </T>
                          ) : (
                            <T>
                              <Var>{selectedBackend.gpusTotal}</Var> total · free unknown
                            </T>
                          )}
                        </dd>
                      </div>
                      {selectedBackend.nodes !== undefined ? (
                        <div className="flex items-center justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Nodes</T>
                          </dt>
                          <dd className="m-0 font-mono text-foreground tabular-nums">
                            {selectedBackend.nodes}
                          </dd>
                        </div>
                      ) : null}
                      {selectedBackend.maxWallHours !== undefined ? (
                        <div className="flex items-center justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Max wall time</T>
                          </dt>
                          <dd className="m-0 font-mono text-foreground tabular-nums">
                            <T>
                              <Var>{selectedBackend.maxWallHours}</Var>h
                            </T>
                          </dd>
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="shrink-0 text-muted-foreground">
                          <T>Preemptible</T>
                        </dt>
                        <dd className="m-0 text-foreground">
                          {selectedBackend.preemptible ? <T>Yes</T> : <T>No</T>}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2 py-1">
                        <dt className="shrink-0 text-muted-foreground">
                          <T>Configured rate</T>
                        </dt>
                        <dd className="m-0 font-mono text-foreground tabular-nums">
                          ${selectedBackend.usdPerGpuHour.toFixed(2)}/GPU-h
                        </dd>
                      </div>
                      {selectedBackend.queueDepth !== undefined ? (
                        <div className="flex items-center justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Queue depth</T>
                          </dt>
                          <dd className="m-0 font-mono text-foreground tabular-nums">
                            {selectedBackend.queueDepth}
                          </dd>
                        </div>
                      ) : null}
                      {selectedBackendConfig?.host ? (
                        <div className="flex items-start justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>SSH host</T>
                          </dt>
                          <dd className="m-0 min-w-0 wrap-anywhere text-right text-foreground">
                            <SshDestination config={selectedBackendConfig} />
                          </dd>
                        </div>
                      ) : null}
                      {selectedBackendConfig?.sshHostKeyAlias ? (
                        <div className="flex items-start justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Host key alias</T>
                          </dt>
                          <dd
                            dir="ltr"
                            className="m-0 min-w-0 wrap-anywhere text-right font-mono text-foreground"
                          >
                            {selectedBackendConfig.sshHostKeyAlias}
                          </dd>
                        </div>
                      ) : null}
                      {selectedBackendConfig?.cloudProvider ? (
                        <div className="flex items-center justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Provider</T>
                          </dt>
                          <dd className="m-0 font-mono text-foreground">
                            {CLOUD_PROVIDER_LABELS[selectedBackendConfig.cloudProvider]}
                          </dd>
                        </div>
                      ) : null}
                      {selectedBackendConfig ? (
                        <div className="flex items-start justify-between gap-2 py-1">
                          <dt className="shrink-0 text-muted-foreground">
                            <T>Workspace</T>
                          </dt>
                          <dd className="m-0 min-w-0 wrap-anywhere text-right font-mono text-foreground">
                            {selectedBackendConfig.workRoot}
                          </dd>
                        </div>
                      ) : null}
                    </dl>

                    <div className="flex flex-col gap-2 border-t border-border pt-3">
                      <h3 className="text-xs font-medium text-muted-foreground">
                        <T>Jobs on this backend</T>
                      </h3>
                      {!activityResource.data ? null : selectedBackendJobs.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          <T>No jobs listed on this backend.</T>
                        </p>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {selectedBackendJobs.map((job) => (
                            <div
                              key={job.jobId}
                              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-mono text-foreground">
                                  {job.runId ?? job.jobId}
                                </div>
                                {job.gpus !== undefined ? (
                                  <div className="text-2xs text-muted-foreground tabular-nums">
                                    {gt`${plural({ count: job.gpus }, { one: part`${{ count: job.gpus }} GPU`, other: part`${{ count: job.gpus }} GPUs` })}`}
                                  </div>
                                ) : null}
                              </div>
                              <Badge size="sm" variant={jobStateBadgeVariant(job.state)}>
                                {m(JOB_STATE_LABELS[job.state])}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </aside>
              ) : null}
            </div>
          </WorkspacePageContainer>
        </div>
      )}

      <BackendSetupDialog
        open={editorState !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditorState(null);
        }}
        environmentId={environmentId}
        machineLabel={machineLabel}
        initialConfig={editorState?.mode === "edit" ? editorState.config : null}
        existingIds={existingIds}
        onSaved={(_setup, savedId) => {
          setSelectedBackendId(savedId);
          refreshAll();
        }}
        onCloudAccountChange={recheckCloudAccounts}
      />

      <AlertDialog
        open={removeTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !removing) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove compute backend</T>
            </AlertDialogTitle>
            {removeTarget ? (
              <AlertDialogDescription>
                <T>
                  Remove <Var>{removeTarget.label}</Var> (<Var>{removeTarget.id}</Var>) from this
                  environment? Active jobs block removal until they finish.
                </T>
              </AlertDialogDescription>
            ) : null}
            {removeError ? (
              <Alert variant="error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription>{removeError}</AlertDescription>
              </Alert>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={removing} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={removing} onClick={handleConfirmRemove}>
              {removing ? <T>Removing…</T> : <T>Remove backend</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
