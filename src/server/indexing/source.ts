import "server-only";

import type { RateLimitSnapshot } from "@/server/github-api/errors";

/*
 * The indexing engine reads a repository only through this interface, so it
 * runs unchanged against GitHub (github-source.ts) and against in-memory
 * fakes in tests. Implementations throw GitHubRateLimitError for rate limits
 * and GitHubApiError for other HTTP failures (see github-api/errors.ts).
 */

export type RepositoryMetadata = {
  githubRepoId: number;
  ownerLogin: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  visibility: "public" | "private" | "internal";
  archived: boolean;
  /** Null only for repositories GitHub reports without one. */
  defaultBranch: string | null;
  description: string | null;
  primaryLanguage: string | null;
  sizeKb: number | null;
  topics: string[];
  pushedAt: Date | null;
};

export type BranchHead = { commitSha: string; treeSha: string };

export type TreeEntry = {
  /** Path relative to the tree that was listed. */
  path: string;
  /** Git file mode: 100644, 100755, 120000 (symlink), 160000 (submodule), 040000. */
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  /** Blob size in bytes; absent for trees and submodules. */
  size?: number;
};

export type TreeListing = { entries: TreeEntry[]; truncated: boolean };

export type SourceStats = {
  /** HTTP requests made through this source, including retries. */
  requests: number;
  /** Rate-limit headers from the most recent response. */
  rateLimit: RateLimitSnapshot | null;
};

export interface RepositorySource {
  getRepository(): Promise<RepositoryMetadata>;
  /** Head of a branch, or null when the branch does not exist (e.g. an empty repository). */
  getBranchHead(branch: string): Promise<BranchHead | null>;
  getTree(treeSha: string, options: { recursive: boolean }): Promise<TreeListing>;
  /** Raw bytes of a blob. */
  getBlob(blobSha: string): Promise<Uint8Array>;
  stats(): SourceStats;
}
