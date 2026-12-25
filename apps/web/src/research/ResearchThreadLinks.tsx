import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResearchBranch } from "@t3tools/contracts/research";
import { Link } from "@tanstack/react-router";
import { T, useMessages, Var } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import { useQuietThreadShell } from "~/state/entities";
import { BRANCH_STATUS_LABELS } from "./researchPresentation";

type ProjectLocation = { environmentId: EnvironmentId; projectId: ProjectId };

export function ProjectThreadsLink({ environmentId, projectId }: ProjectLocation) {
  return (
    <Link
      className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
      to="/research/env/$environmentId/projects/$projectId/threads"
      params={{ environmentId, projectId }}
    >
      <MessageSquareTextIcon aria-hidden="true" className="size-3.5" />
      <T>Project threads</T>
    </Link>
  );
}

export function BranchRecipient({
  environmentId,
  projectId,
  branch,
}: ProjectLocation & { branch: ResearchBranch }) {
  const m = useMessages();
  const threadId = branch.threadId;
  const thread = useQuietThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
      {threadId ? (
        <>
          <span>
            <T>
              Send to <Var>{thread?.title || threadId}</Var>
            </T>
          </span>
          <Link
            className="font-medium underline underline-offset-4"
            to="/$environmentId/$threadId"
            params={{ environmentId, threadId }}
          >
            <T>Open in chat</T>
          </Link>
        </>
      ) : (
        <>
          <span>{m(BRANCH_STATUS_LABELS[branch.status])}</span>
          <span>
            <T>No linked thread.</T>
          </span>
          <ProjectThreadsLink environmentId={environmentId} projectId={projectId} />
        </>
      )}
    </div>
  );
}
