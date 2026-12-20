import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { repositories } from "./github";
import { issues } from "./triage";

/*
 * History and correlation: what GitHub records about how issues were
 * handled, mirrored by the issue sync so the issue page, Insights and later
 * investigations can use it without asking GitHub again.
 *
 *  - issue_events: GitHub's issue events (closed, reopened, referenced by a
 *    commit). The source of reopen counts for any period, not only since
 *    RepoLens started receiving webhooks.
 *  - repository_commits and repository_pull_requests: the commits and pull
 *    requests that issues link to, with the files they changed.
 *  - issue_links: one issue linked to one commit or pull request. `origin`
 *    keeps what GitHub states (an event) apart from what RepoLens read in a
 *    pull request's text ("Fixes #12"), and the page shows the difference.
 *
 * Everything is read with read-only tokens; nothing here writes to GitHub.
 */

export const ISSUE_EVENT_KINDS = ["closed", "reopened", "referenced"] as const;
export type IssueEventKind = (typeof ISSUE_EVENT_KINDS)[number];

export const issueEvents = pgTable(
  "issue_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    /** GitHub's event ID; the same event is stored once however often it is read. */
    githubEventId: bigint("github_event_id", { mode: "number" }).notNull().unique(),
    event: text("event").$type<IssueEventKind>().notNull(),
    actorLogin: text("actor_login"),
    /** The commit that closed or referenced the issue, when there is one. */
    commitSha: text("commit_sha"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("issue_events_repository_event_idx").on(table.repositoryId, table.event),
    index("issue_events_issue_idx").on(table.issueId, table.occurredAt),
    check(
      "issue_events_event_check",
      sql`${table.event} in ('closed', 'reopened', 'referenced')`,
    ),
  ],
);

export const repositoryCommits = pgTable(
  "repository_commits",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    /** Null until the commit's details are read. */
    message: text("message"),
    authorLogin: text("author_login"),
    committedAt: timestamp("committed_at", { withTimezone: true }),
    htmlUrl: text("html_url").notNull(),
    /** Paths changed by the commit (at most MAX_CHANGED_FILES); null until read. */
    changedFiles: text("changed_files").array(),
    /** Total files GitHub reported, when more than were stored. */
    changedFileCount: integer("changed_file_count"),
    detailsFetchedAt: timestamp("details_fetched_at", { withTimezone: true }),
    /** Why the details could not be read (e.g. the commit is not in this repository). */
    detailsError: text("details_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("repository_commits_repository_sha_idx").on(
      table.repositoryId,
      table.sha,
    ),
  ],
);

export const repositoryPullRequests = pgTable(
  "repository_pull_requests",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    /** "open" or "closed"; merged pull requests are closed with `merged_at` set. */
    state: text("state").notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    mergeCommitSha: text("merge_commit_sha"),
    authorLogin: text("author_login"),
    htmlUrl: text("html_url").notNull(),
    githubCreatedAt: timestamp("github_created_at", { withTimezone: true }).notNull(),
    githubUpdatedAt: timestamp("github_updated_at", { withTimezone: true }).notNull(),
    changedFiles: text("changed_files").array(),
    changedFileCount: integer("changed_file_count"),
    detailsFetchedAt: timestamp("details_fetched_at", { withTimezone: true }),
    detailsError: text("details_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("repository_pull_requests_repository_number_idx").on(
      table.repositoryId,
      table.number,
    ),
  ],
);

export const ISSUE_LINK_TARGETS = ["commit", "pull_request"] as const;
export type IssueLinkTarget = (typeof ISSUE_LINK_TARGETS)[number];

/**
 * closed_by: GitHub's "closed" event names the commit.
 * referenced_by: GitHub's "referenced" event (a commit message mentions the issue).
 * fixes: a pull request's title or body says "fixes/closes/resolves #N".
 * mentions: a pull request's title or body mentions #N without a closing keyword.
 */
export const ISSUE_LINK_RELATIONS = [
  "closed_by",
  "referenced_by",
  "fixes",
  "mentions",
] as const;
export type IssueLinkRelation = (typeof ISSUE_LINK_RELATIONS)[number];

/** github: stated by a GitHub event. extracted: read in a pull request's text. */
export const ISSUE_LINK_ORIGINS = ["github", "extracted"] as const;
export type IssueLinkOrigin = (typeof ISSUE_LINK_ORIGINS)[number];

export const issueLinks = pgTable(
  "issue_links",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    targetKind: text("target_kind").$type<IssueLinkTarget>().notNull(),
    /** Full lower-case commit SHA, or the pull request number as text. */
    targetRef: text("target_ref").notNull(),
    relation: text("relation").$type<IssueLinkRelation>().notNull(),
    origin: text("origin").$type<IssueLinkOrigin>().notNull(),
    /** When GitHub recorded it (event time, or the pull request's creation). */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_links_unique_idx").on(
      table.issueId,
      table.targetKind,
      table.targetRef,
      table.relation,
    ),
    index("issue_links_target_idx").on(
      table.repositoryId,
      table.targetKind,
      table.targetRef,
    ),
    check(
      "issue_links_target_kind_check",
      sql`${table.targetKind} in ('commit', 'pull_request')`,
    ),
    check(
      "issue_links_relation_check",
      sql`${table.relation} in ('closed_by', 'referenced_by', 'fixes', 'mentions')`,
    ),
    check("issue_links_origin_check", sql`${table.origin} in ('github', 'extracted')`),
  ],
);

export type IssueEventRow = typeof issueEvents.$inferSelect;
export type RepositoryCommitRow = typeof repositoryCommits.$inferSelect;
export type RepositoryPullRequestRow = typeof repositoryPullRequests.$inferSelect;
export type IssueLinkRow = typeof issueLinks.$inferSelect;
