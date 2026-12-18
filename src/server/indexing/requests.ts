import "server-only";

import { desc, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { indexRuns } from "@/server/db/schema";
import { findRepositoryForUser } from "@/server/github-app/installations";
import { requestIndexRun } from "@/server/indexing/runs";

export type ManualIndexOutcome =
  "queued" | "already_running" | "not_tracked" | "not_found" | "installation_suspended";

/**
 * "Index now" from /repos: queues a run for a tracked repository the user
 * manages. A repository whose last run failed is queued as a retry. When a
 * run is already active, it is returned so the caller can re-dispatch it if
 * its driver has gone quiet.
 */
export async function requestManualIndexRun(
  db: Database,
  userId: string,
  repositoryId: number,
): Promise<{ outcome: ManualIndexOutcome; indexRunId: number | null }> {
  const repo = await findRepositoryForUser(db, userId, repositoryId);
  if (repo === null) return { outcome: "not_found", indexRunId: null };
  if (repo.selectedAt === null) return { outcome: "not_tracked", indexRunId: null };
  if (repo.installation.suspendedAt !== null) {
    return { outcome: "installation_suspended", indexRunId: null };
  }
  const [last] = await db
    .select({ status: indexRuns.status })
    .from(indexRuns)
    .where(eq(indexRuns.repositoryId, repositoryId))
    .orderBy(desc(indexRuns.id))
    .limit(1);
  const { run, created } = await requestIndexRun(db, {
    repositoryId,
    trigger: last?.status === "failed" ? "retry" : "manual",
    requestedByUserId: userId,
  });
  return { outcome: created ? "queued" : "already_running", indexRunId: run.id };
}
