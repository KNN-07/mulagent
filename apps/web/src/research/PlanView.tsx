import { formatGpuHours } from "@t3tools/client-runtime/state/research";
import {
  canReviseResearchPlan,
  researchPlanRisk,
} from "@t3tools/client-runtime/state/research-plan";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExperimentSpec, ResearchBranch } from "@t3tools/contracts/research";
import { isWebUrl } from "@t3tools/shared/url";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, Var } from "gt-react";
import { GitBranchPlusIcon, LockIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { textDirection } from "~/textDirection";

import type { ResearchWorkspaceSnapshot } from "./client";
import { HashValue } from "./HashValue";
import { formatMetricCompact } from "./researchPresentation";
import { RevisePlanDialog } from "./RevisePlanDialog";
import { useCanOperateResearch } from "./rpcClient";

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="grid gap-x-8 gap-y-2 border-t border-border/60 py-4 @[44rem]:grid-cols-[11rem_minmax(0,1fr)]">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

function Prose({ children }: { readonly children: string }) {
  return (
    <p
      dir={textDirection(children)}
      className="max-w-[75ch] text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground"
    >
      {children}
    </p>
  );
}

function Facts({ children }: { readonly children: ReactNode }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 gap-y-3 @[30rem]:grid-cols-2 @[60rem]:grid-cols-3">
      {children}
    </dl>
  );
}

