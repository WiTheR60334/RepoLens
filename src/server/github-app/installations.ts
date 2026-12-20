import "server-only";

import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";

import { purgeRepositoryIndex } from "@/server/indexing/runs";
import type { Executor } from "@/server/db/client";
import { toGitHubId } from "@/server/github-api/ids";
import {
  githubInstallations,
  repositories,
  userInstallations,
  type GitHubInstallationRow,
  type RepositoryRow,
} from "@/server/db/schema";
import { userCanSeeRepository } from "@/server/github-app/repository-access";
import {
  getRepositoryPolicy,
  isVisibilityAllowed,
  type RepositoryPolicy,
} from "@/server/github-app/repository-policy";

/*
 * Persistence for installations and the repositories they can reach. Every
 * write is an upsert keyed by GitHub's own IDs, so applying the same webhook
 * or callback twice leaves the same rows behind.
 */

export type InstallationSnapshot = {
  githubInstallationId: number;
  accountId: number;
  accountLogin: string;
  accountType: string;
  repositorySelection: "all" | "selected";
  permissions: Record<string, string>;
  events: string[];
  suspendedAt: Date | null;
};

export type RepositoryVisibility = "public" | "private" | "internal";

export type RepositorySnapshot = {
  githubRepoId: number;
  ownerLogin: string;
  name: string;
  fullName: string;
  visibility: RepositoryVisibility;
  htmlUrl: string;
  /** Undefined when the source (e.g. an installation webhook) does not say. */
  defaultBranch?: string;
  archived?: boolean;
};

/** Shapes a GitHub repository object (REST or webhook) into a snapshot. */
export function repositorySnapshotFromGitHub(repo: {
  id: number | bigint;
  name: string;
  full_name: string;
  private: boolean;
  visibility?: string;
  html_url?: string;
  default_branch?: string;
  archived?: boolean;
  owner?: { login: string } | null;
}): RepositorySnapshot {
  const visibility: RepositoryVisibility =
    repo.visibility === "public" ||
    repo.visibility === "private" ||
    repo.visibility === "internal"
      ? repo.visibility
      : repo.private
        ? "private"
        : "public";
  const ownerLogin = repo.owner?.login ?? repo.full_name.split("/")[0] ?? "";
  return {
    githubRepoId: toGitHubId(repo.id),
    ownerLogin,
    name: repo.name,
    fullName: repo.full_name,
    // A repository marked private is never treated as public, whatever
    // the visibility field says.
    visibility: repo.private && visibility === "public" ? "private" : visibility,
    htmlUrl: repo.html_url ?? `https://github.com/${repo.full_name}`,
    ...(repo.default_branch !== undefined ? { defaultBranch: repo.default_branch } : {}),
    ...(repo.archived !== undefined ? { archived: repo.archived } : {}),
  };
}

export async function upsertInstallation(
  db: Executor,
  snapshot: InstallationSnapshot,
): Promise<GitHubInstallationRow> {
  const values = {
    githubInstallationId: snapshot.githubInstallationId,
    accountId: snapshot.accountId,
    accountLogin: snapshot.accountLogin,
    accountType: snapshot.accountType,
    repositorySelection: snapshot.repositorySelection,
    permissions: snapshot.permissions,
    events: snapshot.events,
    suspendedAt: snapshot.suspendedAt,
  };
  const [row] = await db
    .insert(githubInstallations)
    .values(values)
    .onConflictDoUpdate({
      target: githubInstallations.githubInstallationId,
      // A new "created" event after an uninstall revives the row.
      set: { ...values, deletedAt: null, updatedAt: new Date() },
    })
    .returning();
  if (!row) throw new Error("installation upsert returned no row");
  return row;
}

export async function findInstallation(
  db: Executor,
  githubInstallationId: number,
): Promise<GitHubInstallationRow | null> {
  const [row] = await db
    .select()
    .from(githubInstallations)
    .where(eq(githubInstallations.githubInstallationId, githubInstallationId))
    .limit(1);
  return row ?? null;
}

