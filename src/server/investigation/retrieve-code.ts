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
 *
 * Keyword ranking (evidence-v2) scores each chunk by the distinct query
 * terms it contains, each weighted by how rare the term is in this
 * repository's chunks (BM25-style inverse document frequency). Repeating a
 * word does not add score, so a file that says "file" and "path" twenty
 * times no longer beats one that matches several informative terms. A term
 * found in the file's path counts PATH_TERM_WEIGHT times; documentation
 * files get DOCS_BOOST when the issue is about documentation.
 *
 * evidence-v3 adds a third list: semantic code search, the chunks nearest
 * to the issue by embedding (code-embeddings.ts). It finds code that does
 * what the issue describes when the issue names no file or identifier. All
 * three lists are fused with RRF, so a chunk found by several of them ranks
 * first, and every hit says which lists found it and at what rank.
 */

export type CodeHit = {
  chunk: CodeChunkRow;
  score: number;
  reasons: string[];
  keywordRank: number | null;
  semanticRank: number | null;
  semanticSimilarity: number | null;
};

/** Nearest chunks by embedding, best first (semanticCodeHits). */
export type SemanticHitInput = { id: number; similarity: number };

const K = 60;

/** A query term found in a chunk's file path counts this many times. */
export const PATH_TERM_WEIGHT = 2;
/** Multiplier for documentation files when the issue is about documentation. */
export const DOCS_BOOST = 1.5;

/** Files treated as documentation for DOCS_BOOST. */
export const DOCUMENTATION_FILE =
  /(^|\/)(readme|changelog|contributing)[^/]*$|\.(md|mdx|markdown|rst|adoc|txt)$/i;
const DOCUMENTATION_FILE_SQL =
  "(^|/)(readme|changelog|contributing)[^/]*$|\\.(md|mdx|markdown|rst|adoc|txt)$";

/** Words that mark an issue as being about documentation. */
const DOCUMENTATION_WORDS = new Set([
  "readme",
  "documentation",
  "docs",
  "doc",
  "typo",
  "typos",
  "spelling",
  "misspelled",
  "wording",
  "tutorial",
  "guide",
  "markdown",
  "changelog",
]);

/** True when the issue's title, summary or components talk about documentation. */
export function isDocumentationQuery(query: InvestigationQuery): boolean {
  const text = [query.title, query.summary ?? "", ...query.components].join(" ");
  return (text.toLowerCase().match(/[a-z]+/g) ?? []).some((word) =>
    DOCUMENTATION_WORDS.has(word),
  );
}

/**
 * BM25-style inverse document frequency: about ln(N) for a term in one
 * chunk, falling towards zero for a term in almost every chunk.
 */
export function termIdf(documentFrequency: number, totalChunks: number): number {
  return Math.log(
    1 + (totalChunks - documentFrequency + 0.5) / (documentFrequency + 0.5),
  );
}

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

export type KeywordHit = { id: number; score: number; matched: string[] };

export async function keywordHits(
  db: Database,
  repositoryId: number,
  terms: readonly string[],
  limit: number,
  options: { documentation: boolean },
): Promise<KeywordHit[]> {
  if (terms.length === 0) return [];
  const termList = sql.join(
    terms.map((term) => sql`(${term}::text)`),
    sql`, `,
  );
  // Document frequency of each term among this repository's chunks. Terms
  // are quoted with quote_literal, so input never becomes tsquery operators.
  const stats = await db.execute<{
    term: string;
    df: string | number;
    n: string | number;
  }>(sql`
    select t.term,
      (select count(*) from code_chunks c
        where c.repository_id = ${repositoryId} and c.search_vector @@ to_tsquery('simple', quote_literal(t.term))) as df,
      (select count(*) from code_chunks c where c.repository_id = ${repositoryId}) as n
    from (values ${termList}) as t(term)
  `);
  const weighted = stats.rows
    .map((row) => ({
      term: row.term,
      idf: termIdf(Number(row.df), Number(row.n)),
      df: Number(row.df),
    }))
    .filter((row) => row.df > 0);
  if (weighted.length === 0) return [];
  const weights = sql.join(
    weighted.map((row) => sql`(${row.term}::text, ${row.idf}::float8)`),
    sql`, `,
  );
  // Path words as chunkSearchText splits them: camelCase, then non-alphanumerics.
  const pathWords = sql`to_tsvector('simple', lower(regexp_replace(regexp_replace(c.path, '([a-z0-9])([A-Z])', '\\1 \\2', 'g'), '([A-Z]+)([A-Z][a-z])', '\\1 \\2', 'g')))`;
  const result = await db.execute<{
    id: string | number;
    score: number;
    matched: string[];
  }>(sql`
    with w(term, idf) as (values ${weights})
    select c.id,
      sum(w.idf * case when ${pathWords} @@ to_tsquery('simple', quote_literal(w.term)) then ${PATH_TERM_WEIGHT}::float8 else 1 end)
        * case when ${options.documentation} and c.path ~* ${DOCUMENTATION_FILE_SQL} then ${DOCS_BOOST}::float8 else 1 end as score,
      array_agg(w.term order by w.idf desc, w.term) as matched
    from code_chunks c
    join w on c.search_vector @@ to_tsquery('simple', quote_literal(w.term))
    where c.repository_id = ${repositoryId}
    group by c.id
    order by score desc, c.id
    limit ${limit}
  `);
  return result.rows.map((row) => ({
    id: Number(row.id),
    score: Number(row.score),
    matched: row.matched,
  }));
}

function emptyHit(chunk: CodeChunkRow): CodeHit {
  return {
    chunk,
    score: 0,
    reasons: [],
    keywordRank: null,
    semanticRank: null,
    semanticSimilarity: null,
  };
}

export async function searchCode(
  db: Database,
  repositoryId: number,
  query: InvestigationQuery,
  options: { limit: number; perFile?: number; semantic?: readonly SemanticHitInput[] },
): Promise<CodeHit[]> {
  const perFile = options.perFile ?? 2;
  const semantic = options.semantic ?? [];
  const [mentioned, keyword] = await Promise.all([
    pathMentionHits(db, repositoryId, query),
    keywordHits(db, repositoryId, codeSearchTerms(query), 40, {
      documentation: isDocumentationQuery(query),
    }),
  ]);
  const fetchIds = [...new Set([...keyword, ...semantic].map((hit) => hit.id))];
  const keywordRows =
    fetchIds.length > 0
      ? await db
          .select()
          .from(codeChunks)
          .where(
            and(
              eq(codeChunks.repositoryId, repositoryId),
              inArray(codeChunks.id, fetchIds),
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
        semanticRank: null,
        semanticSimilarity: null,
      });
  });
  keyword.forEach((hit, index) => {
    const row = rowsById.get(hit.id);
    if (!row) return;
    const entry = hits.get(row.id) ?? emptyHit(row);
    entry.score += 1 / (K + index + 1);
    entry.keywordRank = index + 1;
    entry.reasons.push(
      `keyword match #${index + 1} (${hit.matched.slice(0, 4).join(", ")})`,
    );
    hits.set(row.id, entry);
  });
  semantic.forEach((hit, index) => {
    const row = rowsById.get(hit.id);
    if (!row) return;
    const entry = hits.get(row.id) ?? emptyHit(row);
    entry.score += 1 / (K + index + 1);
    entry.semanticRank = index + 1;
    entry.semanticSimilarity = Number(hit.similarity.toFixed(4));
    entry.reasons.push(
      `semantic match #${index + 1} (similarity ${hit.similarity.toFixed(2)})`,
    );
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
