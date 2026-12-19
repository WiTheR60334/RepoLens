import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { start } from "workflow/api";

import type { Database } from "@/server/db/client";
import { ACTIVE_INVESTIGATION_STATUSES, investigations } from "@/server/db/schema";
import { logger as defaultLogger, type Logger } from "@/server/shared/logger";
import { investigateIssueWorkflow } from "@/workflows/investigate-issue/workflow";

import { investigationStaleCondition } from "./runs";

export type StartInvestigationWorkflow = (id: number) => Promise<{ runId: string }>;

const startWorkflow: StartInvestigationWorkflow = (id) =>
  start(investigateIssueWorkflow, [id]);

/**
 * Starts a workflow for a queued investigation, at most once at a time, the
 * same way triage runs are dispatched: the UPDATE is the gate, and a
 * re-dispatch of a run whose driver went quiet clears the old lease.
 */
export async function dispatchInvestigation(
  db: Database,
  id: number,
  options: { startWorkflow?: StartInvestigationWorkflow; logger?: Logger } = {},
): Promise<{ dispatched: boolean; workflowRunId?: string }> {
  const log = options.logger ?? defaultLogger;
  const claimed = await db
    .update(investigations)
    .set({
      dispatchedAt: new Date(),
      workflowRunId: sql`case when ${investigations.dispatchedAt} is null then ${investigations.workflowRunId} else null end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(investigations.id, id),
        inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
        sql`(${investigations.dispatchedAt} is null or ${investigationStaleCondition})`,
      ),
    )
    .returning({ id: investigations.id });
  if (claimed.length === 0) return { dispatched: false };
  try {
    const run = await (options.startWorkflow ?? startWorkflow)(id);
    await db
      .update(investigations)
      .set({ workflowRunId: run.runId })
      .where(and(eq(investigations.id, id), isNull(investigations.workflowRunId)));
    log.info("investigation.dispatched", { id, workflowRunId: run.runId });
    return { dispatched: true, workflowRunId: run.runId };
  } catch (error) {
    log.error("investigation.dispatch_failed", { id, error });
    await db
      .update(investigations)
      .set({ dispatchedAt: null })
      .where(and(eq(investigations.id, id), isNull(investigations.workflowRunId)));
    return { dispatched: false };
  }
}

/** Daily safety net: re-dispatches investigations that never started or went quiet. */
export async function resumeStalledInvestigations(
  db: Database,
  options: { startWorkflow?: StartInvestigationWorkflow; logger?: Logger } = {},
): Promise<number> {
  const stalled = await db
    .select({ id: investigations.id })
    .from(investigations)
    .where(
      and(
        inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
        sql`((${investigations.dispatchedAt} is null and ${investigations.createdAt} < now() - interval '1 minute') or ${investigationStaleCondition})`,
      ),
    );
  for (const run of stalled) await dispatchInvestigation(db, run.id, options);
  return stalled.length;
}
