import { BranchRecipient } from "./ResearchThreadLinks";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useCanOperateResearch } from "./rpcClient";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BranchId, ResearchProjectId, Run } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderIcon,
  GitCompareArrowsIcon,
  LockIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useState, type FormEvent } from "react";

import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Separator } from "~/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { textDirection } from "~/textDirection";

import { LiveRunMonitor } from "./LiveRunMonitor";
import { BestSoFarChart } from "./BestSoFarChart";
import { latestMetricValueByRun } from "./chart.logic";
import type { BranchWorkspaceExtras, ResearchWorkspaceSnapshot } from "./client";
import { PlanView } from "./PlanView";
import {
  APPROVAL_MODE_LABELS,
  BRANCH_STATUS_LABELS,
  branchStatusBadgeVariant,
  formatMetricCompact,
  INTEGRITY_VERDICT_LABELS,
  runVerdictLabel,
  runVerdictBadgeVariant,
  SCALE_RUNG_LABELS,
} from "./researchPresentation";
import { ResearchStaleBanner, ResearchStatePanel } from "./ResearchResourceState";
import { RunInspector } from "./RunInspector";
import {
  getResearchClient,
  reportMutationError,
  useResearchProjects,
  useResearchSnapshot,
  useResolvedResearchEnvironmentId,
} from "./researchStore";

interface BranchWorkspaceViewProps {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly researchProjectId?: ResearchProjectId;
  readonly branchId: BranchId;
}

type DocView = "results" | "plan";
type MobilePane = "doc" | "agent" | "files";
const RECENT_RUNS = 10;
const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

const ReadOnlySourcePreview = lazy(() => import("~/components/files/ReadOnlySourcePreview"));
const ResearchFileViewer = lazy(() => import("./ResearchFileViewer"));

