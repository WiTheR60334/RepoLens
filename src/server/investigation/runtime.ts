import "server-only";

import { eq } from "drizzle-orm";

import { buildAiConfig } from "@/server/ai/config";
import { createAiGateway } from "@/server/ai/gateway";
import { createGeminiProvider } from "@/server/ai/gemini";
import { getDb } from "@/server/db/client";
import { githubInstallations } from "@/server/db/schema";
import { getServerEnv } from "@/server/env";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { logger } from "@/server/shared/logger";

import { DEFAULT_MAX_CODE_EXCERPTS, type InvestigationDeps } from "./engine";
import { createInstallationHistorySource } from "./github-history";

let override: InvestigationDeps | null = null;

/** Tests only: run the workflow steps against fakes. */
export function setInvestigationDepsForTests(deps: InvestigationDeps | null): void {
  override = deps;
}

export function isInvestigationConfigured(): boolean {
  return getServerEnv().GEMINI_API_KEY !== undefined;
}

export function getInvestigationDeps(): InvestigationDeps {
  if (override !== null) return override;
  const env = getServerEnv();
  const config = buildAiConfig(env);
  const gateway =
    config.apiKey === null
      ? null
      : createAiGateway({
          db: getDb(),
          provider: createGeminiProvider({
            apiKey: config.apiKey,
            timeoutMs: config.timeoutMs,
          }),
          config,
          logger,
        });
  return {
    db: getDb(),
    gateway,
    models: {
      investigationModel: config.investigationModel,
      embeddingModel: config.embeddingModel,
    },
    maxCodeExcerpts: env.INVESTIGATION_MAX_CODE_EXCERPTS ?? DEFAULT_MAX_CODE_EXCERPTS,
    logger,
    openHistory: async (repository) => {
      const appConfig = getGitHubAppConfig();
      if (appConfig === null || repository.installationId === null) {
        throw new Error("The GitHub App is not configured");
      }
      const [installation] = await getDb()
        .select()
        .from(githubInstallations)
        .where(eq(githubInstallations.id, repository.installationId));
      if (
        !installation ||
        installation.deletedAt !== null ||
        installation.suspendedAt !== null
      ) {
        throw new Error("The GitHub App installation is unavailable");
      }
      return createInstallationHistorySource(
        appConfig,
        installation.githubInstallationId,
        repository.githubRepoId,
      );
    },
  };
}
