import "server-only";

import { sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import type { MissingReference } from "@/server/db/schema";

import type { NamedReference } from "./query";

/*
 * Checks the names an issue relies on (file paths, specific identifiers)
 * against the repository index. A name that is not found is reported in the
 * investigation as "not found in the indexed repository": that is a fact
 * about the index, not proof that the thing does not exist. It may live in
 * another repository, in a file the indexing policy excluded or could not
 * read, or be spelled differently in the code. Nothing is ever substituted
 * for a missing name.
 *
 * Identifiers are matched against code_chunks.search_vector, which holds
 * every identifier of every indexed chunk, lowercased and whole (see
 * chunkSearchText), so the check is exact and uses the GIN index. Paths are
 * matched against repository_files, including files kept as "skipped".
 */

export type IndexSummary = { fileCount: number; commitSha: string | null };

export async function indexSummary(
  db: Database,
  repositoryId: number,
  commitSha: string | null,
): Promise<IndexSummary> {
  const result = await db.execute<{ n: string | number }>(
    sql`select count(*) as n from repository_files where repository_id = ${repositoryId}`,
  );
  return { fileCount: Number(result.rows[0]?.n ?? 0), commitSha };
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function findMissingReferences(
  db: Database,
  repositoryId: number,
  references: readonly NamedReference[],
): Promise<MissingReference[]> {
  const missing: MissingReference[] = [];
  for (const reference of references) {
    let found: boolean;
    if (reference.kind === "path") {
      const path = reference.value.replace(/^\.?\//, "");
      const result = await db.execute<{ found: boolean }>(sql`
        select exists (
          select 1 from repository_files f
          where f.repository_id = ${repositoryId}
            and (f.path = ${path} or f.path like ${`%/${escapeLike(path)}`})
        ) as found
      `);
      found = Boolean(result.rows[0]?.found);
    } else {
      const result = await db.execute<{ found: boolean }>(sql`
        select exists (
          select 1 from code_chunks c
          where c.repository_id = ${repositoryId}
            and c.search_vector @@ to_tsquery('simple', quote_literal(${reference.value.toLowerCase()}))
        ) as found
      `);
      found = Boolean(result.rows[0]?.found);
    }
    if (!found) missing.push({ kind: reference.kind, value: reference.value });
  }
  return missing;
}

/** The limitation shown when named references were not found. */
export function missingReferenceLimitation(
  missing: readonly MissingReference[],
  index: IndexSummary | null,
): string | null {
  if (missing.length === 0) return null;
  const names = missing.map((ref) => `"${ref.value}"`).join(", ");
  const scope = index
    ? ` (${index.fileCount} files${index.commitSha ? ` at commit ${index.commitSha.slice(0, 7)}` : ""})`
    : "";
  const plural = missing.length > 1;
  return `${names} ${plural ? "are" : "is"} named in the issue but ${plural ? "were" : "was"} not found in the indexed repository${scope}. This does not prove ${plural ? "they do" : "it does"} not exist: ${plural ? "they" : "it"} may live in another repository, in a file RepoLens excluded or could not index, or be spelled differently. Anything said about ${plural ? "them" : "it"} comes from the issue report, not from inspected code.`;
}
