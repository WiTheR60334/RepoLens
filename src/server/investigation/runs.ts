import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import {
  ACTIVE_INVESTIGATION_STATUSES,
  investigations,
  issues,
  type InvestigationRow,
} from "@/server/db/schema";

import { INVESTIGATION_PIPELINE_VERSION } from "./versions";

/** An investigation whose driver has not reported for this long may be re-dispatched. */
export const INVESTIGATION_STALE_AFTER_MS = 10 * 60 * 1000;

export const investigationStaleCondition = sql`(
  coalesce(${investigations.heartbeatAt}, ${investigations.dispatchedAt}, to_timestamp(0)) < now() - make_interval(secs => ${INVESTIGATION_STALE_AFTER_MS / 1000})
  and coalesce(${investigations.waitingUntil}, to_timestamp(0)) < now() - make_interval(secs => ${INVESTIGATION_STALE_AFTER_MS / 1000})
)`;

export type InvestigationRequestResult =
  | { outcome: "queued"; run: InvestigationRow }
  | { outcome: "already_active"; run: InvestigationRow }
  | { outcome: "issue_missing" };

/**
 * Queues an investigation of an issue, or returns the active one (one per
 * issue, enforced by a partial unique index). Every completed investigation
 * is kept, so a new request adds to the history rather than replacing it.
 */
export async function requestInvestigation(
  db: Executor,
  request: { issueId: number; requestedByUserId?: string | null },
): Promise<InvestigationRequestResult> {
  const [issue] = await db
    .select({
      id: issues.id,
      repositoryId: issues.repositoryId,
      contentSha256: issues.contentSha256,
    })
    .from(issues)
    .where(eq(issues.id, request.issueId));
  if (!issue) return { outcome: "issue_missing" };
  const inserted = await db.execute<{ id: number }>(sql`
    insert into ${investigations} (repository_id, issue_id, trigger, requested_by_user_id, pipeline_version, input_sha256)
    values (${issue.repositoryId}, ${issue.id}, 'manual', ${request.requestedByUserId ?? null}, ${INVESTIGATION_PIPELINE_VERSION}, ${issue.contentSha256})
    on conflict (issue_id) where status in ('queued', 'running') do nothing
    returning id
  `);
  const createdId = inserted.rows[0]?.id;
  const [run] = await db
    .select()
    .from(investigations)
    .where(
      createdId !== undefined
        ? eq(investigations.id, Number(createdId))
        : and(
            eq(investigations.issueId, issue.id),
            inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
          ),
    )
    .limit(1);
  if (!run) throw new Error("Investigation vanished after insert");
  return { outcome: createdId !== undefined ? "queued" : "already_active", run };
}

/** Cancels active investigations of these repositories (tracking stopped, access lost). */
export async function cancelActiveInvestigations(
  db: Executor,
  repositoryIds: readonly number[],
  reason: string,
): Promise<number> {
  if (repositoryIds.length === 0) return 0;
  const cancelled = await db
    .update(investigations)
    .set({
      status: "cancelled",
      errorCode: reason,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(investigations.repositoryId, [...repositoryIds]),
        inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
      ),
    )
    .returning({ id: investigations.id });
  return cancelled.length;
}
