import "server-only";

import { aliasedTable, and, asc, count, desc, eq, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  duplicateReviews,
  duplicateSuggestions,
  ISSUE_EMBEDDING_DIMENSIONS,
  issueEmbeddings,
  issues,
  issueTriageRuns,
  type DuplicateReviewRow,
  type DuplicateSuggestionRow,
  type IssueRow,
  type IssueTriageRunRow,
} from "@/server/db/schema";

/** Read models for the triage pages. */

export type TriageOverview = {
  issueCount: number;
  embeddedCount: number;
  triagedCount: number;
};

export async function getTriageOverview(
  db: Database,
  repositoryId: number,
  embeddingModel: string,
): Promise<TriageOverview> {
  const [issueCount] = await db
    .select({ n: count() })
    .from(issues)
    .where(eq(issues.repositoryId, repositoryId));
  const [embedded] = await db
    .select({ n: count() })
    .from(issueEmbeddings)
    .where(
      and(
        eq(issueEmbeddings.repositoryId, repositoryId),
        eq(issueEmbeddings.model, embeddingModel),
        eq(issueEmbeddings.dimensions, ISSUE_EMBEDDING_DIMENSIONS),
      ),
    );
  const [triaged] = await db
    .select({ n: sql<number>`count(distinct ${issueTriageRuns.issueId})::int` })
    .from(issueTriageRuns)
    .where(
      and(
        eq(issueTriageRuns.repositoryId, repositoryId),
        eq(issueTriageRuns.status, "completed"),
      ),
    );
  return {
    issueCount: issueCount?.n ?? 0,
    embeddedCount: embedded?.n ?? 0,
    triagedCount: triaged?.n ?? 0,
  };
}

export type IssueListItem = Pick<
  IssueRow,
  "id" | "number" | "title" | "state" | "labels" | "githubCreatedAt" | "htmlUrl"
> & {
  run: Pick<
    IssueTriageRunRow,
    | "id"
    | "status"
    | "phase"
    | "category"
    | "suggestedPriority"
    | "duplicateStatus"
    | "waitingUntil"
    | "waitReason"
    | "errorCode"
  > | null;
};

/** Issues newest first, each with its latest triage run. */
export async function listIssuesWithTriage(
  db: Database,
  repositoryId: number,
  options: { limit: number; state?: "open" | "closed" | "all" },
): Promise<IssueListItem[]> {
  const latest = db
    .selectDistinctOn([issueTriageRuns.issueId], {
      issueId: issueTriageRuns.issueId,
      id: issueTriageRuns.id,
      status: issueTriageRuns.status,
      phase: issueTriageRuns.phase,
      category: issueTriageRuns.category,
      suggestedPriority: issueTriageRuns.suggestedPriority,
      duplicateStatus: issueTriageRuns.duplicateStatus,
      waitingUntil: issueTriageRuns.waitingUntil,
      waitReason: issueTriageRuns.waitReason,
      errorCode: issueTriageRuns.errorCode,
    })
    .from(issueTriageRuns)
    .where(eq(issueTriageRuns.repositoryId, repositoryId))
    .orderBy(issueTriageRuns.issueId, desc(issueTriageRuns.id))
    .as("latest");
  const rows = await db
    .select({
      id: issues.id,
      number: issues.number,
      title: issues.title,
      state: issues.state,
      labels: issues.labels,
      githubCreatedAt: issues.githubCreatedAt,
      htmlUrl: issues.htmlUrl,
      runId: latest.id,
      status: latest.status,
      phase: latest.phase,
      category: latest.category,
      suggestedPriority: latest.suggestedPriority,
      duplicateStatus: latest.duplicateStatus,
      waitingUntil: latest.waitingUntil,
      waitReason: latest.waitReason,
      errorCode: latest.errorCode,
    })
    .from(issues)
    .leftJoin(latest, eq(latest.issueId, issues.id))
    .where(
      and(
        eq(issues.repositoryId, repositoryId),
        options.state && options.state !== "all"
          ? eq(issues.state, options.state)
          : undefined,
      ),
    )
    .orderBy(desc(issues.number))
    .limit(options.limit);
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    title: row.title,
    state: row.state,
    labels: row.labels,
    githubCreatedAt: row.githubCreatedAt,
    htmlUrl: row.htmlUrl,
    run:
      row.runId === null
        ? null
        : {
            id: row.runId,
            status: row.status!,
            phase: row.phase!,
            category: row.category,
            suggestedPriority: row.suggestedPriority,
            duplicateStatus: row.duplicateStatus,
            waitingUntil: row.waitingUntil,
            waitReason: row.waitReason,
            errorCode: row.errorCode,
          },
  }));
}

export type SuggestionView = DuplicateSuggestionRow & {
  candidate: Pick<
    IssueRow,
    "id" | "number" | "title" | "state" | "stateReason" | "htmlUrl"
  >;
  review: Pick<
    DuplicateReviewRow,
    "decision" | "note" | "updatedAt" | "reviewedByUserId"
  > | null;
};

export type IssueTriageView = {
  issue: IssueRow;
  run: IssueTriageRunRow | null;
  /** The latest completed run, whose results are shown (may equal `run`). */
  lastCompleted: IssueTriageRunRow | null;
  suggestions: SuggestionView[];
};

export async function getIssueTriage(
  db: Database,
  repositoryId: number,
  number: number,
): Promise<IssueTriageView | null> {
  const [issue] = await db
    .select()
    .from(issues)
    .where(and(eq(issues.repositoryId, repositoryId), eq(issues.number, number)));
  if (!issue) return null;
  const runs = await db
    .select()
    .from(issueTriageRuns)
    .where(eq(issueTriageRuns.issueId, issue.id))
    .orderBy(desc(issueTriageRuns.id))
    .limit(10);
  const run = runs[0] ?? null;
  const lastCompleted = runs.find((r) => r.status === "completed") ?? null;

  let suggestions: SuggestionView[] = [];
  if (lastCompleted) {
    const candidate = aliasedTable(issues, "candidate");
    const rows = await db
      .select({
        suggestion: duplicateSuggestions,
        candidate: {
          id: candidate.id,
          number: candidate.number,
          title: candidate.title,
          state: candidate.state,
          stateReason: candidate.stateReason,
          htmlUrl: candidate.htmlUrl,
        },
        review: {
          decision: duplicateReviews.decision,
          note: duplicateReviews.note,
          updatedAt: duplicateReviews.updatedAt,
          reviewedByUserId: duplicateReviews.reviewedByUserId,
        },
      })
      .from(duplicateSuggestions)
      .innerJoin(candidate, eq(candidate.id, duplicateSuggestions.candidateIssueId))
      .leftJoin(
        duplicateReviews,
        and(
          eq(duplicateReviews.issueId, duplicateSuggestions.issueId),
          eq(duplicateReviews.candidateIssueId, duplicateSuggestions.candidateIssueId),
        ),
      )
      .where(eq(duplicateSuggestions.triageRunId, lastCompleted.id))
      .orderBy(asc(duplicateSuggestions.rank));
    suggestions = rows.map((row) => ({
      ...row.suggestion,
      candidate: row.candidate,
      review: row.review?.decision ? row.review : null,
    }));
  }
  return { issue, run, lastCompleted, suggestions };
}
