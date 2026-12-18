import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { start } from "workflow/api";

import type { Database } from "@/server/db/client";
import { ACTIVE_INDEX_RUN_STATUSES, indexRuns } from "@/server/db/schema";
import { staleCondition } from "@/server/indexing/runs";
import { logger as defaultLogger, type Logger } from "@/server/shared/logger";
import { indexRepositoryWorkflow } from "@/workflows/index-repository/workflow";

export type StartWorkflow = (indexRunId: number) => Promise<{ runId: string }>;

const startIndexWorkflow: StartWorkflow = (indexRunId) =>
  start(indexRepositoryWorkflow, [indexRunId]);

/**
 * Starts a durable workflow for a queued run, at most once at a time. The
 * UPDATE is the gate: it succeeds for a run never dispatched, or for one
 * whose driver went quiet (crashed, or start() failed after the claim). A
 * re-dispatch clears the old workflow run ID, so if the old driver is in
 * fact still alive, its next step sees it no longer owns the run and stops.
 */
export async function dispatchIndexRun(
  db: Database,
  indexRunId: number,
  options: { startWorkflow?: StartWorkflow; logger?: Logger } = {},
): Promise<{ dispatched: boolean; workflowRunId?: string }> {
  const log = options.logger ?? defaultLogger;
  const claimed = await db
    .update(indexRuns)
    .set({
      dispatchedAt: new Date(),
      workflowRunId: sql`case when ${indexRuns.dispatchedAt} is null then ${indexRuns.workflowRunId} else null end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(indexRuns.id, indexRunId),
        inArray(indexRuns.status, [...ACTIVE_INDEX_RUN_STATUSES]),
        sql`(${indexRuns.dispatchedAt} is null or ${staleCondition})`,
      ),
    )
    .returning({ id: indexRuns.id });
  if (claimed.length === 0) return { dispatched: false };

  try {
    const run = await (options.startWorkflow ?? startIndexWorkflow)(indexRunId);
    // The workflow may already have claimed the run with this same ID.
    await db
      .update(indexRuns)
      .set({ workflowRunId: run.runId })
      .where(and(eq(indexRuns.id, indexRunId), isNull(indexRuns.workflowRunId)));
    log.info("indexing.dispatched", { indexRunId, workflowRunId: run.runId });
    return { dispatched: true, workflowRunId: run.runId };
  } catch (error) {
    log.error("indexing.dispatch_failed", { indexRunId, error });
    // Release the claim so the next trigger or the daily catch-up retries.
    await db
      .update(indexRuns)
      .set({ dispatchedAt: null })
      .where(and(eq(indexRuns.id, indexRunId), isNull(indexRuns.workflowRunId)));
    return { dispatched: false };
  }
}

/** Dispatches each run, logging rather than throwing; used after a commit. */
export async function dispatchIndexRuns(
  db: Database,
  indexRunIds: readonly number[],
  options: { startWorkflow?: StartWorkflow; logger?: Logger } = {},
): Promise<void> {
  for (const id of indexRunIds) {
    await dispatchIndexRun(db, id, options);
  }
}
