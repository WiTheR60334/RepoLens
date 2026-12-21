import "server-only";

import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { repositories, type RepositoryRow } from "@/server/db/schema";
import { GitHubRateLimitError, toGitHubError } from "@/server/github-api/errors";
import { allowedVisibilityCondition } from "@/server/github-app/repository-policy";
import type { Logger } from "@/server/shared/logger";
import {
  githubIssueSchema,
  isPullRequest,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";

/*
 * Mirrors a tracked repository's issues into Postgres so new issues have
 * history to be compared with. The first sync takes the most recently
 * updated issues up to a cap; later syncs ask only for issues updated since
 * the last complete sync. Pull requests are skipped. Pages are separate
 * durable steps, rate limits pause the sync until GitHub's reset, and the
 * workflow run ID on the repository row is the lease.
 */

export const ISSUES_PER_PAGE = 100;
export const SYNC_STALE_AFTER_MS = 10 * 60 * 1000;
/** Overlap with the previous sync, against clock skew and in-flight edits. */
const SINCE_OVERLAP_MS = 5 * 60 * 1000;

export interface IssueSource {
  listIssues(options: {
    since: string | null;
    page: number;
    perPage: number;
  }): Promise<unknown[]>;
}

export type IssueSyncDeps = {
  db: Database;
  openSource: (repository: RepositoryRow) => Promise<IssueSource>;
  maxIssues: number;
  logger: Logger;
  now?: () => Date;
};

export type SyncStepOutcome =
  | { state: "continue"; next: { since: string | null; page: number }; fetched: number }
  | { state: "done"; fetched: number }
  | { state: "waiting"; until: string }
  | { state: "stopped"; reason: string };

const nowOf = (deps: { now?: () => Date }) => (deps.now ?? (() => new Date()))();

const leaseIsFree = sql`(
  ${repositories.issuesSyncWorkflowRunId} is null
  or coalesce(${repositories.issuesSyncHeartbeatAt}, to_timestamp(0)) < now() - make_interval(secs => ${SYNC_STALE_AFTER_MS / 1000})
)`;

/** Claims the sync lease. Returns where to start, or stopped if another sync holds it. */
export async function startIssueSync(
  deps: IssueSyncDeps,
  repositoryId: number,
  owner: string,
): Promise<
  | { state: "started"; since: string | null; startedAt: string }
  | { state: "stopped"; reason: string }
> {
  const startedAt = nowOf(deps);
  const [repo] = await deps.db
    .update(repositories)
    .set({
      issuesSyncWorkflowRunId: owner,
      issuesSyncStartedAt: startedAt,
      issuesSyncHeartbeatAt: startedAt,
      issuesSyncError: null,
    })
    .where(
      and(
        eq(repositories.id, repositoryId),
        isNotNull(repositories.selectedAt),
        isNull(repositories.removedAt),
        allowedVisibilityCondition(),
        or(leaseIsFree, eq(repositories.issuesSyncWorkflowRunId, owner)),
      ),
    )
    .returning();
  if (!repo) return { state: "stopped", reason: "not_available" };
  const since = repo.issuesSyncedAt
    ? new Date(repo.issuesSyncedAt.getTime() - SINCE_OVERLAP_MS).toISOString()
    : null;
  return { state: "started", since, startedAt: startedAt.toISOString() };
}

export async function holdSyncLease(
  deps: { db: Database; now?: () => Date },
  repositoryId: number,
  owner: string,
): Promise<RepositoryRow | null> {
  const [repo] = await deps.db
    .update(repositories)
    .set({ issuesSyncHeartbeatAt: nowOf(deps) })
    .where(
      and(
        eq(repositories.id, repositoryId),
        eq(repositories.issuesSyncWorkflowRunId, owner),
        isNotNull(repositories.selectedAt),
      ),
    )
    .returning();
  return repo ?? null;
}

/** Fetches and stores one page of issues. */
export async function syncIssuesPage(
  deps: IssueSyncDeps,
  repositoryId: number,
  owner: string,
  cursor: { since: string | null; page: number },
): Promise<SyncStepOutcome> {
  const repo = await holdSyncLease(deps, repositoryId, owner);
  if (!repo) return { state: "stopped", reason: "lease_lost" };
  const source = await deps.openSource(repo);
  let page: unknown[];
  try {
    page = await source.listIssues({
      since: cursor.since,
      page: cursor.page,
      perPage: ISSUES_PER_PAGE,
    });
  } catch (raw) {
    const error = toGitHubError(raw);
    if (error instanceof GitHubRateLimitError) {
      const until = error.resetAt;
      return { state: "waiting", until: until.toISOString() };
    }
    throw error;
  }
  let stored = 0;
  for (const raw of page) {
    const parsed = githubIssueSchema.safeParse(raw);
    if (!parsed.success) {
      deps.logger.warn("triage.sync.invalid_issue", { repositoryId });
      continue;
    }
    if (isPullRequest(parsed.data)) continue;
    await upsertIssue(deps.db, issueSnapshotFromGitHub(repositoryId, parsed.data));
    stored++;
  }
  const reachedCap = cursor.page * ISSUES_PER_PAGE >= deps.maxIssues;
  if (page.length < ISSUES_PER_PAGE || reachedCap)
    return { state: "done", fetched: stored };
  return {
    state: "continue",
    next: { since: cursor.since, page: cursor.page + 1 },
    fetched: stored,
  };
}

/** Records the sync as complete and releases the lease. */
export async function finishIssueSync(
  deps: IssueSyncDeps,
  repositoryId: number,
  owner: string,
  startedAt: string,
): Promise<void> {
  await deps.db
    .update(repositories)
    .set({
      issuesSyncedAt: new Date(startedAt),
      issuesSyncWorkflowRunId: null,
      issuesSyncHeartbeatAt: null,
      issuesSyncError: null,
    })
    .where(
      and(
        eq(repositories.id, repositoryId),
        eq(repositories.issuesSyncWorkflowRunId, owner),
      ),
    );
}

export async function failIssueSync(
  deps: IssueSyncDeps,
  repositoryId: number,
  owner: string,
  message: string,
): Promise<void> {
  await deps.db
    .update(repositories)
    .set({
      issuesSyncWorkflowRunId: null,
      issuesSyncHeartbeatAt: null,
      issuesSyncError: message.slice(0, 300),
    })
    .where(
      and(
        eq(repositories.id, repositoryId),
        eq(repositories.issuesSyncWorkflowRunId, owner),
      ),
    );
}

/** True when no sync holds the lease (or its holder went quiet). */
export async function isIssueSyncIdle(
  db: Database,
  repositoryId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(and(eq(repositories.id, repositoryId), leaseIsFree));
  return row !== undefined;
}
