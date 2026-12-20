import "server-only";

import { and, eq, sql } from "drizzle-orm";

import type { AiCallContext, AiGateway } from "@/server/ai/gateway";
import { sha256 } from "@/server/ai/gateway";
import type { Database } from "@/server/db/client";
import { CODE_EMBEDDING_DIMENSIONS, codeChunkEmbeddings } from "@/server/db/schema";

/*
 * Vectors of code chunks for semantic code search (evidence-v3).
 *
 * Chunks are embedded as RETRIEVAL_DOCUMENT and the issue as
 * CODE_RETRIEVAL_QUERY, the pairing Gemini documents for searching code with
 * a natural-language query (gemini-embedding-001, 768 dimensions, decision
 * D5). The embedded text is the file path and the chunk's lines, capped so
 * it stays within the model's 2,048-token input limit.
 *
 * Embedding is lazy and incremental: an investigation embeds the chunks of
 * its repository that have no vector yet, at most MAX_CODE_EMBED_REQUESTS
 * requests at a time. Chunks are cut again only when their file changes, and
 * a re-cut chunk loses its vector through the foreign key, so an unchanged
 * repository costs no embedding requests. Semantic search then uses whatever
 * is embedded, and the investigation records how much that was.
 */

export const CODE_EMBEDDING_TASK_TYPE = "RETRIEVAL_DOCUMENT" as const;
export const CODE_QUERY_TASK_TYPE = "CODE_RETRIEVAL_QUERY" as const;

/** Texts per embedding request (Gemini accepts at most 100). */
export const CODE_EMBED_BATCH_SIZE = 100;
/**
 * Embedding requests one investigation step may spend on code chunks. 10
 * requests cover 1,000 chunks (ESD has 388); a larger repository is covered
 * over several investigations rather than in one burst of free-tier quota.
 */
export const MAX_CODE_EMBED_REQUESTS = 10;
/**
 * Characters of a chunk that are embedded. Code averages 3 to 4 characters a
 * token, so 6,000 characters stay under the 2,048-token input limit.
 */
export const MAX_EMBEDDED_CHUNK_CHARS = 6_000;
/** Characters of the issue embedded as the code search query. */
export const MAX_QUERY_CHARS = 6_000;

/** Version of codeEmbeddingText's format. Bump it to embed every chunk again. */
export const CODE_EMBED_TEXT_VERSION = "c1";

/** The exact text embedded for a chunk. */
export function codeEmbeddingText(chunk: {
  path: string;
  startLine: number;
  endLine: number;
  content: string;
}): string {
  return `File: ${chunk.path} (lines ${chunk.startLine}-${chunk.endLine})\n${chunk.content}`.slice(
    0,
    MAX_EMBEDDED_CHUNK_CHARS,
  );
}

/** Hash stored with a vector: the embedded text and its format version. */
export function codeEmbeddingSourceKey(text: string): string {
  return `${sha256(text)}:${CODE_EMBED_TEXT_VERSION}`;
}

/**
 * The query embedded for semantic code search: what the issue says is wrong,
 * in the reporter's words and the triage's summary. Comments are included
 * after the issue itself, so a long thread cannot push the body out.
 */
export function codeQueryText(input: {
  title: string;
  body: string;
  summary: string | null;
  symptoms: readonly string[];
  components: readonly string[];
  errorMessages: readonly string[];
  comments: readonly string[];
}): string {
  const parts = [
    input.title,
    input.summary ?? "",
    input.symptoms.length > 0 ? `Symptoms: ${input.symptoms.join("; ")}` : "",
    input.components.length > 0 ? `Components: ${input.components.join(", ")}` : "",
    input.errorMessages.length > 0 ? `Errors: ${input.errorMessages.join("\n")}` : "",
    input.body,
    ...input.comments,
  ];
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n")
    .slice(0, MAX_QUERY_CHARS);
}

type ChunkToEmbed = {
  id: number;
  path: string;
  startLine: number;
  endLine: number;
  content: string;
};

/** Chunks of a repository with no vector (or a stale one) for `model`. */
export async function findChunksNeedingEmbedding(
  db: Database,
  repositoryId: number,
  model: string,
  limit: number,
): Promise<ChunkToEmbed[]> {
  const result = await db.execute<{
    id: string | number;
    path: string;
    start_line: number;
    end_line: number;
    content: string;
  }>(sql`
    select c.id, c.path, c.start_line, c.end_line, c.content
    from code_chunks c
    where c.repository_id = ${repositoryId}
      and not exists (
        select 1 from code_chunk_embeddings e
        where e.chunk_id = c.id and e.model = ${model}
          and e.dimensions = ${CODE_EMBEDDING_DIMENSIONS}
          and e.source_sha256 like ${`%:${CODE_EMBED_TEXT_VERSION}`}
      )
    order by c.id
    limit ${limit}
  `);
  return result.rows.map((row) => ({
    id: Number(row.id),
    path: row.path,
    startLine: row.start_line,
    endLine: row.end_line,
    content: row.content,
  }));
}

