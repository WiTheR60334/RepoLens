import "server-only";

import { getDb } from "@/server/db/client";
import { getServerEnv } from "@/server/env";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { IndexingFatalError, type IndexingDeps } from "@/server/indexing/engine";
import { createInstallationRepositorySource } from "@/server/indexing/github-source";
import { buildIndexingPolicy } from "@/server/indexing/policy";
import { logger } from "@/server/shared/logger";

let override: IndexingDeps | null = null;

/** Tests only: run the workflow steps against fakes. */
export function setIndexingDepsForTests(deps: IndexingDeps | null): void {
  override = deps;
}

/** Dependencies for the durable steps, built from the environment. */
export function getIndexingDeps(): IndexingDeps {
  if (override !== null) return override;
  return {
    db: getDb(),
    policy: buildIndexingPolicy(getServerEnv()),
    logger,
    openSource: async ({ repository, installation }) => {
      const config = getGitHubAppConfig();
      if (config === null) {
        throw new IndexingFatalError(
          "not_configured",
          "The GitHub App is not configured",
        );
      }
      return createInstallationRepositorySource(
        config,
        installation.githubInstallationId,
        {
          githubRepoId: repository.githubRepoId,
          ownerLogin: repository.ownerLogin,
          name: repository.name,
        },
      );
    },
    // Imported lazily: dispatch.ts imports the workflow, which imports the
    // steps, which import this module.
    dispatch: async (indexRunId) => {
      const { dispatchIndexRun } = await import("@/server/indexing/dispatch");
      await dispatchIndexRun(getDb(), indexRunId);
    },
  };
}
