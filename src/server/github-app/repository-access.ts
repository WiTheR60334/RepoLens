import "server-only";

import { and, eq, gt, isNull, ne, notExists, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import {
  githubInstallations,
  repositories,
  repositoryUserAccess,
  userInstallations,
  type RepositoryPermission,
} from "@/server/db/schema";
import { GitHubApiError, toGitHubError } from "@/server/github-api/errors";
import { createInstallationClient } from "@/server/github-app/clients";
import type { GitHubAppConfig } from "@/server/github-app/config";
import { logger as defaultLogger, type Logger } from "@/server/shared/logger";

/*
 * Who may see a private or internal repository. Linking an installation
 * proves a person could reach the installation once; it says nothing about
 * each private repository in it, and nothing about later changes on GitHub
 * (removed from the organization, access to one repository revoked). So for
 * every non-public repository RepoLens asks GitHub what the person's
 * permission is, with an installation token, and keeps the answer only for
 * a short time:
 *
 * - while the person uses RepoLens, answers older than ACCESS_REFRESH_AFTER_MS
 *   are asked again (once per request, see auth/session.ts);
 * - an answer older than ACCESS_VALID_FOR_MS counts as "no access", so if
 *   GitHub cannot be asked, private repositories disappear instead of
 *   staying visible.
 *
 * Public repositories need no check: their content is public anyway.
 */
export const ACCESS_REFRESH_AFTER_MS = 15 * 60 * 1000;
export const ACCESS_VALID_FOR_MS = 60 * 60 * 1000;
/** Most repositories checked in one refresh; the rest wait for the next request. */
export const MAX_ACCESS_CHECKS_PER_REFRESH = 50;

export type RepositoryPermissionChecker = {
  /** The person's current GitHub login, or null if the account is gone. */
  loginOf(githubInstallationId: number, githubUserId: number): Promise<string | null>;
  permissionOf(input: {
    githubInstallationId: number;
    githubRepoId: number;
    fullName: string;
    login: string;
  }): Promise<RepositoryPermission>;
};

function toPermission(value: unknown): RepositoryPermission {
  // GitHub reports maintain as write and triage as read in `permission`.
  return value === "admin" || value === "write" || value === "read" ? value : "none";
}

/** Asks GitHub with installation tokens narrowed to metadata: read. */
export function createRepositoryPermissionChecker(
  config: GitHubAppConfig,
): RepositoryPermissionChecker {
  return {
    async loginOf(githubInstallationId, githubUserId) {
      const client = await createInstallationClient(config, githubInstallationId, {
        permissions: { metadata: "read" },
      });
      try {
        const { data } = await client.request("GET /user/{account_id}", {
          account_id: githubUserId,
        });
        return (data as { login?: string }).login ?? null;
      } catch (raw) {
        const error = toGitHubError(raw);
        if (error instanceof GitHubApiError && error.status === 404) return null;
        throw error;
      }
    },
    async permissionOf({ githubInstallationId, githubRepoId, fullName, login }) {
      const client = await createInstallationClient(config, githubInstallationId, {
        permissions: { metadata: "read" },
        repositoryIds: [githubRepoId],
      });
      const [owner = "", repo = ""] = fullName.split("/");
      try {
        const { data } = await client.request(
          "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
          { owner, repo, username: login },
        );
        return toPermission(data.permission);
      } catch (raw) {
        const error = toGitHubError(raw);
        // Not a collaborator, or the repository is out of the installation.
        if (error instanceof GitHubApiError && error.status === 404) return "none";
        throw error;
      }
    },
  };
}

/**
 * SQL condition on `repositories`: the repository is public, or GitHub said
 * recently that this user can read it.
 */
export function userCanSeeRepository(userId: string, now: Date = new Date()) {
  const validSince = new Date(now.getTime() - ACCESS_VALID_FOR_MS);
  return sql`(${repositories.visibility} = 'public' or exists (
    select 1 from ${repositoryUserAccess}
    where ${repositoryUserAccess.userId} = ${userId}
      and ${repositoryUserAccess.repositoryId} = ${repositories.id}
      and ${repositoryUserAccess.permission} <> 'none'
      and ${repositoryUserAccess.checkedAt} > ${validSince.toISOString()}
  ))`;
}

export type AccessRefreshResult = { checked: number; failed: number };

/**
 * Asks GitHub again about every non-public repository this user can reach
 * through a linked installation whose last answer is older than
 * ACCESS_REFRESH_AFTER_MS. A failed check leaves the old answer, which
 * expires on its own.
 */
export async function refreshRepositoryAccess(
  deps: {
    db: Executor;
    checker: RepositoryPermissionChecker;
    now?: () => Date;
    log?: Logger;
  },
  user: { id: string; githubUserId: number },
): Promise<AccessRefreshResult> {
  const now = deps.now?.() ?? new Date();
  const log = deps.log ?? defaultLogger;
  const freshSince = new Date(now.getTime() - ACCESS_REFRESH_AFTER_MS);

  const due = await deps.db
    .select({
      id: repositories.id,
      githubRepoId: repositories.githubRepoId,
      fullName: repositories.fullName,
      githubInstallationId: githubInstallations.githubInstallationId,
    })
    .from(repositories)
    .innerJoin(
      githubInstallations,
      eq(repositories.installationId, githubInstallations.id),
    )
    .innerJoin(
      userInstallations,
      eq(userInstallations.installationId, githubInstallations.id),
    )
    .where(
      and(
        eq(userInstallations.userId, user.id),
        isNull(githubInstallations.deletedAt),
        isNull(githubInstallations.suspendedAt),
        isNull(repositories.removedAt),
        ne(repositories.visibility, "public"),
        notExists(
          deps.db
            .select({ one: sql`1` })
            .from(repositoryUserAccess)
            .where(
              and(
                eq(repositoryUserAccess.userId, user.id),
                eq(repositoryUserAccess.repositoryId, repositories.id),
                gt(repositoryUserAccess.checkedAt, freshSince),
              ),
            ),
        ),
      ),
    )
    .orderBy(repositories.id)
    .limit(MAX_ACCESS_CHECKS_PER_REFRESH);
  if (due.length === 0) return { checked: 0, failed: 0 };

  const logins = new Map<number, string | null>();
  const answers: { repositoryId: number; permission: RepositoryPermission }[] = [];
  let failed = 0;
  for (const repo of due) {
    try {
      if (!logins.has(repo.githubInstallationId)) {
        logins.set(
          repo.githubInstallationId,
          await deps.checker.loginOf(repo.githubInstallationId, user.githubUserId),
        );
      }
      const login = logins.get(repo.githubInstallationId) ?? null;
      const permission =
        login === null
          ? "none"
          : await deps.checker.permissionOf({
              githubInstallationId: repo.githubInstallationId,
              githubRepoId: repo.githubRepoId,
              fullName: repo.fullName,
              login,
            });
      answers.push({ repositoryId: repo.id, permission });
    } catch (raw) {
      failed += 1;
      log.warn("github.repository_access.check_failed", {
        userId: user.id,
        repositoryId: repo.id,
        error: toGitHubError(raw),
      });
    }
  }

  if (answers.length > 0) {
    await deps.db
      .insert(repositoryUserAccess)
      .values(answers.map((answer) => ({ userId: user.id, ...answer, checkedAt: now })))
      .onConflictDoUpdate({
        target: [repositoryUserAccess.userId, repositoryUserAccess.repositoryId],
        set: {
          permission: sql`excluded.permission`,
          checkedAt: sql`excluded.checked_at`,
        },
      });
  }
  const revoked = answers.filter((answer) => answer.permission === "none");
  if (revoked.length > 0) {
    log.info("github.repository_access.none", {
      userId: user.id,
      repositoryIds: revoked.map((answer) => answer.repositoryId),
    });
  }
  return { checked: answers.length, failed };
}
