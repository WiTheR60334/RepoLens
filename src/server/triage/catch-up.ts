import "server-only";

import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  ACTIVE_TRIAGE_RUN_STATUSES,
  githubInstallations,
  issueTriageRuns,
  repositories,
} from "@/server/db/schema";
import { allowedVisibilityCondition } from "@/server/github-app/repository-policy";
import { triageStaleCondition } from "@/server/triage/runs";

export type TriageCatchUpResult = { resumed: number; syncs: number };

/**
 * Daily safety net, run by the same cron as indexing:
 * 1. re-dispatches queued or running triage runs whose workflow never
 *    started or went quiet; they resume from their stored phase;
 * 2. starts an incremental issue sync for every tracked repository, which
 *    catches issues whose webhooks were missed.
 */
export async function runTriageCatchUp(
  db: Database,
  deps: {
    dispatchRuns: (runIds: readonly number[]) => Promise<void>;
    dispatchSync: (repositoryId: number) => Promise<unknown>;
  },
): Promise<TriageCatchUpResult> {
  const stalled = await db
    .select({ id: issueTriageRuns.id })
    .from(issueTriageRuns)
    .where(
      and(
        inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
        or(
          and(
            isNull(issueTriageRuns.dispatchedAt),
            sql`${issueTriageRuns.createdAt} < now() - interval '1 minute'`,
          ),
          triageStaleCondition,
        ),
      ),
    );
  await deps.dispatchRuns(stalled.map((run) => run.id));

  const tracked = await db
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
      ),
    );
  for (const repo of tracked) await deps.dispatchSync(repo.id);
  return { resumed: stalled.length, syncs: tracked.length };
}
