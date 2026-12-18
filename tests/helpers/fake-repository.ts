import { createHash } from "node:crypto";

import {
  GitHubApiError,
  GitHubRateLimitError,
  type RateLimitSnapshot,
} from "@/server/github-api/errors";
import type {
  RepositoryMetadata,
  RepositorySource,
  TreeEntry,
  TreeListing,
} from "@/server/indexing/source";

/** Git's blob SHA-1, so fixtures behave like real trees. */
export function gitBlobSha(content: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${content.byteLength}\0`)
    .update(content)
    .digest("hex");
}

type FileSpec = { content: Uint8Array; mode?: string };

/**
 * An in-memory GitHub repository implementing RepositorySource. Files are
 * edited with set/remove and published with commit(); blobs are stored by
 * SHA, so old commits stay readable like on GitHub. Every call is counted,
 * and failures can be injected per method.
 */
export class FakeRepository {
  metadata: RepositoryMetadata;
  private files = new Map<string, FileSpec>();
  private blobs = new Map<string, Uint8Array>();
  private trees = new Map<string, TreeEntry[]>();
  private headCommit: { commitSha: string; treeSha: string } | null = null;
  private commitCount = 0;
  /** Subtree listings larger than this many entries come back truncated. */
  truncateAbove = Number.POSITIVE_INFINITY;
  calls = { repository: 0, branch: 0, tree: 0, blob: 0 };
  blobsFetched: string[] = [];
  /** Return a value to replace the call with a failure, or undefined to proceed. */
  failBlob: ((sha: string, call: number) => Error | undefined) | null = null;
  failTree: ((call: number) => Error | undefined) | null = null;
  rateLimit: RateLimitSnapshot | null = null;

  constructor(overrides: Partial<RepositoryMetadata> = {}) {
    this.metadata = {
      githubRepoId: 4242,
      ownerLogin: "octo-org",
      name: "api",
      fullName: "octo-org/api",
      htmlUrl: "https://github.com/octo-org/api",
      visibility: "public",
      archived: false,
      defaultBranch: "main",
      description: "Example API",
      primaryLanguage: "TypeScript",
      sizeKb: 120,
      topics: ["api"],
      pushedAt: new Date("2026-12-01T00:00:00Z"),
      ...overrides,
    };
  }

  set(path: string, content: string | Uint8Array, mode = "100644"): this {
    const bytes =
      typeof content === "string" ? new TextEncoder().encode(content) : content;
    this.files.set(path, { content: bytes, mode });
    return this;
  }

  remove(path: string): this {
    this.files.delete(path);
    return this;
  }

  /** Publishes the working files as the new head of the default branch. */
  commit(): { commitSha: string; treeSha: string } {
    const root = this.buildTree("");
    this.commitCount++;
    const commitSha = createHash("sha1")
      .update(`commit ${this.commitCount} ${root}`)
      .digest("hex");
    this.headCommit = { commitSha, treeSha: root };
    return this.headCommit;
  }

  get head() {
    return this.headCommit;
  }

  private buildTree(prefix: string): string {
    const entries: TreeEntry[] = [];
    const subdirs = new Set<string>();
    for (const [path, spec] of this.files) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        const sha = spec.mode === "160000" ? "c".repeat(40) : gitBlobSha(spec.content);
        if (spec.mode !== "160000") this.blobs.set(sha, spec.content);
        entries.push({
          path: rest,
          mode: spec.mode ?? "100644",
          type: spec.mode === "160000" ? "commit" : "blob",
          sha,
          ...(spec.mode === "160000" ? {} : { size: spec.content.byteLength }),
        });
      } else {
        subdirs.add(rest.slice(0, slash));
      }
    }
    for (const dir of subdirs) {
      entries.push({
        path: dir,
        mode: "040000",
        type: "tree",
        sha: this.buildTree(`${prefix}${dir}/`),
      });
    }
    entries.sort((a, b) => (a.path < b.path ? -1 : 1));
    const sha = createHash("sha1").update(JSON.stringify(entries)).digest("hex");
    this.trees.set(sha, entries);
    return sha;
  }

  private listRecursive(sha: string, prefix: string): TreeEntry[] {
    const out: TreeEntry[] = [];
    for (const entry of this.trees.get(sha) ?? []) {
      out.push({ ...entry, path: prefix + entry.path });
      if (entry.type === "tree")
        out.push(...this.listRecursive(entry.sha, `${prefix}${entry.path}/`));
    }
    return out;
  }

  /** A RepositorySource for one engine step (fresh request counter, like a real client). */
  source(): RepositorySource {
    let requests = 0;
    return {
      getRepository: async () => {
        requests++;
        this.calls.repository++;
        return { ...this.metadata };
      },
      getBranchHead: async () => {
        requests++;
        this.calls.branch++;
        return this.headCommit;
      },
      getTree: async (treeSha, options): Promise<TreeListing> => {
        requests++;
        this.calls.tree++;
        const failure = this.failTree?.(this.calls.tree);
        if (failure) throw failure;
        if (!this.trees.has(treeSha)) throw new GitHubApiError(404, "Not Found", null);
        if (!options.recursive)
          return { entries: [...this.trees.get(treeSha)!], truncated: false };
        const all = this.listRecursive(treeSha, "");
        return all.length > this.truncateAbove
          ? { entries: all.slice(0, this.truncateAbove), truncated: true }
          : { entries: all, truncated: false };
      },
      getBlob: async (blobSha) => {
        requests++;
        this.calls.blob++;
        const failure = this.failBlob?.(blobSha, this.calls.blob);
        if (failure) throw failure;
        const blob = this.blobs.get(blobSha);
        if (!blob) throw new GitHubApiError(404, "Not Found", null);
        this.blobsFetched.push(blobSha);
        return blob;
      },
      stats: () => ({ requests, rateLimit: this.rateLimit }),
    };
  }
}

export function rateLimitError(resetInSeconds = 60): GitHubRateLimitError {
  const resetAt = new Date(Date.now() + resetInSeconds * 1000);
  return new GitHubRateLimitError({
    kind: "primary",
    retryAfterSeconds: resetInSeconds,
    resetAt,
    rateLimit: { limit: 5000, remaining: 0, used: 5000, resetAt, resource: "core" },
  });
}
