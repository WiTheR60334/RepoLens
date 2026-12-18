import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import {
  ACTIVE_INDEX_RUN_STATUSES,
  indexRuns,
  issues,
  repositories,
  repositoryFiles,
  type IndexRunRow,
  type IndexRunTrigger,
} from "@/server/db/schema";

/**
 * A run whose driver has not reported for this long is considered dead, and
 * may be dispatched again. A run waiting out a GitHub rate limit is not
 * stale until that wait is over.
 */
export const STALE_AFTER_MS = 10 * 60 * 1000;

/** SQL condition: the run's driver is presumed dead (or was never started). */
export const staleCondition = sql`(
  coalesce(${indexRuns.heartbeatAt}, ${indexRuns.dispatchedAt}, to_timestamp(0)) < now() - make_interval(secs => ${STALE_AFTER_MS / 1000})
  and coalesce(${indexRuns.rateLimitedUntil}, to_timestamp(0)) < now() - make_interval(secs => ${STALE_AFTER_MS / 1000})
)`;

export type IndexRunRequest = {
  repositoryId: number;
  trigger: IndexRunTrigger;
  requestedByUserId?: string | null;
  requestedSha?: string | null;
};

/**
 * Queues an index run for a repository, or returns the run already queued
 * or running. The partial unique index on index_runs makes this safe under
 * concurrency: two triggers at once produce one run. The run row is the
 * outbox: it is written in the caller's transaction, and dispatched to a
 * workflow after commit (dispatch.ts). If dispatch never happens, the
 * daily catch-up finds the queued row and dispatches it.
 */
export async function requestIndexRun(
  db: Executor,
  request: IndexRunRequest,
): Promise<{ run: IndexRunRow; created: boolean }> {
  const inserted = await db.execute<{ id: number }>(sql`
    insert into ${indexRuns} (repository_id, trigger, requested_by_user_id, requested_sha)
    values (${request.repositoryId}, ${request.trigger}, ${request.requestedByUserId ?? null}, ${request.requestedSha ?? null})
    on conflict (repository_id) where status in ('queued', 'running') do nothing
    returning id
  `);
  const createdId = inserted.rows[0]?.id;
  const [run] = await db
    .select()
    .from(indexRuns)
    .where(
      createdId !== undefined
        ? eq(indexRuns.id, Number(createdId))
        : and(
            eq(indexRuns.repositoryId, request.repositoryId),
            inArray(indexRuns.status, [...ACTIVE_INDEX_RUN_STATUSES]),
          ),
    )
    .limit(1);
  if (!run) throw new Error("Index run vanished after insert");
  return { run, created: createdId !== undefined };
}

/** Cancels a repository's active run (e.g. when tracking stops). Steps notice and stop. */
export async function cancelActiveIndexRuns(
  db: Executor,
  repositoryIds: readonly number[],
  reason: string,
): Promise<number> {
  if (repositoryIds.length === 0) return 0;
  const cancelled = await db
    .update(indexRuns)
    .set({
      status: "cancelled",
      errorCode: reason,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(indexRuns.repositoryId, [...repositoryIds]),
        inArray(indexRuns.status, [...ACTIVE_INDEX_RUN_STATUSES]),
      ),
    )
    .returning({ id: indexRuns.id });
  return cancelled.length;
}

/**
 * Deletes everything indexed for these repositories (files and mirrored
 * issues with their triage results) and cancels their runs.
 * Used when RepoLens loses access to a repository or it stops being public
 * (decision D1: no content from private repositories is kept).
 */
export async function purgeRepositoryIndex(
  db: Executor,
  repositoryIds: readonly number[],
  reason: string,
): Promise<void> {
  if (repositoryIds.length === 0) return;
  await cancelActiveIndexRuns(db, repositoryIds, reason);
  // Issues, their vectors, triage results and reviews go too (cascade).
  await db.delete(issues).where(inArray(issues.repositoryId, [...repositoryIds]));
  await db
    .delete(repositoryFiles)
    .where(inArray(repositoryFiles.repositoryId, [...repositoryIds]));
  await db
    .update(repositories)
    .set({
      indexedCommitSha: null,
      indexedTreeSha: null,
      indexedAt: null,
      updatedAt: new Date(),
    })
    .where(inArray(repositories.id, [...repositoryIds]));
}
