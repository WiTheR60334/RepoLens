import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { repositories } from "./github";
import { investigations } from "./investigation";
import { duplicateReviews, issues, issueTriageRuns } from "./triage";

/*
 * Stage 7: human review and feedback. People review what the AI produced
 * (classifications and investigation reports), say how accurate it was,
 * ask for a fresh analysis, and approve or reject comments that RepoLens
 * proposes to post on GitHub. Nothing is ever posted without an explicit
 * approval; every decision is recorded with who made it and when, and is
 * also written to the append-only audit_log.
 *
 * Duplicate decisions stay in duplicate_reviews (Stage 4).
 */

export const FEEDBACK_TARGETS = ["classification", "investigation"] as const;
export type FeedbackTarget = (typeof FEEDBACK_TARGETS)[number];

export const FEEDBACK_VERDICTS = [
  "accurate",
  "partially_accurate",
  "inaccurate",
] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];

/** What was wrong with a classification. */
export const CLASSIFICATION_FEEDBACK_ISSUES = [
  "wrong_category",
  "wrong_priority",
  "wrong_components",
  "wrong_summary",
  "missed_information",
] as const;

/** What was wrong with an investigation report. */
export const INVESTIGATION_FEEDBACK_ISSUES = [
  "wrong_root_cause",
  "missed_root_cause",
  "irrelevant_code",
  "bad_citation",
  "unsupported_claim",
  "unhelpful_next_steps",
] as const;

export type FeedbackIssue =
  | (typeof CLASSIFICATION_FEEDBACK_ISSUES)[number]
  | (typeof INVESTIGATION_FEEDBACK_ISSUES)[number];

/**
 * What the AI said when the person reviewed it, copied so that the feedback
 * stays meaningful for evaluation even if the run is later deleted, and so
 * results can be compared per model and prompt version.
 */
export type FeedbackSnapshot = {
  model: string | null;
  promptVersion: string | null;
  pipelineVersion: string;
  category?: string | null;
  suggestedPriority?: string | null;
  components?: string[] | null;
  confidence?: string | null;
  evidenceSufficiency?: string | null;
  hypotheses?: number;
};

/**
 * A person's review of one AI output: one row per person per output,
 * updated when they change their mind (every change is in audit_log).
 */
export const aiFeedback = pgTable(
  "ai_feedback",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    targetType: text("target_type").$type<FeedbackTarget>().notNull(),
    triageRunId: bigint("triage_run_id", { mode: "number" }).references(
      () => issueTriageRuns.id,
      { onDelete: "cascade" },
    ),
    investigationId: bigint("investigation_id", { mode: "number" }).references(
      () => investigations.id,
      { onDelete: "cascade" },
    ),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verdict: text("verdict").$type<FeedbackVerdict>().notNull(),
    /** Tags from CLASSIFICATION_FEEDBACK_ISSUES or INVESTIGATION_FEEDBACK_ISSUES. */
    issues: jsonb("issues").$type<FeedbackIssue[]>().notNull().default([]),
    /** Classification only: what the person says the category should be. */
    correctedCategory: text("corrected_category"),
    /** Classification only: what the person says the priority should be. */
    correctedPriority: text("corrected_priority"),
    note: text("note"),
    aiSnapshot: jsonb("ai_snapshot").$type<FeedbackSnapshot>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("ai_feedback_triage_user_idx")
      .on(table.triageRunId, table.userId)
      .where(sql`${table.triageRunId} is not null`),
    uniqueIndex("ai_feedback_investigation_user_idx")
      .on(table.investigationId, table.userId)
      .where(sql`${table.investigationId} is not null`),
    index("ai_feedback_repository_idx").on(table.repositoryId, table.targetType),
    index("ai_feedback_issue_idx").on(table.issueId),
    check(
      "ai_feedback_target_check",
      sql`(${table.targetType} = 'classification' and ${table.triageRunId} is not null and ${table.investigationId} is null) or (${table.targetType} = 'investigation' and ${table.investigationId} is not null and ${table.triageRunId} is null)`,
    ),
    check(
      "ai_feedback_verdict_check",
      sql`${table.verdict} in ('accurate', 'partially_accurate', 'inaccurate')`,
    ),
  ],
);

export const COMMENT_KINDS = [
  /** Summary of a completed investigation report. */
  "investigation_summary",
  /** Asks the reporter for the details triage found missing. */
  "missing_information",
  /** Points to the issue a person confirmed this one duplicates. */
  "duplicate_notice",
] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];

export const COMMENT_STATUSES = [
  /** Waiting for a person to approve, edit or reject it. */
  "pending",
  "rejected",
  /** Approved; the request to GitHub is in flight (or crashed: see publish_started_at). */
  "publishing",
  "published",
  /** Approved, but GitHub refused it or the outcome is unknown. Can be retried or rejected. */
  "failed",
] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/**
 * Why a publish attempt failed. `outcome_unknown` means the request may
 * have reached GitHub (timeout, network error, 5xx): before trying again,
 * RepoLens looks for the comment by its marker so it is never posted twice.
 */
export const COMMENT_ERROR_CODES = [
  "app_unavailable",
  "permission_denied",
  "not_found",
  "rejected_by_github",
  "rate_limited",
  "outcome_unknown",
  "repository_unavailable",
] as const;
export type CommentErrorCode = (typeof COMMENT_ERROR_CODES)[number];