function Fact({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-xs wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

function Missing() {
  return (
    <span className="text-muted-foreground">
      <T>Not specified</T>
    </span>
  );
}

function Mono({ children }: { readonly children: ReactNode }) {
  return (
    <code dir="ltr" className="font-mono">
      {children}
    </code>
  );
}

function PriorWork({
  spec,
  papers,
}: {
  readonly spec: ExperimentSpec;
  readonly papers: ResearchWorkspaceSnapshot["literature"];
}) {
  if (!spec.priorWork?.length)
    return (
      <p className="text-xs text-muted-foreground">
        <T>No prior work was compared for this plan.</T>
      </p>
    );
  return (
    <ol className="flex flex-col gap-3">
      {spec.priorWork.map(({ paperId, difference }) => {
        const paper = papers?.find((candidate) => candidate.id === paperId);
        const title = paper?.title || paperId;
        return (
          <li key={paperId} className="flex min-w-0 flex-col gap-0.5">
            <p dir={textDirection(title)} className="text-xs font-medium wrap-anywhere">
              {paper?.url && isWebUrl(paper.url) ? (
                <a
                  href={paper.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
                >
                  {title}
                </a>
              ) : (
                title
              )}
              {paper?.year ? (
                <span className="font-normal text-muted-foreground"> ({paper.year})</span>
              ) : null}
            </p>
            <p
              dir={textDirection(difference)}
              className="max-w-[75ch] text-xs leading-relaxed wrap-anywhere text-muted-foreground"
            >
              {difference}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function PlanDocument({
  snapshot,
  branch,
  spec,
}: {
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly spec: ExperimentSpec;
}) {
  const gt = useGT();
  const risk = researchPlanRisk(snapshot.stageArtifacts, spec);
  const stopRule = branch.killRule ?? spec.stopRule;
  const { gpus, hours, nodes, gpuMemGb, cpus, memGb } = spec.resources;
  const uncapped = snapshot.project.uncappedCompute === true;
  const spent =
    branch.budgetGpuHours > 0
      ? Math.min(100, Math.round((branch.spentGpuHours / branch.budgetGpuHours) * 100))
      : 0;
  return (
    <>
      <Section title={<T>Hypothesis</T>}>
        {spec.hypothesis ? <Prose>{spec.hypothesis}</Prose> : <Missing />}
        {risk ? (
          <div>
            <h4 className="text-2xs text-muted-foreground">
              <T>Main risk</T>
            </h4>
            <Prose>{risk}</Prose>
          </div>
        ) : null}
      </Section>

      <Section title={<T>Success criterion</T>}>
        <Facts>
          <Fact label={<T>Primary metric</T>}>
            <span className="flex flex-wrap items-center gap-1.5">
              <Mono>{spec.metric}</Mono>
              <Badge size="sm" variant="outline">
                {spec.higherIsBetter ? <T>higher is better</T> : <T>lower is better</T>}
              </Badge>
            </span>
          </Fact>
          <Fact label={<T>Planned baseline</T>}>
            <Mono>{formatMetricCompact(spec.baseline, spec.metric)}</Mono>
          </Fact>
          <Fact label={<T>Stop rule</T>}>
            {stopRule ? <span dir={textDirection(stopRule)}>{stopRule}</span> : <Missing />}
          </Fact>
        </Facts>
      </Section>

      <Section title={<T>Evaluation protocol</T>}>
        {spec.baselineProtocol ? (
          <div>
            <h4 className="text-2xs text-muted-foreground">
              <T>Baseline protocol</T>
            </h4>
            <Prose>{spec.baselineProtocol}</Prose>
          </div>
        ) : null}
        <Facts>
          {!spec.baselineProtocol ? (
            <Fact label={<T>Baseline protocol</T>}>
              <Missing />
            </Fact>
          ) : null}
          <Fact label={<T>Evaluation split</T>}>
            {spec.splitId ? <Mono>{spec.splitId}</Mono> : <Missing />}
          </Fact>
          {spec.splitHash ? (
            <Fact label={<T>Split hash</T>}>
              <HashValue value={spec.splitHash} />
            </Fact>
          ) : null}
          <Fact label={<T>Planned seeds</T>}>
            {spec.seeds.length ? <Mono>{spec.seeds.join(", ")}</Mono> : <Missing />}
          </Fact>
          <Fact label={<T>Locked evaluation file</T>}>
            {spec.lockedEval ? <Mono>{spec.lockedEval.path}</Mono> : <Missing />}
          </Fact>
          {spec.lockedEval ? (
            <Fact label={<T>Evaluation commit</T>}>
              <HashValue value={spec.lockedEval.commit} />
            </Fact>
          ) : null}
        </Facts>
        <dl className="flex flex-col gap-3">
          <Fact label={<T>Files the agent may edit</T>}>
            {spec.editable.length ? (
              <ul className="flex flex-col gap-0.5">
                {spec.editable.map((path) => (
                  <li key={path}>
                    <Mono>{path}</Mono>
                  </li>
                ))}
              </ul>
            ) : (
              <Missing />
            )}
          </Fact>
          <Fact label={<T>Command</T>}>
            <Mono>{spec.command}</Mono>
          </Fact>
        </dl>
      </Section>

      <Section title={<T>Compute and budget</T>}>
        <Facts>
          <Fact label={<T>Requested per run</T>}>
            <span className="tabular-nums">
              {gt`${plural({ count: gpus }, { one: part`${{ count: gpus }} GPU`, other: part`${{ count: gpus }} GPUs` })} for ${{ hours: formatGpuHours(hours) }} h`}
            </span>
          </Fact>
          {nodes && nodes > 1 ? (
            <Fact label={<T>Nodes</T>}>
              <span className="tabular-nums">{nodes}</span>
            </Fact>
          ) : null}
          {gpuMemGb || cpus || memGb ? (
            <Fact label={<T>Minimum hardware</T>}>
              <span dir="ltr" className="tabular-nums">
                {[
                  gpuMemGb ? `${gpuMemGb} GB VRAM` : null,
                  cpus ? `${cpus} CPU` : null,
                  memGb ? `${memGb} GB RAM` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Fact>
          ) : null}
          <Fact label={<T>Branch budget</T>}>
            <span className="tabular-nums">
              {uncapped ? (
                <T>
                  <Var>{formatGpuHours(branch.spentGpuHours)}</Var> GPU-h spent, uncapped
                </T>
              ) : (
                <T>
                  <Var>{formatGpuHours(branch.spentGpuHours)}</Var> of{" "}
                  <Var>{formatGpuHours(branch.budgetGpuHours)}</Var> GPU-h spent
                </T>
              )}
            </span>
            {!uncapped ? (
              <span
                aria-hidden="true"
                className="mt-1.5 block h-1 max-w-48 overflow-hidden rounded-full bg-secondary"
              >
                <span
                  className={
                    spent >= 90
                      ? "block h-full rounded-full bg-warning"
                      : "block h-full rounded-full bg-info"
                  }
                  style={{ width: `${spent}%` }}
                />
              </span>
            ) : null}
          </Fact>
        </Facts>
      </Section>

      <Section title={<T>Prior work</T>}>
        <PriorWork spec={spec} papers={snapshot.literature} />
      </Section>
    </>
  );
}

/** A branch's experiment plan as a document. A frozen plan is changed only by revising a copy. */
export function PlanView({
  environmentId,
  snapshot,
  branch,
  stale,
  heading,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: ResearchWorkspaceSnapshot;
  readonly branch: ResearchBranch;
  readonly stale: boolean;
  /** Names the branch where the page around the plan does not. */
  readonly heading?: ReactNode;
}) {
  const gt = useGT();
  const canOperate = useCanOperateResearch(environmentId) && !stale;
  const [revising, setRevising] = useState(false);
  const { spec } = branch;
  const frozen = spec?.frozenAt !== undefined;
  const revisable = canReviseResearchPlan(branch);
  const parent = snapshot.branches.find((candidate) => candidate.id === branch.parentBranchId);

  return (
    <article aria-label={gt`Research plan`} className="@container flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          {heading}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
            <Badge size="sm" variant={frozen ? "success" : "outline"}>
              {frozen ? (
                <>
                  <LockIcon aria-hidden="true" />
                  <T context="status of an experiment plan">Frozen</T>
                </>
              ) : spec ? (
                <T context="status of an experiment plan">Draft</T>
              ) : (
                <T context="status of an experiment plan">Planned</T>
              )}
            </Badge>
            {spec?.specHash ? (
              <span className="w-28 min-w-0">
                <HashValue value={spec.specHash} />
              </span>
            ) : null}
            {parent ? (
              <span className="min-w-0 wrap-anywhere">
                <T>
                  Derived from{" "}
                  <Var>
                    <Link
                      to="/research/env/$environmentId/projects/$projectId/branches/$branchId"
                      params={{
                        environmentId,
                        projectId: snapshot.project.projectId,
                        branchId: parent.id,
                      }}
                      className="text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
                    >
                      <bdi>{parent.label}</bdi> · <bdi>{parent.title}</bdi>
                    </Link>
                  </Var>
                </T>
              </span>
            ) : null}
          </div>
        </div>
        {spec ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!canOperate || !revisable}
            onClick={() => setRevising(true)}
          >
            <GitBranchPlusIcon aria-hidden="true" />
            <T>Revise as new experiment</T>
          </Button>
        ) : null}
      </header>

      {spec ? (
        <PlanDocument snapshot={snapshot} branch={branch} spec={spec} />
      ) : (
        <p className="border-t border-border/60 py-4 text-xs text-muted-foreground">
          {branch.kind === "lean" ? (
            <T>A Lean branch proves an approved statement, so it has no experiment plan.</T>
          ) : (
            <T>The plan appears here once the planner writes it.</T>
          )}
        </p>
      )}

      {spec && revisable ? (
        <RevisePlanDialog
          open={revising}
          onOpenChange={setRevising}
          environmentId={environmentId}
          project={snapshot.project}
          branch={branch}
          spec={spec}
          canOperate={canOperate}
        />
      ) : null}
    </article>
  );
}
