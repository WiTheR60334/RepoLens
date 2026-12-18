import "server-only";

import { inArray, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import { indexRuns, repositoryFiles, type IndexRunRow } from "@/server/db/schema";

export type RepositoryIndexStatus = {
  /** Most recent run, whatever its status. */
  latestRun: IndexRunRow | null;
  indexedFiles: number;
  skippedFiles: number;
  indexedBytes: number;
};

/** Latest run and stored file counts for each repository, for the /repos page. */
export async function getIndexStatuses(
  db: Executor,
  repositoryIds: readonly number[],
): Promise<Map<number, RepositoryIndexStatus>> {
  const statuses = new Map<number, RepositoryIndexStatus>();
  if (repositoryIds.length === 0) return statuses;
  const ids = [...repositoryIds];

  const latest = await db
    .selectDistinctOn([indexRuns.repositoryId])
    .from(indexRuns)
    .where(inArray(indexRuns.repositoryId, ids))
    .orderBy(indexRuns.repositoryId, sql`${indexRuns.id} desc`);
  const counts = await db
    .select({
      repositoryId: repositoryFiles.repositoryId,
      indexed: sql<number>`count(*) filter (where ${repositoryFiles.status} = 'indexed')::int`,
      skipped: sql<number>`count(*) filter (where ${repositoryFiles.status} = 'skipped')::int`,
      bytes: sql<number>`coalesce(sum(${repositoryFiles.sizeBytes}) filter (where ${repositoryFiles.status} = 'indexed'), 0)::bigint`,
    })
    .from(repositoryFiles)
    .where(inArray(repositoryFiles.repositoryId, ids))
    .groupBy(repositoryFiles.repositoryId);

  for (const id of ids) {
    const run = latest.find((row) => row.repositoryId === id) ?? null;
    const count = counts.find((row) => row.repositoryId === id);
    statuses.set(id, {
      latestRun: run,
      indexedFiles: count?.indexed ?? 0,
      skippedFiles: count?.skipped ?? 0,
      indexedBytes: Number(count?.bytes ?? 0),
    });
  }
  return statuses;
}