/**
 * The App was uninstalled: keep the installation row for the audit trail,
 * and mark every repository it reached as removed and unselected.
 */
export async function markInstallationDeleted(
  db: Executor,
  githubInstallationId: number,
  at: Date = new Date(),
): Promise<GitHubInstallationRow | null> {
  const [row] = await db
    .update(githubInstallations)
    .set({ deletedAt: at, updatedAt: at })
    .where(eq(githubInstallations.githubInstallationId, githubInstallationId))
    .returning();
  if (!row) return null;
  const removed = await db
    .update(repositories)
    .set({ removedAt: at, selectedAt: null, selectedByUserId: null, updatedAt: at })
    .where(and(eq(repositories.installationId, row.id), isNull(repositories.removedAt)))
    .returning({ id: repositories.id });
  await purgeRepositoryIndex(
    db,
    removed.map((repo) => repo.id),
    "installation_deleted",
  );
  return row;
}

/**
 * Inserts or refreshes repositories for an installation. A repository whose
 * new visibility the policy does not allow (D1) loses its selection in the
 * same statement.
 */
export async function upsertRepositories(
  db: Executor,
  installationRowId: number,
  snapshots: readonly RepositorySnapshot[],
  policy: RepositoryPolicy = getRepositoryPolicy(),
): Promise<RepositoryRow[]> {
  if (snapshots.length === 0) return [];
  const now = new Date();
  const keepsSelection = policy.publicRepositoriesOnly
    ? sql`excluded.visibility = 'public' and ${repositories.removedAt} is null`
    : sql`${repositories.removedAt} is null`;
  const rows = await db
    .insert(repositories)
    .values(
      snapshots.map((repo) => ({
        githubRepoId: repo.githubRepoId,
        installationId: installationRowId,
        ownerLogin: repo.ownerLogin,
        name: repo.name,
        fullName: repo.fullName,
        visibility: repo.visibility,
        htmlUrl: repo.htmlUrl,
        defaultBranch: repo.defaultBranch ?? null,
        archived: repo.archived ?? false,
      })),
    )
    .onConflictDoUpdate({
      target: repositories.githubRepoId,
      set: {
        installationId: sql`excluded.installation_id`,
        ownerLogin: sql`excluded.owner_login`,
        name: sql`excluded.name`,
        fullName: sql`excluded.full_name`,
        visibility: sql`excluded.visibility`,
        htmlUrl: sql`excluded.html_url`,
        // Installation webhooks omit these; keep what the API told us.
        defaultBranch: sql`coalesce(excluded.default_branch, ${repositories.defaultBranch})`,
        archived: snapshots.every((repo) => repo.archived !== undefined)
          ? sql`excluded.archived`
          : sql`${repositories.archived}`,
        selectedAt: sql`case when ${keepsSelection} then ${repositories.selectedAt} else null end`,
        selectedByUserId: sql`case when ${keepsSelection} then ${repositories.selectedByUserId} else null end`,
        removedAt: null,
        updatedAt: now,
      },
    })
    .returning();
  // D1: nothing indexed from a repository the policy does not allow is kept.
  await purgeRepositoryIndex(
    db,
    rows
      .filter((row) => !isVisibilityAllowed(row.visibility, policy))
      .map((row) => row.id),
    "not_public",
  );
  return rows;
}

/** The installation lost access to these repositories. */
export async function markRepositoriesRemoved(
  db: Executor,
  installationRowId: number,
  githubRepoIds: readonly number[],
  at: Date = new Date(),
): Promise<number> {
  if (githubRepoIds.length === 0) return 0;
  const rows = await db
    .update(repositories)
    .set({ removedAt: at, selectedAt: null, selectedByUserId: null, updatedAt: at })
    .where(
      and(
        eq(repositories.installationId, installationRowId),
        inArray(repositories.githubRepoId, [...githubRepoIds]),
        isNull(repositories.removedAt),
      ),
    )
    .returning({ id: repositories.id });
  await purgeRepositoryIndex(
    db,
    rows.map((row) => row.id),
    "repository_removed",
  );
  return rows.length;
}

