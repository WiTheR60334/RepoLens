import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import { issues, issueTriageRuns } from "@/server/db/schema";
import {
  DEFAULT_FUSION_OPTIONS,
  fuseCandidates,
  type CandidateMetadata,
  type FusedCandidate,
  type FusionOptions,
  type KeywordHit,
  type VectorHit,
} from "@/server/triage/fusion";

/*
 * Hybrid candidate retrieval for one issue, always within one repository:
 *  1. vector: nearest issue embeddings by cosine distance (pgvector, exact
 *     scan; an HNSW index can be added when repositories grow);
 *  2. keyword: Postgres full-text search over title (weight A) and body
 *     (weight B) with an OR query built from the title and the extracted
 *     symptoms, components and error messages;
 *  3. exact error text: candidates whose body contains one of the issue's
 *     error messages verbatim.
 * The lists are fused in fusion.ts.
 */

export const RETRIEVAL_LIST_LIMIT = 25;

export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.map((v) => (Number.isFinite(v) ? v : 0)).join(",")}]`;
}

export type RetrievalQuery = {
  repositoryId: number;
  issueId: number;
  embedding: readonly number[] | null;
  embeddingModel: string;
  embeddingDimensions: number;
  /** Free text for keyword search. */
  keywordText: string;
  errorMessages: readonly string[];
  labels: readonly string[];
  components: readonly string[];
  /** Only consider issues opened before this time (evaluation uses this). */
  createdBefore?: Date | null;
};

export async function vectorSearch(
  db: Executor,
  query: RetrievalQuery,
  limit = RETRIEVAL_LIST_LIMIT,
): Promise<VectorHit[]> {
  if (query.embedding === null) return [];
  const literal = toVectorLiteral(query.embedding);
  const result = await db.execute<{ issue_id: string | number; similarity: number }>(sql`
    select e.issue_id, 1 - (e.embedding <=> ${literal}::vector) as similarity
    from issue_embeddings e
    join issues i on i.id = e.issue_id
    where e.repository_id = ${query.repositoryId}
      and e.model = ${query.embeddingModel}
      and e.dimensions = ${query.embeddingDimensions}
      and e.issue_id <> ${query.issueId}
      ${query.createdBefore ? sql`and i.github_created_at < ${query.createdBefore}` : sql``}
    order by e.embedding <=> ${literal}::vector, e.issue_id
    limit ${limit}
  `);
  return result.rows.map((row) => ({
    issueId: Number(row.issue_id),
    similarity: Number(Number(row.similarity).toFixed(4)),
  }));
}

export async function keywordSearch(
  db: Executor,
  query: RetrievalQuery,
  limit = RETRIEVAL_LIST_LIMIT,
): Promise<KeywordHit[]> {
  if (query.keywordText.trim() === "") return [];
  // OR of the query's lexemes, each quoted so punctuation cannot break
  // to_tsquery. Ranked by cover density, normalised to 0..1.
  const result = await db.execute<{ id: string | number; score: number }>(sql`
    with terms as (
      select string_agg(quote_literal(lexeme), ' | ') as expr
      from unnest(tsvector_to_array(to_tsvector('english', ${query.keywordText}))) as lexeme
      where lexeme !~ '[\\\\]' and length(lexeme) between 2 and 60
    ),
    q as (
      select to_tsquery('english', expr) as query from terms where expr is not null
    )
    select i.id, ts_rank_cd(i.search_vector, q.query, 32) as score
    from issues i, q
    where i.repository_id = ${query.repositoryId}
      and i.id <> ${query.issueId}
      and i.search_vector @@ q.query
      ${query.createdBefore ? sql`and i.github_created_at < ${query.createdBefore}` : sql``}
    order by score desc, i.id
    limit ${limit}
  `);
  return result.rows.map((row) => ({
    issueId: Number(row.id),
    score: Number(Number(row.score).toFixed(4)),
  }));
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function errorMessageSearch(
  db: Executor,
  query: RetrievalQuery,
  limit = 10,
): Promise<number[]> {
  const needles = [...new Set(query.errorMessages)]
    .map((message) => message.trim())
    .filter((message) => message.length >= 12)
    .slice(0, 3);
  if (needles.length === 0) return [];
  const matches = sql.join(
    needles.map(
      (needle) =>
        sql`(i.body ilike ${`%${escapeLike(needle)}%`} or i.title ilike ${`%${escapeLike(needle)}%`})`,
    ),
    sql` or `,
  );
  const result = await db.execute<{ id: string | number }>(sql`
    select i.id from issues i
    where i.repository_id = ${query.repositoryId}
      and i.id <> ${query.issueId}
      and (${matches})
      ${query.createdBefore ? sql`and i.github_created_at < ${query.createdBefore}` : sql``}
    order by i.github_created_at
    limit ${limit}
  `);
  return result.rows.map((row) => Number(row.id));
}

/** Labels, and components from each candidate's latest completed triage. */
export async function loadCandidateMetadata(
  db: Executor,
  issueIds: readonly number[],
): Promise<Map<number, CandidateMetadata>> {
  const map = new Map<number, CandidateMetadata>();
  if (issueIds.length === 0) return map;
  const rows = await db
    .select({ id: issues.id, labels: issues.labels })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]));
  for (const row of rows)
    map.set(row.id, { issueId: row.id, labels: row.labels, components: [] });
  const runs = await db
    .selectDistinctOn([issueTriageRuns.issueId], {
      issueId: issueTriageRuns.issueId,
      components: issueTriageRuns.components,
    })
    .from(issueTriageRuns)
    .where(
      and(
        inArray(issueTriageRuns.issueId, [...issueIds]),
        eq(issueTriageRuns.status, "completed"),
      ),
    )
    .orderBy(issueTriageRuns.issueId, desc(issueTriageRuns.id));
  for (const run of runs) {
    const entry = map.get(run.issueId);
    if (entry) entry.components = run.components ?? [];
  }
  return map;
}

export type RetrievalResult = {
  candidates: FusedCandidate[];
  vectorHits: number;
  keywordHits: number;
  errorHits: number;
};

export async function retrieveCandidates(
  db: Executor,
  query: RetrievalQuery,
  options: Partial<FusionOptions> = {},
): Promise<RetrievalResult> {
  const [vector, keyword, errorMatches] = await Promise.all([
    vectorSearch(db, query),
    keywordSearch(db, query),
    errorMessageSearch(db, query),
  ]);
  const ids = [
    ...new Set([
      ...vector.map((h) => h.issueId),
      ...keyword.map((h) => h.issueId),
      ...errorMatches,
    ]),
  ];
  const metadata = await loadCandidateMetadata(db, ids);
  const candidates = fuseCandidates(
    {
      vector,
      keyword,
      errorMatches,
      metadata,
      issueLabels: query.labels,
      issueComponents: query.components,
    },
    { ...DEFAULT_FUSION_OPTIONS, ...options },
  );
  return {
    candidates,
    vectorHits: vector.length,
    keywordHits: keyword.length,
    errorHits: errorMatches.length,
  };
}
