import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { start } from "workflow/api";

import type { Database } from "@/server/db/client";
import { ACTIVE_TRIAGE_RUN_STATUSES, issueTriageRuns } from "@/server/db/schema";
import { logger as defaultLogger, type Logger } from "@/server/shared/logger";
import { triageStaleCondition } from "@/server/triage/runs";
import { isIssueSyncIdle } from "@/server/triage/sync";
import { syncRepositoryIssuesWorkflow } from "@/workflows/sync-issues/workflow";
import { triageIssueWorkflow } from "@/workflows/triage-issue/workflow";

export type StartTriageWorkflow = (runId: number) => Promise<{ runId: string }>;
export type StartSyncWorkflow = (repositoryId: number) => Promise<{ runId: string }>;

const startTriageWorkflow: StartTriageWorkflow = (runId) =>
  start(triageIssueWorkflow, [runId]);
const startSyncWorkflow: StartSyncWorkflow = (repositoryId) =>
  start(syncRepositoryIssuesWorkflow, [repositoryId]);

/**
 * Starts a workflow for a queued triage run, at most once at a time, the
 * same way index runs are dispatched: the UPDATE is the gate, and a
 * re-dispatch of a run whose driver went quiet clears the old lease.
 */
export async function dispatchTriageRun(
  db: Database,
  runId: number,
  options: { startWorkflow?: StartTriageWorkflow; logger?: Logger } = {},
): Promise<{ dispatched: boolean; workflowRunId?: string }> {
  const log = options.logger ?? defaultLogger;
  const claimed = await db
    .update(issueTriageRuns)
    .set({
      dispatchedAt: new Date(),
      workflowRunId: sql`case when ${issueTriageRuns.dispatchedAt} is null then ${issueTriageRuns.workflowRunId} else null end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(issueTriageRuns.id, runId),
        inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
        sql`(${issueTriageRuns.dispatchedAt} is null or ${triageStaleCondition})`,
      ),
    )
    .returning({ id: issueTriageRuns.id });
  if (claimed.length === 0) return { dispatched: false };

  try {
    const run = await (options.startWorkflow ?? startTriageWorkflow)(runId);
    await db
      .update(issueTriageRuns)
      .set({ workflowRunId: run.runId })
      .where(and(eq(issueTriageRuns.id, runId), isNull(issueTriageRuns.workflowRunId)));
    log.info("triage.dispatched", { runId, workflowRunId: run.runId });
    return { dispatched: true, workflowRunId: run.runId };
  } catch (error) {
    log.error("triage.dispatch_failed", { runId, error });
    await db
      .update(issueTriageRuns)
      .set({ dispatchedAt: null })
      .where(and(eq(issueTriageRuns.id, runId), isNull(issueTriageRuns.workflowRunId)));
    return { dispatched: false };
  }
}

export async function dispatchTriageRuns(
  db: Database,
  runIds: readonly number[],
  options: { startWorkflow?: StartTriageWorkflow; logger?: Logger } = {},
): Promise<void> {
  for (const id of runIds) await dispatchTriageRun(db, id, options);
}

/**
 * Starts an issue sync unless one is already running. The workflow claims
 * the lease itself, so a rare double start ends with one of them stopping.
 */
export async function dispatchIssueSync(
  db: Database,
  repositoryId: number,
  options: { startWorkflow?: StartSyncWorkflow; logger?: Logger } = {},
): Promise<{ dispatched: boolean }> {
  const log = options.logger ?? defaultLogger;
  if (!(await isIssueSyncIdle(db, repositoryId))) return { dispatched: false };
  try {
    const run = await (options.startWorkflow ?? startSyncWorkflow)(repositoryId);
    log.info("triage.sync_dispatched", { repositoryId, workflowRunId: run.runId });
    return { dispatched: true };
  } catch (error) {
    log.error("triage.sync_dispatch_failed", { repositoryId, error });
    return { dispatched: false };
  }
}
