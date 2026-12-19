import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { codeChunks, type CodeChunkRow } from "@/server/db/schema";

import { identifierWords } from "./chunking";
import type { InvestigationQuery } from "./query";

/*
 * Source-code retrieval for an investigation, over code_chunks:
 *  1. paths and line numbers named in the issue (stack traces, links);
 *  2. keyword search with Postgres full-text search ('simple' config, so
 *     identifiers are matched as written and split into words);
 * fused with reciprocal rank fusion, at most two excerpts per file.
 * Semantic code search with embeddings is planned for code search (Stage 6);
 * the lexical signals here are cheap, need no model calls and are exact.
 */

export type CodeHit = {
  chunk: CodeChunkRow;
  score: number;
  reasons: string[];
  keywordRank: number | null;
};

const K = 60;

export function codeSearchTerms(query: InvestigationQuery): string[] {
  const terms = new Set<string>();
  for (const identifier of query.identifiers) {
    terms.add(identifier.toLowerCase());
    for (const word of identifierWords(identifier)) terms.add(word);
  }
  for (const component of query.components) {
    for (const word of identifierWords(component)) terms.add(word);
  }
  for (const word of query.keywords.slice(0, 25)) terms.add(word);
  return [...terms].filter((term) => /^[a-z0-9_$]{3,60}$/.test(term)).slice(0, 60);
}

async function pathMentionHits(
  db: Database,
  repositoryId: number,
  query: InvestigationQuery,
): Promise<{ chunk: CodeChunkRow; reason: string }[]> {
  const out: { chunk: CodeChunkRow; reason: string }[] = [];
  for (const mention of query.pathMentions.slice(0, 10)) {
    const rows = await db
      .select()
      .from(codeChunks)
      .where(
        and(
          eq(codeChunks.repositoryId, repositoryId),
          or(
            eq(codeChunks.path, mention.path),
            sql`${codeChunks.path} like ${`%/${mention.path.replace(/[\\%_]/g, (c) => `\\${c}`)}`}`,
          ),
        ),
      )
      .orderBy(asc(codeChunks.path), asc(codeChunks.startLine))
      .limit(200);
    if (rows.length === 0) continue;
    // Prefer the shortest matching path (the most specific match).
    const path = rows.map((row) => row.path).sort((a, b) => a.length - b.length)[0]!;
    const ofPath = rows.filter((row) => row.path === path);
    const hit =
      mention.line !== null
        ? ofPath.find(
            (row) => mention.line! >= row.startLine && mention.line! <= row.endLine,
          )
        : ofPath[0];
    if (hit) {
      out.push({
        chunk: hit,
        reason:
          mention.line !== null
            ? `named in the issue (${mention.path}:${mention.line})`
            : `file named in the issue (${mention.path})`,
      });
    }
  }
  return out;
}

async function keywordHits(
  db: Database,
  repositoryId: number,
  terms: readonly string[],
  limit: number,
): Promise<{ id: number; score: number }[]> {
  if (terms.length === 0) return [];
  const expr = terms.map((term) => `'${term.replace(/'/g, "")}'`).join(" | ");
  const result = await db.execute<{ id: string | number; score: number }>(sql`
    select c.id, ts_rank_cd(c.search_vector, to_tsquery('simple', ${expr}), 32) as score
    from code_chunks c
    where c.repository_id = ${repositoryId}
      and c.search_vector @@ to_tsquery('simple', ${expr})
    order by score desc, c.id
    limit ${limit}
  `);
  return result.rows.map((row) => ({ id: Number(row.id), score: Number(row.score) }));
}

export async function searchCode(
  db: Database,
  repositoryId: number,
  query: InvestigationQuery,
  options: { limit: number; perFile?: number },
): Promise<CodeHit[]> {
  const perFile = options.perFile ?? 2;
  const [mentioned, keyword] = await Promise.all([
    pathMentionHits(db, repositoryId, query),
    keywordHits(db, repositoryId, codeSearchTerms(query), 40),
  ]);
  const keywordRows =
    keyword.length > 0
      ? await db
          .select()
          .from(codeChunks)
          .where(
            inArray(
              codeChunks.id,
              keyword.map((hit) => hit.id),
            ),
          )
      : [];
  const rowsById = new Map(keywordRows.map((row) => [row.id, row]));

  const hits = new Map<number, CodeHit>();
  mentioned.forEach(({ chunk, reason }, index) => {
    const existing = hits.get(chunk.id);
    if (existing) existing.reasons.push(reason);
    else
      hits.set(chunk.id, {
        chunk,
        score: 2 / (K + index + 1),
        reasons: [reason],
        keywordRank: null,
      });
  });
  keyword.forEach((hit, index) => {
    const row = rowsById.get(hit.id);
    if (!row) return;
    const entry =
      hits.get(row.id) ??
      ({ chunk: row, score: 0, reasons: [], keywordRank: null } satisfies CodeHit);
    entry.score += 1 / (K + index + 1);
    entry.keywordRank = index + 1;
    entry.reasons.push(`keyword match #${index + 1}`);
    hits.set(row.id, entry);
  });

  const perPath = new Map<string, number>();
  return [...hits.values()]
    .sort((a, b) => b.score - a.score || a.chunk.id - b.chunk.id)
    .filter((hit) => {
      const count = perPath.get(hit.chunk.path) ?? 0;
      if (count >= perFile) return false;
      perPath.set(hit.chunk.path, count + 1);
      return true;
    })
    .slice(0, options.limit);
}
