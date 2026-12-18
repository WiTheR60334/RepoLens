import "server-only";

import { createInstallationClient } from "@/server/github-app/clients";
import type { GitHubAppConfig } from "@/server/github-app/config";
import type { IssueSource } from "@/server/triage/sync";

/**
 * Lists a repository's issues (and pull requests, which the caller skips)
 * through the App installation, with a read-only token narrowed to the one
 * repository. Addressed by repository ID so renames are followed.
 */
export async function createInstallationIssueSource(
  config: GitHubAppConfig,
  githubInstallationId: number,
  githubRepoId: number,
): Promise<IssueSource> {
  const client = await createInstallationClient(config, githubInstallationId, {
    repositoryIds: [githubRepoId],
  });
  return {
    async listIssues({ since, page, perPage }) {
      const { data } = await client.request("GET /repositories/{repository_id}/issues", {
        repository_id: githubRepoId,
        state: "all",
        sort: "updated",
        direction: "desc",
        per_page: perPage,
        page,
        ...(since ? { since } : {}),
      });
      return data as unknown[];
    },
  };
}
