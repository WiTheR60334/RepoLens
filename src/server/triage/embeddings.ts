import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";

import type { AiCallContext, AiGateway } from "@/server/ai/gateway";
import type { Executor } from "@/server/db/client";
import { ISSUE_EMBEDDING_DIMENSIONS, issueEmbeddings, issues } from "@/server/db/schema";
import { issueEmbeddingText } from "@/server/triage/normalize";
import { ISSUE_EMBEDDING_TASK_TYPE } from "@/server/triage/versions";

/*
 * Issue vectors, cached by the issue's content hash: an issue is embedded
 * again only when its title, labels or body change, when the embedded text
 * format changes (EMBED_TEXT_VERSION), or for a different embedding model. Batches go to Gemini 100 texts at a time.
 */

export const EMBED_BATCH_SIZE = 100;

type IssueText = {
  id: number;
  title: string;
  body: string;
  labels: string[];
  contentSha256: string;
};

/**
 * Version of the embedded text's format (issueEmbeddingText). Bump it when
 * that format changes, so every issue is embedded again.
 */
export const EMBED_TEXT_VERSION = "t1";

/** The cache key stored with a vector: the issue's content hash plus the text format. */
export function embeddingSourceKey(contentSha256: string): string {
  return `${contentSha256}:${EMBED_TEXT_VERSION}`;
}

/**
 * Issues of a repository whose vector for `model` is missing or stale,
 * `priorityIssueId` first, then the most recently created.
 */
export async function findIssuesNeedingEmbedding(
  db: Executor,
  repositoryId: number,
  model: string,
  limit: number,
  priorityIssueId?: number,
): Promise<IssueText[]> {
  return db
    .select({
      id: issues.id,
      title: issues.title,
      body: issues.body,
      labels: issues.labels,
      contentSha256: issues.contentSha256,
    })
    .from(issues)
    .leftJoin(
      issueEmbeddings,
      and(
        eq(issueEmbeddings.issueId, issues.id),
        eq(issueEmbeddings.model, model),
        eq(issueEmbeddings.dimensions, ISSUE_EMBEDDING_DIMENSIONS),
      ),
    )
    .where(
      and(
        eq(issues.repositoryId, repositoryId),
        sql`${issueEmbeddings.sourceSha256} is distinct from (${issues.contentSha256} || ${`:${EMBED_TEXT_VERSION}`})`,
      ),
    )
    .orderBy(
      sql`case when ${issues.id} = ${priorityIssueId ?? -1} then 0 else 1 end`,
      desc(issues.githubCreatedAt),
      desc(issues.id),
    )
    .limit(limit);
}

/** Embeds and stores vectors for the given issues (one provider request). */
export async function embedIssues(
  db: Executor,
  gateway: AiGateway,
  repositoryId: number,
  model: string,
  batch: readonly IssueText[],
  context: AiCallContext,
): Promise<number> {
  if (batch.length === 0) return 0;
  const texts = batch.map((issue) => issueEmbeddingText(issue));
  const vectors = await gateway.embed({
    model,
    texts,
    dimensions: ISSUE_EMBEDDING_DIMENSIONS,
    taskType: ISSUE_EMBEDDING_TASK_TYPE,
    context,
  });
  for (const [index, issue] of batch.entries()) {
    const embedding = vectors[index];
    const text = texts[index];
    if (!embedding || text === undefined) continue;
    const values = {
      issueId: issue.id,
      repositoryId,
      model,
      dimensions: ISSUE_EMBEDDING_DIMENSIONS,
      taskType: ISSUE_EMBEDDING_TASK_TYPE,
      sourceSha256: embeddingSourceKey(issue.contentSha256),
      embedding,
    };
    await db
      .insert(issueEmbeddings)
      .values(values)
      .onConflictDoUpdate({
        target: [
          issueEmbeddings.issueId,
          issueEmbeddings.model,
          issueEmbeddings.dimensions,
        ],
        set: {
          sourceSha256: values.sourceSha256,
          taskType: values.taskType,
          embedding: values.embedding,
          updatedAt: new Date(),
        },
      });
  }
  return batch.length;
}

export async function loadIssueEmbedding(
  db: Executor,
  issueId: number,
  model: string,
): Promise<number[] | null> {
  const [row] = await db
    .select({ embedding: issueEmbeddings.embedding })
    .from(issueEmbeddings)
    .where(
      and(
        eq(issueEmbeddings.issueId, issueId),
        eq(issueEmbeddings.model, model),
        eq(issueEmbeddings.dimensions, ISSUE_EMBEDDING_DIMENSIONS),
      ),
    )
    .limit(1);
  return row?.embedding ?? null;
}
