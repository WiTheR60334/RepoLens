import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  aiFeedback,
  auditLog,
  commentProposals,
  investigations,
  issues,
  issueTriageRuns,
  reanalysisRequests,
  users,
  type AiFeedbackRow,
  type CommentProposalRow,
  type ReanalysisRequestRow,
} from "@/server/db/schema";
import { listRepositoriesForUser } from "@/server/github-app/installations";
import { isVisibilityAllowed } from "@/server/github-app/repository-policy";

/** Read models for the review panels and the review queue. */

export type ActivityItem = {
  id: number;
  action: string;
  actor: string;
  actorName: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  issue?: { repositoryId: number; number: number; title: string };
};

export type ReanalysisView = ReanalysisRequestRow & {
  runStatus: string | null;
  runErrorCode: string | null;
};

export type IssueReviewView = {
  feedback: AiFeedbackRow[];
  proposals: CommentProposalRow[];
  reanalysis: ReanalysisView[];
  activity: ActivityItem[];
  /** User ID to display name, for everyone named above. */
  names: Record<string, string>;
};

export async function userNames(
  db: Database,
  ids: Iterable<string | null | undefined>,
): Promise<Record<string, string>> {
  const unique = [...new Set([...ids].filter((id): id is string => !!id))];
  if (unique.length === 0) return {};
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, unique));
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

const userIdOfActor = (actor: string) =>
  actor.startsWith("user:") ? actor.slice("user:".length) : null;

/** Actions shown in review activity. */
export const REVIEW_ACTIONS = [
  "classification.reviewed",
  "investigation.reviewed",
  "duplicate.confirmed",
  "duplicate.rejected",
  "duplicate.cleared",
  "reanalysis.requested",
  "investigation.requested",
  "comment.drafted",
  "comment.edited",
  "comment.rejected",
  "comment.approved",
  "comment.published",
  "comment.publish_failed",
] as const;

export async function getIssueReview(
  db: Database,
  issueId: number,
): Promise<IssueReviewView> {
  const [feedback, proposals, reanalysis, activity] = await Promise.all([
    db
      .select()
      .from(aiFeedback)
      .where(eq(aiFeedback.issueId, issueId))
      .orderBy(desc(aiFeedback.updatedAt)),
    db
      .select()
      .from(commentProposals)
      .where(eq(commentProposals.issueId, issueId))
      .orderBy(desc(commentProposals.id))
      .limit(20),
    db
      .select({
        request: reanalysisRequests,
        triageStatus: issueTriageRuns.status,
        triageError: issueTriageRuns.errorCode,
        investigationStatus: investigations.status,
        investigationError: investigations.errorCode,
      })
      .from(reanalysisRequests)
      .leftJoin(issueTriageRuns, eq(issueTriageRuns.id, reanalysisRequests.triageRunId))
      .leftJoin(investigations, eq(investigations.id, reanalysisRequests.investigationId))
      .where(eq(reanalysisRequests.issueId, issueId))
      .orderBy(desc(reanalysisRequests.id))
      .limit(10),
    db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetType, "issue"),
          eq(auditLog.targetId, String(issueId)),
          inArray(auditLog.action, [...REVIEW_ACTIONS]),
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(40),
  ]);
  const names = await userNames(db, [
    ...feedback.map((f) => f.userId),
    ...proposals.flatMap((p) => [
      p.createdByUserId,
      p.editedByUserId,
      p.approvedByUserId,
      p.rejectedByUserId,
    ]),
    ...reanalysis.map((r) => r.request.requestedByUserId),
    ...activity.map((a) => userIdOfActor(a.actor)),
  ]);
  return {
    feedback,
    proposals,
    reanalysis: reanalysis.map((row) => ({
      ...row.request,
      runStatus: row.triageStatus ?? row.investigationStatus ?? null,
      runErrorCode: row.triageError ?? row.investigationError ?? null,
    })),
    activity: activity.map((row) => {
      const userId = userIdOfActor(row.actor);
      return {
        id: row.id,
        action: row.action,
        actor: row.actor,
        actorName: userId ? (names[userId] ?? null) : null,
        metadata: row.metadata,
        createdAt: row.createdAt,
      };
    }),
    names,
  };
}

