import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { auditLog, repositories } from "@/server/db/schema";
import { createInstallationClient } from "@/server/github-app/clients";
import {
  cancelActiveIndexRuns,
  purgeRepositoryIndex,
  requestIndexRun,
} from "@/server/indexing/runs";
import { cancelActiveInvestigations } from "@/server/investigation/runs";
import { cancelActiveTriageRuns } from "@/server/triage/runs";
import type { GitHubAppConfig } from "@/server/github-app/config";
import {
  findRepositoryForUser,
  repositorySnapshotFromGitHub,
  type RepositorySnapshot,
} from "@/server/github-app/installations";
import {
  checkRepositoryEligibility,
  type RepositoryEligibility,
} from "@/server/github-app/repository-policy";

export type SelectionFailure =
  | "not_found"
  | "installation_suspended"
  | Exclude<RepositoryEligibility, { eligible: true }>["reason"];

export class RepositorySelectionError extends Error {
  readonly reason: SelectionFailure;
  constructor(reason: SelectionFailure) {
    super(`Repository cannot be selected: ${reason}`);
    this.name = "RepositorySelectionError";
    this.reason = reason;
  }
}

/** Reads a repository's current metadata from GitHub as the installation. */
export type FetchRepository = (
  githubInstallationId: number,
  githubRepoId: number,
) => Promise<RepositorySnapshot>;

export function createRepositoryFetcher(config: GitHubAppConfig): FetchRepository {
  return async (githubInstallationId, githubRepoId) => {
    // Token narrowed to this one repository, read-only.
    const client = await createInstallationClient(config, githubInstallationId, {
      repositoryIds: [githubRepoId],
    });
    const { data } = await client.request("GET /repositories/{repository_id}", {
      repository_id: githubRepoId,
    });
    return repositorySnapshotFromGitHub(
      data as Parameters<typeof repositorySnapshotFromGitHub>[0],
    );
  };
}

/**
 * Turns RepoLens tracking on or off for a repository the user manages.
 * Selecting re-reads visibility from GitHub first (decision D1), so a
 * repository made private since the last webhook is refused. Selecting
 * also queues an index run in the same transaction (returned so the caller
 * can dispatch it after commit); deselecting cancels any active run but
 * keeps the index, so tracking again later is incremental.
 */
export async function setRepositorySelection(input: {
  db: Database;
  userId: string;
  repositoryId: number;
  selected: boolean;
  fetchRepository: FetchRepository;
}): Promise<{ indexRunId: number | null }> {
  const { db, userId, repositoryId } = input;
  const repo = await findRepositoryForUser(db, userId, repositoryId);
  if (repo === null) throw new RepositorySelectionError("not_found");

  if (!input.selected) {
    if (repo.selectedAt === null) return { indexRunId: null };
    await db.transaction(async (tx) => {
      await cancelActiveIndexRuns(tx, [repositoryId], "not_tracked");
      await cancelActiveTriageRuns(tx, [repositoryId], "not_tracked");
      await cancelActiveInvestigations(tx, [repositoryId], "not_tracked");
      await tx
        .update(repositories)
        .set({ selectedAt: null, selectedByUserId: null, updatedAt: new Date() })
        .where(eq(repositories.id, repositoryId));
      await tx.insert(auditLog).values({
        actor: `user:${userId}`,
        action: "repository.deselected",
        targetType: "repository",
        targetId: String(repo.githubRepoId),
        metadata: { fullName: repo.fullName },
      });
    });
    return { indexRunId: null };
  }

  if (repo.installation.suspendedAt !== null) {
    throw new RepositorySelectionError("installation_suspended");
  }

  const live = await input.fetchRepository(
    repo.installation.githubInstallationId,
    repo.githubRepoId,
  );
  const eligibility = checkRepositoryEligibility({
    visibility: live.visibility,
    archived: live.archived ?? false,
    removedAt: null,
  });

  const indexRunId = await db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .update(repositories)
      .set({
        fullName: live.fullName,
        name: live.name,
        ownerLogin: live.ownerLogin,
        visibility: live.visibility,
        htmlUrl: live.htmlUrl,
        ...(live.defaultBranch !== undefined
          ? { defaultBranch: live.defaultBranch }
          : {}),
        archived: live.archived ?? false,
        ...(eligibility.eligible
          ? {
              selectedAt: repo.selectedAt ?? now,
              selectedByUserId: repo.selectedByUserId ?? userId,
            }
          : { selectedAt: null, selectedByUserId: null }),
        updatedAt: now,
      })
      .where(and(eq(repositories.id, repositoryId), isNull(repositories.removedAt)));
    if (eligibility.eligible && repo.selectedAt === null) {
      await tx.insert(auditLog).values({
        actor: `user:${userId}`,
        action: "repository.selected",
        targetType: "repository",
        targetId: String(repo.githubRepoId),
        metadata: { fullName: live.fullName },
      });
    }
    if (!eligibility.eligible) {
      if (eligibility.reason === "not_public") {
        await purgeRepositoryIndex(tx, [repositoryId], "not_public");
      }
      return null;
    }
    const { run } = await requestIndexRun(tx, {
      repositoryId,
      trigger: "selection",
      requestedByUserId: userId,
    });
    return run.id;
  });

  if (!eligibility.eligible) throw new RepositorySelectionError(eligibility.reason);
  return { indexRunId };
}
