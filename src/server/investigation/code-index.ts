import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { codeChunks, repositoryFiles } from "@/server/db/schema";

import { chunkLines, chunkSearchText } from "./chunking";
import { CHUNKER_VERSION } from "./versions";

/*
 * Keeps code_chunks in step with the repository index. Only files whose
 * blob SHA, path or chunker version changed are chunked again, so an
 * investigation of an unchanged repository does no chunking work. Files
 * removed from the index lose their chunks through the foreign key.
 */

export const CHUNK_FILES_PER_BATCH = 200;

/** Indexed files of a repository whose chunks are missing or stale. */
export async function findFilesNeedingChunks(
  db: Database,
  repositoryId: number,
  limit: number,
): Promise<number[]> {
  const result = await db.execute<{ id: string | number }>(sql`
    select f.id from repository_files f
    where f.repository_id = ${repositoryId}
      and f.status = 'indexed'
      and not exists (
        select 1 from code_chunks c
        where c.file_id = f.id and c.blob_sha = f.blob_sha
          and c.path = f.path and c.chunker_version = ${CHUNKER_VERSION}
      )
    order by f.id
    limit ${limit}
  `);
  return result.rows.map((row) => Number(row.id));
}

/**
 * Chunks one batch of changed files. Returns how many files were chunked;
 * fewer than the batch size means the repository is up to date.
 */
export async function syncCodeChunks(
  db: Database,
  repositoryId: number,
  batchSize = CHUNK_FILES_PER_BATCH,
): Promise<number> {
  const ids = await findFilesNeedingChunks(db, repositoryId, batchSize);
  if (ids.length === 0) return 0;
  const files = await db
    .select({
      id: repositoryFiles.id,
      path: repositoryFiles.path,
      blobSha: repositoryFiles.blobSha,
      commitSha: repositoryFiles.commitSha,
      content: repositoryFiles.content,
    })
    .from(repositoryFiles)
    .where(
      and(
        eq(repositoryFiles.repositoryId, repositoryId),
        inArray(repositoryFiles.id, ids),
      ),
    );
  await db.transaction(async (tx) => {
    await tx.delete(codeChunks).where(inArray(codeChunks.fileId, ids));
    const rows = files.flatMap((file) =>
      chunkLines(file.content ?? "").map((chunk) => ({
        repositoryId,
        fileId: file.id,
        path: file.path,
        blobSha: file.blobSha,
        commitSha: file.commitSha,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        content: chunk.content,
        searchText: chunkSearchText(file.path, chunk.content),
        chunkerVersion: CHUNKER_VERSION,
      })),
    );
    for (let i = 0; i < rows.length; i += 500) {
      await tx.insert(codeChunks).values(rows.slice(i, i + 500));
    }
  });
  return ids.length;
}
