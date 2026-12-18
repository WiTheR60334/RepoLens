import "server-only";

import type { GitHubClient } from "@/server/github-api/client";
import {
  GitHubApiError,
  readRateLimit,
  toGitHubError,
  type RateLimitSnapshot,
} from "@/server/github-api/errors";
import { toGitHubId } from "@/server/github-api/ids";
import { createInstallationClient } from "@/server/github-app/clients";
import type { GitHubAppConfig } from "@/server/github-app/config";
import type {
  BranchHead,
  RepositoryMetadata,
  RepositorySource,
  TreeListing,
} from "@/server/indexing/source";

type RepositoryResponse = {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  owner: { login: string };
  private: boolean;
  visibility?: string;
  archived?: boolean;
  default_branch?: string | null;
  description?: string | null;
  language?: string | null;
  size?: number | null;
  topics?: string[];
  pushed_at?: string | null;
};

function visibilityOf(repo: RepositoryResponse): RepositoryMetadata["visibility"] {
  if (
    repo.visibility === "public" ||
    repo.visibility === "private" ||
    repo.visibility === "internal"
  ) {
    return repo.visibility;
  }
  return repo.private ? "private" : "public";
}

export function repositoryMetadataFromGitHub(
  repo: RepositoryResponse,
): RepositoryMetadata {
  return {
    githubRepoId: toGitHubId(repo.id),
    ownerLogin: repo.owner.login,
    name: repo.name,
    fullName: repo.full_name,
    htmlUrl: repo.html_url,
    visibility: visibilityOf(repo),
    archived: repo.archived ?? false,
    defaultBranch: repo.default_branch ?? null,
    description: repo.description ?? null,
    primaryLanguage: repo.language ?? null,
    sizeKb: typeof repo.size === "number" ? repo.size : null,
    topics: repo.topics ?? [],
    pushedAt: repo.pushed_at ? new Date(repo.pushed_at) : null,
  };
}

/**
 * Reads one repository through an Octokit client. Requests are counted and
 * the latest rate-limit headers kept, so the engine can pause before the
 * installation's hourly budget runs out. Blobs are fetched by SHA, so a push
 * during a run cannot change what the run sees.
 */
export function createGitHubRepositorySource(
  client: GitHubClient,
  repository: { githubRepoId: number; ownerLogin: string; name: string },
): RepositorySource {
  let requests = 0;
  let rateLimit: RateLimitSnapshot | null = null;
  let owner = repository.ownerLogin;
  let repo = repository.name;

  client.hook.wrap("request", async (request, options) => {
    requests++;
    try {
      const response = await request(options);
      rateLimit = readRateLimit(response.headers) ?? rateLimit;
      return response;
    } catch (error) {
      const headers = (error as { response?: { headers?: Record<string, string> } })
        .response?.headers;
      if (headers) rateLimit = readRateLimit(headers) ?? rateLimit;
      throw error;
    }
  });

  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      throw toGitHubError(error);
    }
  };

  return {
    async getRepository() {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}", {
          repository_id: repository.githubRepoId,
        }),
      );
      const metadata = repositoryMetadataFromGitHub(data as RepositoryResponse);
      // Follow renames and transfers for the requests that need a name.
      owner = metadata.ownerLogin;
      repo = metadata.name;
      return metadata;
    },

    async getBranchHead(branch): Promise<BranchHead | null> {
      try {
        const { data } = await call(() =>
          client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
            owner,
            repo,
            branch,
          }),
        );
        return { commitSha: data.commit.sha, treeSha: data.commit.commit.tree.sha };
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) return null;
        throw error;
      }
    },

    async getTree(treeSha, options): Promise<TreeListing> {
      const { data } = await call(() =>
        client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
          owner,
          repo,
          tree_sha: treeSha,
          ...(options.recursive ? { recursive: "1" } : {}),
        }),
      );
      return {
        truncated: data.truncated,
        entries: data.tree.flatMap((entry) =>
          entry.path !== undefined &&
          entry.sha !== undefined &&
          entry.mode !== undefined &&
          (entry.type === "blob" || entry.type === "tree" || entry.type === "commit")
            ? [
                {
                  path: entry.path,
                  mode: entry.mode,
                  type: entry.type,
                  sha: entry.sha,
                  ...(typeof entry.size === "number" ? { size: entry.size } : {}),
                },
              ]
            : [],
        ),
      };
    },

    async getBlob(blobSha) {
      const { data } = await call(() =>
        client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
          owner,
          repo,
          file_sha: blobSha,
        }),
      );
      const encoding =
        data.encoding === "utf-8" || data.encoding === "utf8" ? "utf8" : "base64";
      return new Uint8Array(Buffer.from(data.content, encoding));
    },

    stats() {
      return { requests, rateLimit };
    },
  };
}

/** Source for a repository reached through a GitHub App installation. */
export async function createInstallationRepositorySource(
  config: GitHubAppConfig,
  githubInstallationId: number,
  repository: { githubRepoId: number; ownerLogin: string; name: string },
): Promise<RepositorySource> {
  // Read-only token narrowed to this one repository.
  const client = await createInstallationClient(config, githubInstallationId, {
    repositoryIds: [repository.githubRepoId],
  });
  return createGitHubRepositorySource(client, repository);
}
