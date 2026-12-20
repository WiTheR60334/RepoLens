import "server-only";

import { createInstallationClient } from "@/server/github-app/clients";
import {
  INVESTIGATION_TOKEN_PERMISSIONS,
  type GitHubAppConfig,
} from "@/server/github-app/config";

import type { RepositoryHistorySource } from "./sync";

/**
 * History reads through the App installation, with a read-only token
 * (metadata, contents, issues, pull requests) narrowed to one repository.
 * Addressed by repository ID so renames are followed. GET requests only.
 */
export async function createInstallationRepositoryHistorySource(
  config: GitHubAppConfig,
  githubInstallationId: number,
  githubRepoId: number,
): Promise<RepositoryHistorySource> {
  const client = await createInstallationClient(config, githubInstallationId, {
    repositoryIds: [githubRepoId],
    permissions: INVESTIGATION_TOKEN_PERMISSIONS,
  });
  const repository_id = githubRepoId;
  return {
    async listIssueEvents({ page, perPage }) {
      const { data } = await client.request(
        "GET /repositories/{repository_id}/issues/events",
        { repository_id, page, per_page: perPage },
      );
      return data as unknown[];
    },
    async listPullRequests({ page, perPage }) {
      const { data } = await client.request("GET /repositories/{repository_id}/pulls", {
        repository_id,
        state: "all",
        sort: "updated",
        direction: "desc",
        page,
        per_page: perPage,
      });
      return data as unknown[];
    },
    async getCommit(sha) {
      const { data } = await client.request(
        "GET /repositories/{repository_id}/commits/{ref}",
        { repository_id, ref: sha },
      );
      return data;
    },
    async listPullRequestFiles(number, perPage) {
      const { data } = await client.request(
        "GET /repositories/{repository_id}/pulls/{pull_number}/files",
        { repository_id, pull_number: number, per_page: perPage },
      );
      return data as unknown[];
    },
  };
}
