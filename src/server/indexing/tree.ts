import "server-only";

import type { RepositorySource, TreeEntry } from "@/server/indexing/source";

/** A regular file in the tree, with its path from the repository root. */
export type TreeFile = { path: string; blobSha: string; sizeBytes: number };

export type TreeWalk = {
  files: TreeFile[];
  /** True when GitHub truncated a listing and the walk had to split it. */
  truncated: boolean;
  /** Tree requests made. */
  requests: number;
};

/** GitHub truncates recursive listings above 100,000 entries or 7 MB. */
export const MAX_TREE_REQUESTS = 2_000;

export class TreeTooLargeError extends Error {
  constructor() {
    super(`Repository tree needs more than ${MAX_TREE_REQUESTS} listing requests`);
    this.name = "TreeTooLargeError";
  }
}

/** Regular files only: symlinks (120000) and submodules (160000) are not content. */
const isRegularFile = (entry: TreeEntry) =>
  entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");

/**
 * Lists every regular file under a root tree. One recursive request covers
 * most repositories. When GitHub truncates it, the tree is listed one level
 * at a time and each subtree is tried recursively again, so huge
 * repositories are paged through subtree by subtree. Directories the policy
 * excludes (node_modules, vendor, ...) are not descended into at all.
 */
export async function walkTree(
  source: RepositorySource,
  rootTreeSha: string,
  isExcludedDirectory: (name: string) => boolean,
): Promise<TreeWalk> {
  const files: TreeFile[] = [];
  let truncated = false;
  let requests = 0;

  const list = async (sha: string, recursive: boolean) => {
    if (requests >= MAX_TREE_REQUESTS) throw new TreeTooLargeError();
    requests++;
    return source.getTree(sha, { recursive });
  };

  const addFile = (entry: TreeEntry, prefix: string) => {
    if (!isRegularFile(entry)) return;
    files.push({
      path: prefix + entry.path,
      blobSha: entry.sha,
      sizeBytes: entry.size ?? 0,
    });
  };

  const walk = async (sha: string, prefix: string): Promise<void> => {
    const full = await list(sha, true);
    if (!full.truncated) {
      for (const entry of full.entries) addFile(entry, prefix);
      return;
    }
    truncated = true;
    const level = await list(sha, false);
    for (const entry of level.entries) {
      if (entry.type === "tree") {
        if (!isExcludedDirectory(entry.path))
          await walk(entry.sha, `${prefix}${entry.path}/`);
      } else {
        addFile(entry, prefix);
      }
    }
  };

  await walk(rootTreeSha, "");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, truncated, requests };
}
