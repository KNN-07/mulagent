import { isHostPath } from "@t3tools/shared/path";

export interface ResearchFilesSearch {
  readonly file?: string | undefined;
}

/** A shared link may only open files of its project, so it cannot name one elsewhere on the host. */
export function researchFilesSearch({ file }: Record<string, unknown>): ResearchFilesSearch {
  if (typeof file !== "string" || file.trim() === "") return { file: undefined };
  const leavesProject =
    isHostPath(file) ||
    // Windows also resolves `\name` from the drive's root and `C:name` from that drive's folder.
    /^(?:\\|[a-zA-Z]:)/.test(file) ||
    file.includes("\0") ||
    file.split(/[\\/]/).includes("..");
  return { file: leavesProject ? undefined : file };
}