/**
 * Makes the stored list match GitHub's full list for an installation:
 * upserts every repository given and marks the rest removed.
 */
export async function replaceInstallationRepositories(
  db: Executor,
  installationRowId: number,
  snapshots: readonly RepositorySnapshot[],
): Promise<void> {
  await upsertRepositories(db, installationRowId, snapshots);
  const keep = snapshots.map((repo) => repo.githubRepoId);
  const now = new Date();
  const removed = await db
    .update(repositories)
    .set({ removedAt: now, selectedAt: null, selectedByUserId: null, updatedAt: now })
    .where(
      and(
        eq(repositories.installationId, installationRowId),
        isNull(repositories.removedAt),
        ...(keep.length > 0 ? [notInArray(repositories.githubRepoId, keep)] : []),
      ),
    )
    .returning({ id: repositories.id });
  await purgeRepositoryIndex(
    db,
    removed.map((row) => row.id),
    "repository_removed",
  );
}

export async function linkUserToInstallation(
  db: Executor,
  userId: string,
  installationRowId: number,
): Promise<void> {
  await db
    .insert(userInstallations)
    .values({ userId, installationId: installationRowId })
    .onConflictDoUpdate({
      target: [userInstallations.userId, userInstallations.installationId],
      set: { verifiedAt: new Date() },
    });
}

export type UserRepository = RepositoryRow & {
  installation: Pick<
    GitHubInstallationRow,
    "githubInstallationId" | "accountLogin" | "accountType" | "suspendedAt"
  >;
};

/**
 * Repositories the user can manage, through installations they verified.
 * Non-public repositories are included only while GitHub's last answer about
 * this user's access to them is recent and positive (repository-access.ts).
 */
export async function listRepositoriesForUser(
  db: Executor,
  userId: string,
  only?: { repositoryId: number },
  now: Date = new Date(),
): Promise<UserRepository[]> {
  const rows = await db
    .select({ repository: repositories, installation: githubInstallations })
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
        eq(userInstallations.userId, userId),
        isNull(githubInstallations.deletedAt),
        isNull(repositories.removedAt),
        userCanSeeRepository(userId, now),
        ...(only ? [eq(repositories.id, only.repositoryId)] : []),
      ),
    )
    .orderBy(githubInstallations.accountLogin, repositories.fullName);
  return rows.map(({ repository, installation }) => ({
    ...repository,
    installation: {
      githubInstallationId: installation.githubInstallationId,
      accountLogin: installation.accountLogin,
      accountType: installation.accountType,
      suspendedAt: installation.suspendedAt,
    },
  }));
}

export type UserInstallation = Pick<
  GitHubInstallationRow,
  | "githubInstallationId"
  | "accountLogin"
  | "accountType"
  | "suspendedAt"
  | "repositorySelection"
>;

export async function listInstallationsForUser(
  db: Executor,
  userId: string,
): Promise<UserInstallation[]> {
  return db
    .select({
      githubInstallationId: githubInstallations.githubInstallationId,
      accountLogin: githubInstallations.accountLogin,
      accountType: githubInstallations.accountType,
      suspendedAt: githubInstallations.suspendedAt,
      repositorySelection: githubInstallations.repositorySelection,
    })
    .from(githubInstallations)
    .innerJoin(
      userInstallations,
      eq(userInstallations.installationId, githubInstallations.id),
    )
    .where(
      and(eq(userInstallations.userId, userId), isNull(githubInstallations.deletedAt)),
    )
    .orderBy(githubInstallations.accountLogin);
}

/** One repository, only if this user may manage it. */
export async function findRepositoryForUser(
  db: Executor,
  userId: string,
  repositoryId: number,
): Promise<UserRepository | null> {
  const [row] = await listRepositoriesForUser(db, userId, { repositoryId });
  return row ?? null;
}
