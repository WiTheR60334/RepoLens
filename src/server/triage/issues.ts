import "server-only";

import { sql } from "drizzle-orm";
import { z } from "zod";

import type { Executor } from "@/server/db/client";
import { issues, type IssueRow } from "@/server/db/schema";
import {
  issueContentSha256,
  normalizeIssueBody,
  normalizeLabels,
  normalizeTitle,
} from "@/server/triage/normalize";

/*
 * GitHub issues as webhooks and the REST API deliver them, and the one
 * upsert both paths use. Older snapshots never overwrite newer ones
 * (deliveries and sync pages can arrive out of order).
 */

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const githubIssueSchema = z.object({
  id,
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.enum(["open", "closed"]),
  state_reason: z.string().nullable().optional(),
  labels: z
    .array(z.union([z.string(), z.object({ name: z.string().nullable().optional() })]))
    .optional()
    .default([]),
  user: z.object({ login: z.string() }).nullable().optional(),
  html_url: z.string(),
  comments: z.number().int().nonnegative().optional().default(0),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().nullable().optional(),
  /** Present on pull requests, which the issues API also returns. */
  pull_request: z.unknown().optional(),
});

export type GitHubIssue = z.infer<typeof githubIssueSchema>;

export function isPullRequest(issue: GitHubIssue): boolean {
  return issue.pull_request !== undefined && issue.pull_request !== null;
}

export function issueSnapshotFromGitHub(repositoryId: number, issue: GitHubIssue) {
  const title = normalizeTitle(issue.title);
  const body = normalizeIssueBody(issue.body);
  const labels = normalizeLabels(
    issue.labels.flatMap((label) =>
      typeof label === "string" ? [label] : label.name ? [label.name] : [],
    ),
  );
  return {
    repositoryId,
    githubIssueId: issue.id,
    number: issue.number,
    title,
    body,
    labels,
    state: issue.state,
    stateReason: issue.state_reason ?? null,
    authorLogin: issue.user?.login ?? null,
    htmlUrl: issue.html_url,
    commentsCount: issue.comments,
    contentSha256: issueContentSha256({ title, body, labels }),
    githubCreatedAt: new Date(issue.created_at),
    githubUpdatedAt: new Date(issue.updated_at),
    closedAt: issue.closed_at ? new Date(issue.closed_at) : null,
  } satisfies typeof issues.$inferInsert;
}

export type IssueSnapshot = ReturnType<typeof issueSnapshotFromGitHub>;

export type UpsertIssueResult = {
  issue: IssueRow;
  created: boolean;
  /** True when the searchable content (title, body, labels) changed. */
  contentChanged: boolean;
};

/**
 * Inserts or updates one issue. A snapshot older than the stored one is
 * ignored (the stored row is returned unchanged).
 */
export async function upsertIssue(
  db: Executor,
  snapshot: IssueSnapshot,
): Promise<UpsertIssueResult> {
  const result = await db.execute<{
    id: number;
    created: boolean;
    previous_sha: string | null;
  }>(sql`
    with previous as (
      select id, content_sha256 from ${issues} where github_issue_id = ${snapshot.githubIssueId}
    ),
    upserted as (
      insert into ${issues} (
        repository_id, github_issue_id, number, title, body, labels, state, state_reason,
        author_login, html_url, comments_count, content_sha256,
        github_created_at, github_updated_at, closed_at
      ) values (
        ${snapshot.repositoryId}, ${snapshot.githubIssueId}, ${snapshot.number}, ${snapshot.title},
        ${snapshot.body}, ${JSON.stringify(snapshot.labels)}::jsonb, ${snapshot.state},
        ${snapshot.stateReason}, ${snapshot.authorLogin}, ${snapshot.htmlUrl},
        ${snapshot.commentsCount}, ${snapshot.contentSha256},
        ${snapshot.githubCreatedAt}, ${snapshot.githubUpdatedAt}, ${snapshot.closedAt}
      )
      on conflict (github_issue_id) do update set
        repository_id = excluded.repository_id,
        number = excluded.number,
        title = excluded.title,
        body = excluded.body,
        labels = excluded.labels,
        state = excluded.state,
        state_reason = excluded.state_reason,
        author_login = excluded.author_login,
        html_url = excluded.html_url,
        comments_count = excluded.comments_count,
        content_sha256 = excluded.content_sha256,
        github_updated_at = excluded.github_updated_at,
        closed_at = excluded.closed_at,
        updated_at = now()
      where ${issues.githubUpdatedAt} <= excluded.github_updated_at
      returning id, (xmax = 0) as created
    )
    select
      coalesce((select id from upserted), (select id from previous)) as id,
      coalesce((select created from upserted), false) as created,
      (select content_sha256 from previous) as previous_sha
  `);
  const row = result.rows[0];
  if (!row || row.id === null) throw new Error("Issue upsert returned no row");
  const [issue] = await db
    .select()
    .from(issues)
    .where(sql`${issues.id} = ${Number(row.id)}`);
  if (!issue) throw new Error("Issue vanished after upsert");
  return {
    issue,
    created: Boolean(row.created),
    contentChanged: row.previous_sha !== null && row.previous_sha !== issue.contentSha256,
  };
}
