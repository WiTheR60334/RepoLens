import "server-only";

import { eq } from "drizzle-orm";

import { buildAiConfig } from "@/server/ai/config";
import { createAiGateway } from "@/server/ai/gateway";
import { createGeminiProvider } from "@/server/ai/gemini";
import { getDb } from "@/server/db/client";
import { githubInstallations, type RepositoryRow } from "@/server/db/schema";
import { getServerEnv } from "@/server/env";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { createInstallationRepositoryHistorySource } from "@/server/history/github-source";
import { DEFAULT_HISTORY_LIMITS, type HistorySyncDeps } from "@/server/history/sync";
import { logger } from "@/server/shared/logger";
import { TriageFatalError, type TriageDeps } from "@/server/triage/engine";
import { createInstallationIssueSource } from "@/server/triage/github-issues";
import type { IssueSyncDeps } from "@/server/triage/sync";

export const DEFAULT_MAX_ISSUES_PER_REPOSITORY = 2_000;
export const DEFAULT_CANDIDATE_LIMIT = 8;

let triageOverride: TriageDeps | null = null;
let syncOverride: IssueSyncDeps | null = null;

/** Tests only: run the workflow steps against fakes. */
export function setTriageDepsForTests(deps: TriageDeps | null): void {
  triageOverride = deps;
}
export function setIssueSyncDepsForTests(deps: IssueSyncDeps | null): void {
  syncOverride = deps;
}

/** Whether Gemini is configured, i.e. triage can run at all. */
export function isTriageConfigured(): boolean {
  return getServerEnv().GEMINI_API_KEY !== undefined;
}

/** Whether new and reopened issues are triaged without anyone asking. */
export function isAutoTriageEnabled(): boolean {
  const env = getServerEnv();
  return env.GEMINI_API_KEY !== undefined && env.TRIAGE_AUTO !== "false";
}

export function getTriageDeps(): TriageDeps {
  if (triageOverride !== null) return triageOverride;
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
      classifyModel: config.classifyModel,
      duplicateModel: config.duplicateModel,
      embeddingModel: config.embeddingModel,
    },
    candidateLimit: env.TRIAGE_CANDIDATE_LIMIT ?? DEFAULT_CANDIDATE_LIMIT,
    logger,
  };
}

/** The installation that serves a repository, or a fatal error saying why not. */
async function activeInstallation(repository: RepositoryRow) {
  const config = getGitHubAppConfig();
  if (config === null || repository.installationId === null) {
    throw new TriageFatalError("not_configured", "The GitHub App is not configured");
  }
  const [installation] = await getDb()
    .select()
    .from(githubInstallations)
    .where(eq(githubInstallations.id, repository.installationId));
  if (!installation || installation.deletedAt !== null) {
    throw new TriageFatalError("installation_missing", "The installation is gone");
  }
  if (installation.suspendedAt !== null) {
    throw new TriageFatalError("installation_suspended", "The installation is suspended");
  }
  return { config, githubInstallationId: installation.githubInstallationId };
}

export function getIssueSyncDeps(): IssueSyncDeps {
  if (syncOverride !== null) return syncOverride;
  const env = getServerEnv();
  return {
    db: getDb(),
    maxIssues: env.TRIAGE_MAX_ISSUES_PER_REPOSITORY ?? DEFAULT_MAX_ISSUES_PER_REPOSITORY,
    logger,
    openSource: async (repository) => {
      const { config, githubInstallationId } = await activeInstallation(repository);
      return createInstallationIssueSource(
        config,
        githubInstallationId,
        repository.githubRepoId,
      );
    },
  };
}

let historyOverride: HistorySyncDeps | null = null;

/** Tests only. */
export function setHistorySyncDepsForTests(deps: HistorySyncDeps | null): void {
  historyOverride = deps;
}

export function getHistorySyncDeps(): HistorySyncDeps {
  if (historyOverride !== null) return historyOverride;
  return {
    db: getDb(),
    limits: DEFAULT_HISTORY_LIMITS,
    logger,
    openHistorySource:
      getGitHubAppConfig() === null
        ? null
        : async (repository) => {
            const { config, githubInstallationId } = await activeInstallation(repository);
            return createInstallationRepositoryHistorySource(
              config,
              githubInstallationId,
              repository.githubRepoId,
            );
          },
  };
}