export type QueueIssue = {
  repositoryId: number;
  repositoryName: string;
  number: number;
  title: string;
};

export type ReviewQueue = {
  repositoryCount: number;
  comments: (QueueIssue &
    Pick<CommentProposalRow, "id" | "kind" | "status" | "errorCode" | "createdAt">)[];
  duplicates: (QueueIssue & {
    suggestionId: number;
    candidateNumber: number;
    verdict: string;
  })[];
  duplicatesTotal: number;
  classifications: (QueueIssue & {
    runId: number;
    category: string | null;
    finishedAt: Date | null;
  })[];
  classificationsTotal: number;
  investigations: (QueueIssue & {
    investigationId: number;
    confidence: string | null;
    finishedAt: Date | null;
  })[];
  investigationsTotal: number;
  activity: ActivityItem[];
};

const LIST_LIMIT = 20;

/**
 * Everything waiting for a person in the repositories they manage: proposed
 * comments, unreviewed duplicate suggestions, and the latest classification
 * and investigation of each issue that nobody has reviewed yet.
 */
export async function getReviewQueue(db: Database, userId: string): Promise<ReviewQueue> {
  const repos = (await listRepositoriesForUser(db, userId)).filter(
    (repo) => repo.selectedAt !== null && isVisibilityAllowed(repo.visibility),
  );
  const empty: ReviewQueue = {
    repositoryCount: repos.length,
    comments: [],
    duplicates: [],
    duplicatesTotal: 0,
    classifications: [],
    classificationsTotal: 0,
    investigations: [],
    investigationsTotal: 0,
    activity: [],
  };
  if (repos.length === 0) return empty;
  const ids = repos.map((repo) => repo.id);
  const repoName = new Map(repos.map((repo) => [repo.id, repo.fullName]));
  const idList = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const issueOf = (row: {
    repository_id: number | string;
    number: number;
    title: string;
  }) => ({
    repositoryId: Number(row.repository_id),
    repositoryName: repoName.get(Number(row.repository_id)) ?? "",
    number: row.number,
    title: row.title,
  });

  const comments = await db
    .select({
      id: commentProposals.id,
      kind: commentProposals.kind,
      status: commentProposals.status,
      errorCode: commentProposals.errorCode,
      createdAt: commentProposals.createdAt,
      repository_id: issues.repositoryId,
      number: issues.number,
      title: issues.title,
    })
    .from(commentProposals)
    .innerJoin(issues, eq(issues.id, commentProposals.issueId))
    .where(
      and(
        inArray(commentProposals.repositoryId, ids),
        inArray(commentProposals.status, ["pending", "failed", "publishing"]),
      ),
    )
    .orderBy(desc(commentProposals.id))
    .limit(50);

  const duplicates = await db.execute<{
    suggestion_id: number;
    repository_id: number;
    number: number;
    title: string;
    candidate_number: number;
    verdict: string;
    total: number;
  }>(sql`
    with latest as (
      select distinct on (issue_id) id, issue_id
      from issue_triage_runs
      where repository_id in (${idList}) and status = 'completed'
      order by issue_id, id desc
    )
    select s.id as suggestion_id, i.repository_id, i.number, i.title,
           c.number as candidate_number, s.verdict,
           count(*) over ()::int as total
    from latest l
    join duplicate_suggestions s on s.triage_run_id = l.id
    join issues i on i.id = s.issue_id
    join issues c on c.id = s.candidate_issue_id
    where s.verdict in ('duplicate', 'related')
      and not exists (
        select 1 from duplicate_reviews r
        where r.issue_id = s.issue_id and r.candidate_issue_id = s.candidate_issue_id
      )
    order by i.number desc, s.rank
    limit ${LIST_LIMIT}
  `);

  const classifications = await db.execute<{
    run_id: number;
    repository_id: number;
    number: number;
    title: string;
    category: string | null;
    finished_at: Date | null;
    total: number;
  }>(sql`
    with latest as (
      select distinct on (issue_id) id, issue_id, category, finished_at
      from issue_triage_runs
      where repository_id in (${idList}) and status = 'completed'
      order by issue_id, id desc
    )
    select l.id as run_id, i.repository_id, i.number, i.title, l.category, l.finished_at,
           count(*) over ()::int as total
    from latest l
    join issues i on i.id = l.issue_id
    where not exists (select 1 from ai_feedback f where f.triage_run_id = l.id)
    order by l.finished_at desc nulls last
    limit ${LIST_LIMIT}
  `);

  const investigationRows = await db.execute<{
    investigation_id: number;
    repository_id: number;
    number: number;
    title: string;
    confidence: string | null;
    finished_at: Date | null;
    total: number;
  }>(sql`
    with latest as (
      select distinct on (issue_id) id, issue_id, confidence, finished_at
      from investigations
      where repository_id in (${idList}) and status = 'completed'
      order by issue_id, id desc
    )
    select l.id as investigation_id, i.repository_id, i.number, i.title, l.confidence,
           l.finished_at, count(*) over ()::int as total
    from latest l
    join issues i on i.id = l.issue_id
    where not exists (select 1 from ai_feedback f where f.investigation_id = l.id)
    order by l.finished_at desc nulls last
    limit ${LIST_LIMIT}
  `);

  const activityRows = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      actor: auditLog.actor,
      metadata: auditLog.metadata,
      createdAt: auditLog.createdAt,
      repository_id: issues.repositoryId,
      number: issues.number,
      title: issues.title,
    })
    .from(auditLog)
    .innerJoin(issues, sql`${auditLog.targetId} = ${issues.id}::text`)
    .where(
      and(
        eq(auditLog.targetType, "issue"),
        inArray(issues.repositoryId, ids),
        inArray(auditLog.action, [...REVIEW_ACTIONS]),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(30);
  const names = await userNames(
    db,
    activityRows.map((row) => userIdOfActor(row.actor)),
  );

  const toDate = (value: Date | string | null) =>
    value === null ? null : value instanceof Date ? value : new Date(value);

  return {
    repositoryCount: repos.length,
    comments: comments.map((row) => ({
      ...issueOf(row),
      id: row.id,
      kind: row.kind,
      status: row.status,
      errorCode: row.errorCode,
      createdAt: row.createdAt,
    })),
    duplicates: duplicates.rows.map((row) => ({
      ...issueOf(row),
      suggestionId: Number(row.suggestion_id),
      candidateNumber: row.candidate_number,
      verdict: row.verdict,
    })),
    duplicatesTotal: duplicates.rows[0]?.total ?? 0,
    classifications: classifications.rows.map((row) => ({
      ...issueOf(row),
      runId: Number(row.run_id),
      category: row.category,
      finishedAt: toDate(row.finished_at),
    })),
    classificationsTotal: classifications.rows[0]?.total ?? 0,
    investigations: investigationRows.rows.map((row) => ({
      ...issueOf(row),
      investigationId: Number(row.investigation_id),
      confidence: row.confidence,
      finishedAt: toDate(row.finished_at),
    })),
    investigationsTotal: investigationRows.rows[0]?.total ?? 0,
    activity: activityRows.map((row) => {
      const uid = userIdOfActor(row.actor);
      return {
        id: row.id,
        action: row.action,
        actor: row.actor,
        actorName: uid ? (names[uid] ?? null) : null,
        metadata: row.metadata,
        createdAt: row.createdAt,
        issue: { repositoryId: row.repository_id, number: row.number, title: row.title },
      };
    }),
  };
}

/** The newest completed investigation of an issue, and whether one is running. */
export async function getInvestigationState(
  db: Database,
  issueId: number,
): Promise<{ latestCompletedId: number | null; active: boolean }> {
  const rows = await db
    .select({ id: investigations.id, status: investigations.status })
    .from(investigations)
    .where(eq(investigations.issueId, issueId))
    .orderBy(desc(investigations.id))
    .limit(25);
  return {
    latestCompletedId: rows.find((row) => row.status === "completed")?.id ?? null,
    active: rows.some((row) => row.status === "queued" || row.status === "running"),
  };
}