function revealInspector(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function defaultWorkspaceExtras(branchTitle: string): BranchWorkspaceExtras {
  return {
    docPath: "",
    docUpdatedLabel: "",
    agentPrompt: branchTitle,
    thoughtDurationLabel: "",
    integritySummary: "",
    sessions: [],
    files: [],
    pendingEdit: null,
    agentNotes: [],
  };
}

function BranchWorkspaceBody({
  environmentId,
  snapshot,
  stale,
  branchId,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly stale: boolean;
  readonly branchId: BranchId;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanOperateResearch(environmentId) && !stale;
  const client = getResearchClient();

  const branch = snapshot.branches.find((candidate) => candidate.id === branchId);
  const spec = branch?.spec;
  const killRule = (branch?.killRule ?? spec?.stopRule)?.trim().replace(/\.$/, "");
  const extras =
    snapshot.branchWorkspaces[branchId] ??
    defaultWorkspaceExtras(branch?.title ?? snapshot.project.title);
  const pendingEdit = snapshot.pendingEdits?.[branchId] ?? extras.pendingEdit;
  const telemetry = snapshot.branchLiveTelemetry[branchId];

  const [activeFilePath, setActiveFilePath] = useState(extras.docPath);
  const [openFiles, setOpenFiles] = useState<readonly string[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState(extras.sessions[0]?.id ?? "");
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [inspectedRunId, setInspectedRunId] = useState<Run["id"] | null>(null);
  const [fileActionsTarget, setFileActionsTarget] = useState<HTMLElement | null>(null);
  const [constraintText, setConstraintText] = useState("");
  const [sending, setSending] = useState(false);
  const [resolvingEdit, setResolvingEdit] = useState(false);
  const [mobilePane, setMobilePane] = useState<MobilePane>("doc");
  const selectedSession =
    extras.sessions.find((session) => session.id === selectedSessionId) ?? extras.sessions[0];
  const threadId = selectedSession?.threadId ?? branch?.threadId;
  const thread = useQuietThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
  const diffThreadId = pendingEdit?.threadId ?? branch?.threadId ?? threadId;
  const cwd = selectedSession?.workspace ?? thread?.worktreePath ?? null;
  const isResultsDoc = activeFilePath === extras.docPath;

  const metricValues = latestMetricValueByRun(snapshot.metrics, spec?.metric ?? "");
  const allBranchRuns = snapshot.runs
    .filter((run) => run.branchId === branchId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number);
  const visibleTableRuns = showAllRuns ? allBranchRuns : allBranchRuns.slice(0, RECENT_RUNS);
  const activeFile = extras.files.find((file) => file.path === activeFilePath);
  // A branch with nothing to report yet opens on what it is about to test.
  const [docView, setDocView] = useState<DocView>(() =>
    spec && allBranchRuns.length === 0 ? "plan" : "results",
  );
  const inspectedRun = allBranchRuns.find((run) => run.id === inspectedRunId);
  const latestFinished = allBranchRuns.find((run) => run.endedAt);

  const folders = new Map<string, Array<(typeof extras.files)[number]>>();
  for (const file of extras.files) {
    const key = file.folder || ".";
    const existing = folders.get(key) ?? [];
    existing.push(file);
    folders.set(key, existing);
  }

  const handleSendConstraint = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = constraintText.trim();
    if (!branch?.threadId || !canOperate || !trimmed || sending) return;
    setSending(true);
    void client.postMessage(snapshot.project.id, trimmed, branchId, environmentId).then(
      () => {
        setConstraintText("");
        setSending(false);
      },
      (error) => {
        reportMutationError(error);
        setSending(false);
      },
    );
  };

  const inspectRun = (runId: Run["id"]) => {
    setInspectedRunId(runId);
    setActiveFilePath(extras.docPath);
    setDocView("results");
    setMobilePane("doc");
  };

  const resolveEdit = (action: "keep" | "undo") => {
    if (!canOperate || resolvingEdit || !pendingEdit) return;
    setResolvingEdit(true);
    void client.resolvePendingEdit(snapshot.project.id, branchId, action, environmentId).then(
      () => setResolvingEdit(false),
      (error) => {
        reportMutationError(error);
        setResolvingEdit(false);
      },
    );
  };

  if (!branch) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        <T>No branch found for this research project.</T>
      </div>
    );
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 @[64rem]:hidden">
        <ToggleGroup
          value={[mobilePane]}
          onValueChange={(next) => {
            const first = next[0];
            if (first === "doc" || first === "agent" || first === "files") {
              setMobilePane(first);
            }
          }}
        >
          <Toggle value="doc">
            <T>Results</T>
          </Toggle>
          <Toggle value="agent">
            <T>Agent</T>
          </Toggle>
          <Toggle value="files">
            <T>Sessions & files</T>
          </Toggle>
        </ToggleGroup>
        <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
          {m(BRANCH_STATUS_LABELS[branch.status])}
        </Badge>
      </div>

      <div className="flex min-h-0 flex-1 flex-col @[64rem]:flex-row">
        <nav
          aria-label={gt`Sessions and files`}
          className={cn(
            "min-h-0 shrink-0 overflow-y-auto border-border p-3 text-sm @[64rem]:block @[64rem]:flex-none @[64rem]:w-60 @[64rem]:border-r @[120rem]:w-72",
            mobilePane === "files" ? "flex-1" : "hidden",
          )}
        >
          <div className="flex items-center justify-between px-2 pb-2 text-xs text-muted-foreground">
            <span>
              <T>Branches</T>
            </span>
            <Link
              to="/research/env/$environmentId/projects/$projectId/lineage"
              params={{ environmentId, projectId: snapshot.project.projectId }}
              className="hover:text-foreground"
            >
              <T>Graph</T>
            </Link>
          </div>
          <div className="mb-3 flex flex-col gap-1">
            {snapshot.branches.map((candidate) => (
              <Link
                key={candidate.id}
                to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                params={{
                  environmentId,
                  projectId: snapshot.project.projectId,
                  branchId: candidate.id,
                }}
                className={cn(
                  "flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs",
                  candidate.id === branch.id
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <span className="truncate">
                  {candidate.label} · {candidate.title}
                </span>
                <span className="shrink-0">{m(SCALE_RUNG_LABELS[candidate.rung])}</span>
              </Link>
            ))}
          </div>

          <Separator className="my-2" />

          <div className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground">
            <span>
              <T>Sessions</T>
            </span>
          </div>
          <div className="flex flex-col gap-1">
            {extras.sessions.length > 0 ? (
              extras.sessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => {
                    setSelectedSessionId(session.id);
                    setMobilePane("agent");
                    if (session.workspace !== selectedSession?.workspace) {
                      setOpenFiles([]);
                      setActiveFilePath(extras.docPath);
                    }
                  }}
                  className={cn(
                    "flex flex-col rounded-lg px-2.5 py-2 text-left transition-colors",
                    selectedSessionId === session.id
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2 text-xs font-medium">
                    <span className="truncate text-foreground">{session.title}</span>
                    <span className="shrink-0 text-muted-foreground">{session.ageLabel}</span>
                  </div>
                  <span
                    className={cn(
                      "mt-0.5 text-xs",
                      session.status === "running"
                        ? "text-info-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {session.detail === "toy" ||
                    session.detail === "small" ||
                    session.detail === "target"
                      ? m(SCALE_RUNG_LABELS[session.detail])
                      : session.detail}
                  </span>
                </button>
              ))
            ) : (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                <T>
                  Active rung: <Var>{m(SCALE_RUNG_LABELS[branch.rung])}</Var>
                </T>
              </p>
            )}
          </div>

          <Separator className="my-3" />

          <div className="flex items-center justify-between px-2 py-1 text-xs text-muted-foreground">
            <span>
              <T>Files</T>
            </span>
            <Badge size="sm" variant="outline">
              <T>spec</T>
            </Badge>
          </div>
          {cwd ? (
            <div className="mt-1 flex h-80 min-h-0 flex-col">
              <Suspense
                fallback={
                  <p className="px-2 py-1 text-xs text-muted-foreground">
                    <T>Loading workspace files…</T>
                  </p>
                }
              >
                <FileBrowserPanel
                  environmentId={environmentId}
                  cwd={cwd}
                  projectName={branch.title}
                  selectedPath={isResultsDoc ? null : activeFilePath}
                  selectedPathRevealId={0}
                  workspaceMutationId={snapshot.pendingEdits?.[branchId]?.checkpointId ?? null}
                  onOpenFile={(path) => {
                    setOpenFiles((files) => (files.includes(path) ? files : [...files, path]));
                    setActiveFilePath(path);
                    setMobilePane("doc");
                  }}
                />
              </Suspense>
            </div>
          ) : extras.files.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              <T>Branch workspace is unavailable.</T>
            </p>
          ) : null}
          <div className="mt-1 flex flex-col gap-1 text-xs">
            {[...folders.entries()].map(([folder, files]) => (
              <div key={folder} className="flex flex-col gap-0.5">
                {folder !== "." ? (
                  <div className="flex items-center gap-1.5 px-2 py-1 text-muted-foreground">
                    <FolderIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{folder}</span>
                  </div>
                ) : null}
                {files.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => {
                      setActiveFilePath(file.path);
                      setMobilePane("doc");
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-md py-1.5 pr-2 text-left",
                      folder === "." ? "pl-2" : "pl-6",
                      activeFilePath === file.path
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                  >
                    {file.path.endsWith(".md") ? (
                      <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    ) : (
                      <FileCode2Icon aria-hidden="true" className="size-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{file.name}</span>
                    {file.modified ? (
                      <span className="font-mono text-warning-foreground">M</span>
                    ) : null}
                    {file.locked ? (
                      <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                        <LockIcon aria-hidden="true" className="size-3" />
                        <T>locked</T>
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>

        <div
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col border-border @[64rem]:flex @[64rem]:border-r",
            mobilePane === "doc" ? "flex" : "hidden",
          )}
        >
          {openFiles.length > 0 || extras.files.length > 0 ? (
            <div className="flex items-center gap-1 overflow-x-auto border-b border-border px-3 py-2 text-xs">
              {cwd ? (
                <Button
                  size="xs"
                  variant={isResultsDoc ? "secondary" : "ghost-muted"}
                  onClick={() => setActiveFilePath(extras.docPath)}
                >
                  <T>Results</T>
                </Button>
              ) : null}
              {cwd
                ? openFiles.map((path) => (
                    <div key={path} className="flex shrink-0 items-center">
                      <Button
                        size="xs"
                        variant={activeFilePath === path ? "secondary" : "ghost-muted"}
                        title={path}
                        onClick={() => setActiveFilePath(path)}
                      >
                        {path.split("/").at(-1)}
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Close ${{ path }}`}
                        onClick={() => {
                          setOpenFiles((files) => files.filter((file) => file !== path));
                          if (activeFilePath === path) setActiveFilePath(extras.docPath);
                        }}
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    </div>
                  ))
                : null}
              {extras.files.slice(0, 4).map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setActiveFilePath(file.path)}
                  className={cn(
                    "shrink-0 rounded-md px-2.5 py-1 transition-colors",
                    activeFilePath === file.path
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  {file.name}
                </button>
              ))}
            </div>
          ) : null}

          {isResultsDoc ? (
            <div className="@container min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
              <article className="flex flex-col gap-5 wrap-anywhere">
                <div>
                  {extras.docPath ? (
                    <p className="text-xs text-muted-foreground">
                      {extras.docPath} · {extras.docUpdatedLabel}
                    </p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-semibold text-foreground">
                      <T>
                        Branch <Var>{branch.label}</Var> · <Var>{branch.title}</Var>
                      </T>
                    </h1>
                    <Badge size="sm" variant={branchStatusBadgeVariant(branch.status)}>
                      {m(BRANCH_STATUS_LABELS[branch.status])}
                    </Badge>
                    <div className="ms-auto">
                      <ToggleGroup
                        aria-label={gt`Branch document`}
                        value={[docView]}
                        onValueChange={([next]) => {
                          if (next === "results" || next === "plan") setDocView(next);
                        }}
                      >
                        <Toggle value="results">
                          <T>Results</T>
                        </Toggle>
                        <Toggle value="plan">
                          <T context="an experiment plan">Plan</T>
                        </Toggle>
                      </ToggleGroup>
                    </div>
                  </div>
                  {docView === "results" ? (
                    <p className="mt-2 max-w-[110ch] text-xs leading-relaxed text-muted-foreground">
                      {spec?.editable.length ? (
                        <T>
                          Edits only{" "}
                          <code className="font-mono text-foreground">
                            <Var>{spec?.editable.join(", ")}</Var>
                          </code>
                          .
                        </T>
                      ) : null}{" "}
                      {spec?.lockedEval ? (
                        <T>
                          <code className="font-mono text-foreground">
                            <Var>{spec.lockedEval.path}</Var>
                          </code>{" "}
                          locked at{" "}
                          <code className="font-mono text-foreground">
                            <Var>{spec.lockedEval.commit}</Var>
                          </code>
                          .
                        </T>
                      ) : null}{" "}
                      {spec?.baseline !== undefined ? (
                        <T>
                          Baseline <Var>{formatMetricCompact(spec.baseline, spec.metric)}</Var>.
                        </T>
                      ) : null}{" "}
                      {killRule ? (
                        <T>
                          Kill rule: <Var>{killRule}</Var>.
                        </T>
                      ) : null}
                    </p>
                  ) : null}
                </div>

                {docView === "plan" ? (
                  <PlanView
                    environmentId={environmentId}
                    snapshot={snapshot}
                    branch={branch}
                    stale={stale}
                  />
                ) : (
                  <>
                    {!stale ? (
                      <LiveRunMonitor
                        environmentId={environmentId}
                        snapshot={snapshot}
                        branch={branch}
                        runs={allBranchRuns}
                      />
                    ) : null}

                    <div className="grid grid-cols-1 items-start gap-x-8 gap-y-5 @[60rem]:grid-cols-2">
                      <div className="rounded-xl border border-border bg-card p-3">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-14">
                                <T>Run</T>
                              </TableHead>
                              <TableHead>
                                <T>Change</T>
                              </TableHead>
                              <TableHead className="text-right">{spec?.metric ?? ""}</TableHead>
                              <TableHead className="w-24 text-right">
                                <T>Verdict</T>
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {visibleTableRuns.map((run) => {
                              const metricVal = metricValues.get(run.id);
                              return (
                                <TableRow
                                  key={run.id}
                                  data-state={run.id === inspectedRunId ? "selected" : undefined}
                                  className="cursor-pointer"
                                  onClick={() => inspectRun(run.id)}
                                >
                                  <TableCell>
                                    <span className="font-mono text-muted-foreground tabular-nums">
                                      {run.number}
                                    </span>
                                  </TableCell>
                                  <TableCell className="whitespace-normal">
                                    <button
                                      type="button"
                                      aria-pressed={run.id === inspectedRunId}
                                      dir={textDirection(run.change)}
                                      className="w-full cursor-pointer text-start text-foreground outline-none focus-visible:underline"
                                    >
                                      {run.change}
                                    </button>
                                  </TableCell>
                                  <TableCell className="text-right">
                                    <span className="font-mono tabular-nums">
                                      {formatMetricCompact(metricVal, spec?.metric)}
                                    </span>
                                  </TableCell>
                                  <TableCell className="text-right">
                                    <Badge size="sm" variant={runVerdictBadgeVariant(run.verdict)}>
                                      {runVerdictLabel(run, m)}
                                    </Badge>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                        {allBranchRuns.length > RECENT_RUNS ? (
                          <div className="mt-2 flex justify-end">
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              onClick={() => setShowAllRuns((prev) => !prev)}
                            >
                              {showAllRuns ? (
                                <T>Show recent runs</T>
                              ) : (
                                <T>
                                  Show all <Var>{allBranchRuns.length}</Var> runs
                                </T>
                              )}
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      <section className="flex flex-col gap-2">
                        <h2 className="text-sm font-semibold text-foreground">
                          <T>Best so far</T>
                        </h2>
                        {spec ? (
                          <BestSoFarChart
                            runs={allBranchRuns}
                            metrics={snapshot.metrics}
                            spec={spec}
                            scopeLabel={branch.rung}
                            onInspect={inspectRun}
                          />
                        ) : null}
                      </section>
                    </div>

                    {inspectedRun ? (
                      <div
                        key={inspectedRun.id}
                        ref={revealInspector}
                        className="rounded-xl border border-border bg-card p-4"
                      >
                        <RunInspector
                          environmentId={environmentId}
                          snapshot={snapshot}
                          run={inspectedRun}
                          stale={stale}
                          onClose={() => setInspectedRunId(null)}
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </article>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
                <code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs">
                  {activeFilePath}
                </code>
                {activeFile?.locked || activeFilePath === spec?.lockedEval?.path ? (
                  <Badge size="sm" variant="warning">
                    <T>Locked by frozen spec</T>
                  </Badge>
                ) : null}
                <div ref={setFileActionsTarget} className="flex shrink-0 items-center" />
              </div>
              <Suspense fallback={<FileSurfaceLoading />}>
                {cwd ? (
                  <ResearchFileViewer
                    name={activeFilePath}
                    source={{
                      environmentId,
                      cwd,
                      revision: snapshot.pendingEdits?.[branchId]?.checkpointId ?? "",
                    }}
                    actionsTarget={fileActionsTarget}
                  />
                ) : activeFile?.preview !== undefined ? (
                  <ReadOnlySourcePreview name={activeFilePath} text={activeFile.preview} />
                ) : (
                  <p className="p-6 text-center text-xs text-muted-foreground">
                    <T>Branch workspace is unavailable.</T>
                  </p>
                )}
              </Suspense>
            </div>
          )}
        </div>

        <aside
          aria-label={gt`Branch agent panel`}
          className={cn(
            "min-h-0 shrink-0 flex-col @[64rem]:flex @[64rem]:flex-none @[64rem]:w-88 @[120rem]:w-112",
            mobilePane === "agent" ? "flex flex-1" : "hidden",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-2.5 text-sm font-medium text-foreground">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                branch.status === "running" ? "bg-info" : "bg-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {selectedSession?.title ?? branch.title}
            </span>
            {selectedSession?.threadId && selectedSession.threadId !== branch.threadId ? (
              <Link
                className="text-xs underline underline-offset-4"
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: selectedSession.threadId }}
              >
                <T>Open in chat</T>
              </Link>
            ) : null}
            <span className="w-full wrap-anywhere pl-4 font-mono text-xs text-muted-foreground">
              {branch.gitBranch ?? branch.label}
            </span>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-xs leading-relaxed">
            <div className="rounded-xl bg-secondary p-3 text-secondary-foreground">
              {extras.agentPrompt}
            </div>

            {extras.thoughtDurationLabel ? (
              <p className="text-muted-foreground">
                <T>
                  Thought for <Var>{extras.thoughtDurationLabel}</Var>
                </T>
              </p>
            ) : null}

            <div className="flex flex-col gap-2 text-muted-foreground">
              {allBranchRuns.slice(0, 3).map((run) => {
                const value = metricValues.get(run.id);
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => inspectRun(run.id)}
                    className="flex cursor-pointer items-baseline justify-between gap-2 text-start hover:text-foreground"
                  >
                    <span className="min-w-0 truncate">
                      <T>
                        Run <Var>{run.number}</Var> · <Var>{run.change}</Var>
                      </T>
                    </span>
                    <span
                      className={cn(
                        "shrink-0 font-mono tabular-nums",
                        run.verdict === "keep"
                          ? "text-success-foreground"
                          : run.verdict === "crash"
                            ? "text-destructive-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {runVerdictLabel(run, m)}{" "}
                      {value !== undefined ? formatMetricCompact(value, spec?.metric) : ""}
                    </span>
                  </button>
                );
              })}

              <div className="flex items-center gap-2">
                <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <code className="truncate font-mono text-foreground">{spec?.command}</code>
              </div>
            </div>

            {latestFinished ? (
              <p className="text-muted-foreground">
                <T>
                  Run <Var>{latestFinished.number}</Var> integrity:{" "}
                  <Var>{m(INTEGRITY_VERDICT_LABELS[latestFinished.integrity])}</Var>
                </T>
              </p>
            ) : extras.integritySummary ? (
              <p className="text-muted-foreground">{extras.integritySummary}</p>
            ) : null}

            {extras.agentNotes.map((note, idx) => (
              <div
                key={`${branchId}-note-${note}-${idx === 0 ? "first" : "next"}`}
                className="text-foreground"
              >
                {note}
              </div>
            ))}
          </div>

          {pendingEdit ? (
            <div className="mx-3 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
              {pendingEdit.summary ? (
                <p
                  dir={textDirection(pendingEdit.summary)}
                  className="w-full wrap-anywhere text-foreground"
                >
                  {pendingEdit.summary}
                </p>
              ) : null}
              <span>
                {gt`${plural({ count: pendingEdit.filesChanged }, { one: part`${{ count: pendingEdit.filesChanged }} file changed`, other: part`${{ count: pendingEdit.filesChanged }} files changed` })}`}
              </span>
              <span className="font-mono text-diff-addition-foreground tabular-nums">
                +{pendingEdit.additions}
              </span>
              <span className="font-mono text-diff-deletion-foreground tabular-nums">
                -{pendingEdit.deletions}
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                {diffThreadId ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId: diffThreadId }}
                        onClick={() => {
                          const target = scopeThreadRef(environmentId, diffThreadId);
                          // A pending edit is what the thread's newest checkpoint changed.
                          useDiffPanelStore.getState().selectLatestTurn(target);
                          useRightPanelStore.getState().open(target, "diff");
                        }}
                      />
                    }
                  >
                    <GitCompareArrowsIcon aria-hidden="true" />
                    <T>Review changes</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={!canOperate || resolvingEdit}
                  onClick={() => resolveEdit("undo")}
                >
                  <T>Undo</T>
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  disabled={!canOperate || resolvingEdit}
                  onClick={() => resolveEdit("keep")}
                >
                  <T>Keep</T>
                </Button>
              </div>
            </div>
          ) : null}

          <BranchRecipient
            environmentId={environmentId}
            projectId={snapshot.project.projectId}
            branch={branch}
          />
          {branch.threadId && (
            <form onSubmit={handleSendConstraint} className="p-3 pt-1">
              <Label htmlFor="branch-constraint-input" className="sr-only">
                <T>Add a constraint</T>
              </Label>
              <div className="rounded-xl border border-border bg-card p-2.5 text-sm text-foreground focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
                <Textarea
                  id="branch-constraint-input"
                  unstyled
                  rows={2}
                  value={constraintText}
                  disabled={!canOperate || sending}
                  onChange={(event) => setConstraintText(event.target.value)}
                  placeholder={gt`Add a constraint, or let the loop continue`}
                />
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{m(APPROVAL_MODE_LABELS[snapshot.project.approvalMode])}</span>
                  {telemetry?.totalBudgetRuns !== undefined ? (
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                      <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                      <T>
                        run <Var>{telemetry.runIndex}</Var> of{" "}
                        <Var>{telemetry.totalBudgetRuns}</Var> · <Var>{telemetry.elapsedLabel}</Var>
                      </T>
                    </span>
                  ) : null}
                  <Button
                    type="submit"
                    size="icon-xs"
                    variant="secondary"
                    aria-label={gt`Send constraint`}
                    className="ml-auto"
                    disabled={!canOperate || sending || constraintText.trim().length === 0}
                  >
                    <ArrowUpIcon aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </form>
          )}
        </aside>
      </div>
    </div>
  );
}

export function BranchWorkspaceView({
  environmentId: explicitEnvId,
  projectId,
  researchProjectId,
  branchId,
}: BranchWorkspaceViewProps) {
  const environmentId = useResolvedResearchEnvironmentId(explicitEnvId);
  const projectsResource = useResearchProjects(environmentId);
  const resolvedResearchId =
    researchProjectId ??
    (projectId ? projectsResource.byT3ProjectId.get(projectId)?.id : null) ??
    null;
  const resource = useResearchSnapshot(environmentId, resolvedResearchId);

  if (!environmentId) {
    return <ResearchStatePanel status="disconnected" subject="branch workspace" />;
  }

  if (!resolvedResearchId && projectsResource.status !== "ready") {
    return (
      <ResearchStatePanel
        status={projectsResource.status}
        error={projectsResource.error}
        subject="branch workspace"
      />
    );
  }

  if (!resource.data) {
    return (
      <ResearchStatePanel
        status={resource.status === "ready" ? "missing" : resource.status}
        error={resource.error}
        subject="branch workspace"
      />
    );
  }

  // A branch opened right after it is created can come before the snapshot that lists it.
  const known = resource.data.branches.some((branch) => branch.id === branchId);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {resource.stale ? <ResearchStaleBanner status={resource.status} /> : null}
      <BranchWorkspaceBody
        key={JSON.stringify([environmentId, resource.data.project.id, branchId, known])}
        environmentId={environmentId}
        snapshot={resource.data}
        stale={resource.stale}
        branchId={branchId}
      />
    </div>
  );
}
