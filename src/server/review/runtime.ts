import "server-only";

import { getDb } from "@/server/db/client";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { logger } from "@/server/shared/logger";

import type { CommentServiceDeps } from "./comments";
import { createInstallationCommentPublisher } from "./github-comments";

/** Comments can be posted only when the GitHub App is configured. */
export function isCommentPublishingConfigured(): boolean {
  return getGitHubAppConfig() !== null;
}

export function getCommentServiceDeps(): CommentServiceDeps {
  return {
    db: getDb(),
    logger,
    openPublisher: async ({ githubRepoId, githubInstallationId }) => {
      const config = getGitHubAppConfig();
      if (config === null) throw new Error("The GitHub App is not configured");
      return createInstallationCommentPublisher(
        config,
        githubInstallationId,
        githubRepoId,
      );
    },
  };
}