/**
 * A comment RepoLens proposes to post on a GitHub issue. Drafted from AI
 * output that has already been validated; posted only after a person
 * approves the exact text (identified by `body_sha256`).
 */
export const commentProposals = pgTable(
  "comment_proposals",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    kind: text("kind").$type<CommentKind>().notNull(),
    /** What it was drafted from, e.g. "investigation:12"; one open proposal per source. */
    sourceKey: text("source_key").notNull(),
    investigationId: bigint("investigation_id", { mode: "number" }).references(
      () => investigations.id,
      { onDelete: "set null" },
    ),
    triageRunId: bigint("triage_run_id", { mode: "number" }).references(
      () => issueTriageRuns.id,
      { onDelete: "set null" },
    ),
    duplicateReviewId: bigint("duplicate_review_id", { mode: "number" }).references(
      () => duplicateReviews.id,
      { onDelete: "set null" },
    ),
    /** The text as drafted, kept for audit and evaluation. */
    generatedBody: text("generated_body").notNull(),
    /** The text that will be posted (may have been edited by a person). */
    body: text("body").notNull(),
    bodySha256: text("body_sha256").notNull(),
    /**
     * Random value in the hidden HTML marker appended to the posted text, so
     * a comment whose outcome is unknown can be found on GitHub before any
     * second attempt.
     */
    marker: text("marker").notNull(),
    status: text("status").$type<CommentStatus>().notNull().default("pending"),

    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    editedByUserId: text("edited_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** The last person who approved it (each attempt is in audit_log). */
    approvedByUserId: text("approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectedByUserId: text("rejected_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),

    attempts: integer("attempts").notNull().default(0),
    /** When the current publish attempt started; a stale one is reconciled. */
    publishStartedAt: timestamp("publish_started_at", { withTimezone: true }),
    errorCode: text("error_code").$type<CommentErrorCode>(),
    errorMessage: text("error_message"),
    retryAfter: timestamp("retry_after", { withTimezone: true }),
    githubCommentId: bigint("github_comment_id", { mode: "number" }).unique(),
    githubCommentUrl: text("github_comment_url"),
    publishedAt: timestamp("published_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comment_proposals_open_source_idx")
      .on(table.sourceKey)
      .where(sql`${table.status} <> 'rejected'`),
    uniqueIndex("comment_proposals_marker_idx").on(table.marker),
    index("comment_proposals_issue_idx").on(table.issueId, table.createdAt),
    index("comment_proposals_repository_status_idx").on(table.repositoryId, table.status),
    check(
      "comment_proposals_kind_check",
      sql`${table.kind} in ('investigation_summary', 'missing_information', 'duplicate_notice')`,
    ),
    check(
      "comment_proposals_status_check",
      sql`${table.status} in ('pending', 'rejected', 'publishing', 'published', 'failed')`,
    ),
    check(
      "comment_proposals_published_check",
      sql`(${table.status} = 'published') = (${table.githubCommentId} is not null)`,
    ),
    check(
      "comment_proposals_body_length_check",
      sql`char_length(${table.body}) between 1 and 60000`,
    ),
  ],
);

export const REANALYSIS_TARGETS = ["triage", "investigation"] as const;
export type ReanalysisTarget = (typeof REANALYSIS_TARGETS)[number];

export const REANALYSIS_REASONS = [
  "incorrect_result",
  "incomplete_result",
  "new_information",
  "other",
] as const;
export type ReanalysisReason = (typeof REANALYSIS_REASONS)[number];

/**
 * A person asked for a fresh analysis. The run it started (or the active
 * run it joined) is linked, so its status can be shown next to the request.
 * Triage reruns skip the AI response cache.
 */
export const reanalysisRequests = pgTable(
  "reanalysis_requests",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    target: text("target").$type<ReanalysisTarget>().notNull(),
    reason: text("reason").$type<ReanalysisReason>().notNull(),
    note: text("note"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** The run being replaced, when there was one. */
    previousTriageRunId: bigint("previous_triage_run_id", { mode: "number" }).references(
      () => issueTriageRuns.id,
      { onDelete: "set null" },
    ),
    previousInvestigationId: bigint("previous_investigation_id", {
      mode: "number",
    }).references(() => investigations.id, { onDelete: "set null" }),
    triageRunId: bigint("triage_run_id", { mode: "number" }).references(
      () => issueTriageRuns.id,
      { onDelete: "set null" },
    ),
    investigationId: bigint("investigation_id", { mode: "number" }).references(
      () => investigations.id,
      { onDelete: "set null" },
    ),
    /** "queued" (a new run) or "already_active" (joined the running one). */
    outcome: text("outcome").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("reanalysis_requests_issue_idx").on(table.issueId, table.createdAt),
    check(
      "reanalysis_requests_target_check",
      sql`${table.target} in ('triage', 'investigation')`,
    ),
    check(
      "reanalysis_requests_reason_check",
      sql`${table.reason} in ('incorrect_result', 'incomplete_result', 'new_information', 'other')`,
    ),
    check(
      "reanalysis_requests_outcome_check",
      sql`${table.outcome} in ('queued', 'already_active')`,
    ),
  ],
);

export type AiFeedbackRow = typeof aiFeedback.$inferSelect;
export type CommentProposalRow = typeof commentProposals.$inferSelect;
export type ReanalysisRequestRow = typeof reanalysisRequests.$inferSelect;
