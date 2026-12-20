import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import {
  ACTIVE_TRIAGE_RUN_STATUSES,
  issues,
  issueTriageRuns,
  type IssueTriageRunRow,
  type TriageRunTrigger,
} from "@/server/db/schema";
import { TRIAGE_PIPELINE_VERSION } from "@/server/triage/versions";

/** A triage run whose driver has not reported for this long may be re-dispatched. */
export const TRIAGE_STALE_AFTER_MS = 10 * 60 * 1000;

export const triageStaleCondition = sql`(
  coalesce(${issueTriageRuns.heartbeatAt}, ${issueTriageRuns.dispatchedAt}, to_timestamp(0)) < now() - make_interval(secs => ${TRIAGE_STALE_AFTER_MS / 1000})
  and coalesce(${issueTriageRuns.waitingUntil}, to_timestamp(0)) < now() - make_interval(secs => ${TRIAGE_STALE_AFTER_MS / 1000})
)`;

export type TriageRunRequest = {
  issueId: number;
  trigger: TriageRunTrigger;
  requestedByUserId?: string | null;
  /**
   * Queue even if the latest completed run analysed the same content with
   * the same pipeline version (a manual "Triage again": new candidates may
   * have arrived since).
   */
  force?: boolean;
  /** Ask the model again instead of reusing cached answers (Stage 7 reanalysis). */
  bypassAiCache?: boolean;
};

export type TriageRunRequestResult =
  | { outcome: "queued"; run: IssueTriageRunRow }
  | { outcome: "already_active"; run: IssueTriageRunRow }
  | { outcome: "unchanged"; run: IssueTriageRunRow }
  | { outcome: "issue_missing" };

/**
 * Queues a triage run for an issue, or returns the active one. The partial
 * unique index allows one queued or running run per issue, so concurrent
 * triggers (a webhook and a button) coalesce. Like index runs, the row is
 * the outbox: written in the caller's transaction, dispatched after commit,
 * and picked up by the daily catch-up if dispatch never happened.
 */
export async function requestTriageRun(
  db: Executor,
  request: TriageRunRequest,
): Promise<TriageRunRequestResult> {
  const [issue] = await db
    .select({
      id: issues.id,
      repositoryId: issues.repositoryId,
      contentSha256: issues.contentSha256,
    })
    .from(issues)
    .where(eq(issues.id, request.issueId));
  if (!issue) return { outcome: "issue_missing" };

  if (!request.force) {
    const [latest] = await db
      .select()
      .from(issueTriageRuns)
      .where(
        and(
          eq(issueTriageRuns.issueId, issue.id),
          eq(issueTriageRuns.status, "completed"),
        ),
      )
      .orderBy(desc(issueTriageRuns.id))
      .limit(1);
    if (
      latest &&
      latest.inputSha256 === issue.contentSha256 &&
      latest.pipelineVersion === TRIAGE_PIPELINE_VERSION
    ) {
      return { outcome: "unchanged", run: latest };
    }
  }

  const inserted = await db.execute<{ id: number }>(sql`
    insert into ${issueTriageRuns} (repository_id, issue_id, trigger, requested_by_user_id, pipeline_version, input_sha256, bypass_ai_cache)
    values (${issue.repositoryId}, ${issue.id}, ${request.trigger}, ${request.requestedByUserId ?? null}, ${TRIAGE_PIPELINE_VERSION}, ${issue.contentSha256}, ${request.bypassAiCache ?? false})
    on conflict (issue_id) where status in ('queued', 'running') do nothing
    returning id
  `);
  const createdId = inserted.rows[0]?.id;
  const [run] = await db
    .select()
    .from(issueTriageRuns)
    .where(
      createdId !== undefined
        ? eq(issueTriageRuns.id, Number(createdId))
        : and(
            eq(issueTriageRuns.issueId, issue.id),
            inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
          ),
    )
    .limit(1);
  if (!run) throw new Error("Triage run vanished after insert");
  return { outcome: createdId !== undefined ? "queued" : "already_active", run };
}

/** Cancels active triage runs of these repositories (tracking stopped, access lost). */
export async function cancelActiveTriageRuns(
  db: Executor,
  repositoryIds: readonly number[],
  reason: string,
): Promise<number> {
  if (repositoryIds.length === 0) return 0;
  const cancelled = await db
    .update(issueTriageRuns)
    .set({
      status: "cancelled",
      errorCode: reason,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(issueTriageRuns.repositoryId, [...repositoryIds]),
        inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
      ),
    )
    .returning({ id: issueTriageRuns.id });
  return cancelled.length;
}
