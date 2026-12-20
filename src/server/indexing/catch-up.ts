import "server-only";

import { and, eq, inArray, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  ACTIVE_INDEX_RUN_STATUSES,
  githubInstallations,
  indexRuns,
  repositories,
} from "@/server/db/schema";
import { allowedVisibilityCondition } from "@/server/github-app/repository-policy";
import { requestIndexRun, staleCondition } from "@/server/indexing/runs";

export type CatchUpResult = { resumed: number; queued: number };

/**
 * Daily safety net (Vercel Cron, /api/cron/indexing):
 *
 * 1. Re-dispatches active runs whose workflow never started or went quiet
 *    (a failed start() after commit, a crashed deployment). They continue
 *    from their stored phase and work list.
 * 2. Queues a run for every tracked repository that is not indexed yet, or
 *    whose last seen push is not the indexed commit (a missed webhook or a
 *    failed run).
 */
export async function runIndexingCatchUp(
  db: Database,
  dispatch: (indexRunIds: readonly number[]) => Promise<void>,
): Promise<CatchUpResult> {
  const stalled = await db
    .select({ id: indexRuns.id })
    .from(indexRuns)
    .where(
      and(
        inArray(indexRuns.status, [...ACTIVE_INDEX_RUN_STATUSES]),
        or(
          and(
            isNull(indexRuns.dispatchedAt),
            sql`${indexRuns.createdAt} < now() - interval '1 minute'`,
          ),
          staleCondition,
        ),
      ),
    );

  const behind = await db
    .select({ id: repositories.id })
    .from(repositories)
    .innerJoin(
      githubInstallations,
      eq(repositories.installationId, githubInstallations.id),
    )
    .where(
      and(
        isNotNull(repositories.selectedAt),
        isNull(repositories.removedAt),
        allowedVisibilityCondition(),
        isNull(githubInstallations.deletedAt),
        isNull(githubInstallations.suspendedAt),
        or(
          isNull(repositories.indexedCommitSha),
          and(
            isNotNull(repositories.latestObservedSha),
            sql`${repositories.latestObservedSha} <> ${repositories.indexedCommitSha}`,
          ),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(indexRuns)
            .where(
              and(
                eq(indexRuns.repositoryId, repositories.id),
                inArray(indexRuns.status, [...ACTIVE_INDEX_RUN_STATUSES]),
              ),
            ),
        ),
      ),
    );

  const queued: number[] = [];
  for (const repo of behind) {
    const { run, created } = await requestIndexRun(db, {
      repositoryId: repo.id,
      trigger: "reconcile",
    });
    if (created) queued.push(run.id);
  }

  await dispatch([...stalled.map((run) => run.id), ...queued]);
  return { resumed: stalled.length, queued: queued.length };
}