/** Embeds one batch of chunks (one provider request) and stores the vectors. */
export async function embedCodeChunks(
  db: Database,
  gateway: AiGateway,
  repositoryId: number,
  model: string,
  batch: readonly ChunkToEmbed[],
  context: AiCallContext,
): Promise<number> {
  if (batch.length === 0) return 0;
  const texts = batch.map((chunk) => codeEmbeddingText(chunk));
  const vectors = await gateway.embed({
    model,
    texts,
    dimensions: CODE_EMBEDDING_DIMENSIONS,
    taskType: CODE_EMBEDDING_TASK_TYPE,
    context,
  });
  const rows = batch.flatMap((chunk, index) => {
    const embedding = vectors[index];
    const text = texts[index];
    if (!embedding || text === undefined) return [];
    return [
      {
        chunkId: chunk.id,
        repositoryId,
        model,
        dimensions: CODE_EMBEDDING_DIMENSIONS,
        taskType: CODE_EMBEDDING_TASK_TYPE,
        sourceSha256: codeEmbeddingSourceKey(text),
        embedding,
      },
    ];
  });
  if (rows.length === 0) return 0;
  // A chunk deleted meanwhile (its file changed) fails the foreign key; insert
  // only chunks that still exist, so a concurrent re-index cannot fail the step.
  await db.transaction(async (tx) => {
    for (const row of rows) {
      await tx.execute(sql`
        insert into code_chunk_embeddings
          (chunk_id, repository_id, model, dimensions, task_type, source_sha256, embedding)
        select ${row.chunkId}, ${row.repositoryId}, ${row.model}, ${row.dimensions},
          ${row.taskType}, ${row.sourceSha256}, ${JSON.stringify(row.embedding)}::vector
        where exists (select 1 from code_chunks where id = ${row.chunkId})
        on conflict (chunk_id, model, dimensions) do update set
          task_type = excluded.task_type,
          source_sha256 = excluded.source_sha256,
          embedding = excluded.embedding,
          created_at = now()
      `);
    }
  });
  return rows.length;
}

export type CodeEmbeddingProgress = {
  requests: number;
  embedded: number;
  /** True when every chunk of the repository has a vector for the model. */
  complete: boolean;
};

/**
 * Embeds missing chunk vectors, up to `maxRequests` requests. Provider errors
 * are thrown to the caller, after the batches before them were stored.
 */
export async function syncCodeEmbeddings(
  db: Database,
  gateway: AiGateway,
  repositoryId: number,
  model: string,
  context: AiCallContext,
  options: {
    maxRequests?: number;
    batchSize?: number;
    onRequest?: () => Promise<void>;
  } = {},
): Promise<CodeEmbeddingProgress> {
  const maxRequests = options.maxRequests ?? MAX_CODE_EMBED_REQUESTS;
  const batchSize = options.batchSize ?? CODE_EMBED_BATCH_SIZE;
  let requests = 0;
  let embedded = 0;
  while (requests < maxRequests) {
    const batch = await findChunksNeedingEmbedding(db, repositoryId, model, batchSize);
    if (batch.length === 0) return { requests, embedded, complete: true };
    embedded += await embedCodeChunks(db, gateway, repositoryId, model, batch, context);
    requests++;
    await options.onRequest?.();
  }
  const remaining = await findChunksNeedingEmbedding(db, repositoryId, model, 1);
  return { requests, embedded, complete: remaining.length === 0 };
}

/** Chunks of the repository with a current vector for `model`, and all chunks. */
export async function codeEmbeddingCoverage(
  db: Database,
  repositoryId: number,
  model: string,
): Promise<{ embeddedChunks: number; totalChunks: number }> {
  const result = await db.execute<{ embedded: string | number; total: string | number }>(
    sql`
    select
      (select count(*) from code_chunks c
        join code_chunk_embeddings e on e.chunk_id = c.id
        where c.repository_id = ${repositoryId} and e.model = ${model}
          and e.dimensions = ${CODE_EMBEDDING_DIMENSIONS}
          and e.source_sha256 like ${`%:${CODE_EMBED_TEXT_VERSION}`}) as embedded,
      (select count(*) from code_chunks c where c.repository_id = ${repositoryId}) as total
  `,
  );
  const row = result.rows[0];
  return {
    embeddedChunks: Number(row?.embedded ?? 0),
    totalChunks: Number(row?.total ?? 0),
  };
}

export type SemanticCodeHit = { id: number; similarity: number };

/**
 * Nearest chunks to the query vector by cosine similarity, over the chunks
 * of one repository embedded with the same model and size. Vectors are
 * L2-normalised, so cosine distance orders them the same as dot product.
 */
export async function semanticCodeHits(
  db: Database,
  repositoryId: number,
  model: string,
  queryVector: readonly number[],
  limit: number,
): Promise<SemanticCodeHit[]> {
  const vector = JSON.stringify(queryVector);
  const rows = await db
    .select({
      id: codeChunkEmbeddings.chunkId,
      similarity: sql<number>`1 - (${codeChunkEmbeddings.embedding} <=> ${vector}::vector)`,
    })
    .from(codeChunkEmbeddings)
    .where(
      and(
        eq(codeChunkEmbeddings.repositoryId, repositoryId),
        eq(codeChunkEmbeddings.model, model),
        eq(codeChunkEmbeddings.dimensions, CODE_EMBEDDING_DIMENSIONS),
      ),
    )
    .orderBy(
      sql`${codeChunkEmbeddings.embedding} <=> ${vector}::vector`,
      codeChunkEmbeddings.chunkId,
    )
    .limit(limit);
  return rows.map((row) => ({ id: Number(row.id), similarity: Number(row.similarity) }));
}
