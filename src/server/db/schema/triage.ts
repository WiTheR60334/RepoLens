import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { repositories } from "./github";

/*
 * Stage 4: intelligent issue triage. Issues are mirrored from GitHub,
 * embedded with Gemini, classified, and compared with earlier issues of the
 * same repository. Every model output records the model and prompt version
 * that produced it. Duplicate suggestions are suggestions only: nothing here
 * closes, labels or merges an issue, and a person confirms or rejects each.
 */

/** Dimensions of every stored issue vector (decision D5). */
export const ISSUE_EMBEDDING_DIMENSIONS = 768;

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

export const ISSUE_STATES = ["open", "closed"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

/**
 * GitHub issues of tracked repositories (pull requests excluded), kept in
 * step by webhooks and by an incremental sync. `content_sha256` covers the
 * normalised title, body and labels, so an edit that changes nothing
 * searchable does not trigger new model calls. `search_vector` is generated
 * by Postgres for keyword retrieval.
 */
export const issues = pgTable(
  "issues",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    githubIssueId: bigint("github_issue_id", { mode: "number" }).notNull().unique(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    /** Normalised and length-capped body (see triage/normalize.ts). */
    body: text("body").notNull().default(""),
    state: text("state").$type<IssueState>().notNull(),
    /** GitHub's close reason: "completed", "not_planned", "duplicate", ... */
    stateReason: text("state_reason"),
    labels: jsonb("labels").$type<string[]>().notNull().default([]),
    authorLogin: text("author_login"),
    htmlUrl: text("html_url").notNull(),
    commentsCount: integer("comments_count").notNull().default(0),
    contentSha256: text("content_sha256").notNull(),
    githubCreatedAt: timestamp("github_created_at", { withTimezone: true }).notNull(),
    githubUpdatedAt: timestamp("github_updated_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(body, '')), 'B')`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issues_repository_number_idx").on(table.repositoryId, table.number),
    index("issues_repository_created_idx").on(table.repositoryId, table.githubCreatedAt),
    index("issues_search_vector_idx").using("gin", table.searchVector),
    check("issues_state_check", sql`${table.state} in ('open', 'closed')`),
  ],
);

/**
 * One vector per issue and embedding model. `source_sha256` is the hash of
 * the exact text that was embedded: when it matches the issue's current
 * text, the stored vector is reused instead of calling the model again.
 * Search compares vectors of one model and dimension only.
 */
export const issueEmbeddings = pgTable(
  "issue_embeddings",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    taskType: text("task_type").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    embedding: vector("embedding", { dimensions: ISSUE_EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_embeddings_issue_model_idx").on(
      table.issueId,
      table.model,
      table.dimensions,
    ),
    index("issue_embeddings_repository_idx").on(table.repositoryId, table.model),
  ],
);

export const AI_CALL_PURPOSES = [
  "classify",
  "judge_duplicates",
  "embed",
  "investigate",
] as const;
export type AiCallPurpose = (typeof AI_CALL_PURPOSES)[number];
export const AI_CALL_STATUSES = ["ok", "cached", "error"] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

/**
 * Every model request, cached answer and provider error, with the model and
 * prompt version. Used for the daily request budget, for debugging, and to
 * show which versions produced a result.
 */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    purpose: text("purpose").$type<AiCallPurpose>().notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version"),
    inputSha256: text("input_sha256").notNull(),
    status: text("status").$type<AiCallStatus>().notNull(),
    /** Provider error kind, e.g. "rate_limited", "quota_exhausted". */
    errorCode: text("error_code"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    /** Texts in an embedding batch; 1 for generation. */
    items: integer("items").notNull().default(1),
    latencyMs: integer("latency_ms"),
    repositoryId: bigint("repository_id", { mode: "number" }).references(
      () => repositories.id,
      { onDelete: "set null" },
    ),
    triageRunId: bigint("triage_run_id", { mode: "number" }),
    /** Set for calls made by an issue investigation (Stage 5). */
    investigationId: bigint("investigation_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("ai_calls_created_idx").on(table.createdAt),
    index("ai_calls_run_idx").on(table.triageRunId),
    index("ai_calls_investigation_idx").on(table.investigationId),
    check(
      "ai_calls_purpose_check",
      sql`${table.purpose} in ('classify', 'judge_duplicates', 'embed', 'investigate')`,
    ),
    check("ai_calls_status_check", sql`${table.status} in ('ok', 'cached', 'error')`),
  ],
);

/**
 * Validated model answers keyed by a hash of (purpose, model, prompt
 * version, exact input). Re-triaging an unchanged issue against unchanged
 * candidates is answered from here without a model call. A new model or
 * prompt version is a different key, so old answers are never reused for it.
 */
export const aiResponseCache = pgTable(
  "ai_response_cache",
  {
    cacheKey: text("cache_key").primaryKey(),
    purpose: text("purpose").$type<AiCallPurpose>().notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    response: jsonb("response").$type<unknown>().notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    hits: integer("hits").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
  },
  (table) => [index("ai_response_cache_created_idx").on(table.createdAt)],
);

export const TRIAGE_RUN_TRIGGERS = [
  "opened",
  "edited",
  "reopened",
  "manual",
  "sync",
] as const;
export type TriageRunTrigger = (typeof TRIAGE_RUN_TRIGGERS)[number];

export const TRIAGE_RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;
export type TriageRunStatus = (typeof TRIAGE_RUN_STATUSES)[number];
export const ACTIVE_TRIAGE_RUN_STATUSES = ["queued", "running"] as const;

export const TRIAGE_RUN_PHASES = [
  "pending",
  "embedding",
  "classifying",
  "matching",
  "done",
] as const;
export type TriageRunPhase = (typeof TRIAGE_RUN_PHASES)[number];

export const ISSUE_CATEGORIES = [
  "bug",
  "feature_request",
  "documentation",
  "question",
  "other",
] as const;
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

export const ISSUE_PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];

/**
 * The overall duplicate finding of a run. "insufficient_evidence" means the
 * issue or its candidates did not say enough to decide either way; it is
 * not the same as "no_duplicates".
 */
export const DUPLICATE_STATUSES = [
  "likely_duplicate",
  "possibly_related",
  "no_duplicates",
  "insufficient_evidence",
] as const;
export type DuplicateStatus = (typeof DUPLICATE_STATUSES)[number];

/**
 * One triage of one issue. Like index runs, the row is the source of truth
 * and the workflow run ID is the lease. A new run is created for a changed
 * issue or on request; old runs are kept so results stay explainable.
 */
export const issueTriageRuns = pgTable(
  "issue_triage_runs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<TriageRunTrigger>().notNull(),
    status: text("status").$type<TriageRunStatus>().notNull().default("queued"),
    phase: text("phase").$type<TriageRunPhase>().notNull().default("pending"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Version of the whole pipeline (prompts, retrieval, ranking). */
    pipelineVersion: text("pipeline_version").notNull(),
    /** Issue content hash the run analysed. */
    inputSha256: text("input_sha256").notNull(),

    workflowRunId: text("workflow_run_id"),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    /** Set while the run waits for a provider rate limit or quota to reset. */
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
    waitReason: text("wait_reason"),

    // Classification and extraction.
    category: text("category").$type<IssueCategory>(),
    summary: text("summary"),
    symptoms: jsonb("symptoms").$type<string[]>(),
    components: jsonb("components").$type<string[]>(),
    errorMessages: jsonb("error_messages").$type<string[]>(),
    suggestedPriority: text("suggested_priority").$type<IssuePriority>(),
    priorityRationale: text("priority_rationale"),
    missingInformation: jsonb("missing_information").$type<string[]>(),
    /** False when the issue is too vague to classify or match reliably. */
    hasSufficientDetail: boolean("has_sufficient_detail"),
    classificationModel: text("classification_model"),
    classificationPromptVersion: text("classification_prompt_version"),

    // Duplicate detection.
    duplicateStatus: text("duplicate_status").$type<DuplicateStatus>(),
    duplicateModel: text("duplicate_model"),
    duplicatePromptVersion: text("duplicate_prompt_version"),
    embeddingModel: text("embedding_model"),
    retrievalVersion: text("retrieval_version"),
    candidatesConsidered: integer("candidates_considered"),

    aiCalls: integer("ai_calls").notNull().default(0),
    aiCacheHits: integer("ai_cache_hits").notNull().default(0),
    /**
     * Stage 7: a person asked for a fresh analysis, so model answers are not
     * taken from the AI response cache (the new answers replace the cached ones).
     */
    bypassAiCache: boolean("bypass_ai_cache").notNull().default(false),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_triage_runs_one_active_per_issue")
      .on(table.issueId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index("issue_triage_runs_issue_created_idx").on(table.issueId, table.createdAt),
    index("issue_triage_runs_status_idx").on(table.status, table.heartbeatAt),
    check(
      "issue_triage_runs_trigger_check",
      sql`${table.trigger} in ('opened', 'edited', 'reopened', 'manual', 'sync')`,
    ),
    check(
      "issue_triage_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "issue_triage_runs_phase_check",
      sql`${table.phase} in ('pending', 'embedding', 'classifying', 'matching', 'done')`,
    ),
    check(
      "issue_triage_runs_category_check",
      sql`${table.category} is null or ${table.category} in ('bug', 'feature_request', 'documentation', 'question', 'other')`,
    ),
    check(
      "issue_triage_runs_priority_check",
      sql`${table.suggestedPriority} is null or ${table.suggestedPriority} in ('low', 'medium', 'high', 'critical')`,
    ),
    check(
      "issue_triage_runs_duplicate_status_check",
      sql`${table.duplicateStatus} is null or ${table.duplicateStatus} in ('likely_duplicate', 'possibly_related', 'no_duplicates', 'insufficient_evidence')`,
    ),
  ],
);

export const DUPLICATE_VERDICTS = [
  "duplicate",
  "related",
  "not_related",
  "insufficient_evidence",
] as const;
export type DuplicateVerdict = (typeof DUPLICATE_VERDICTS)[number];

export const VERDICT_CONFIDENCES = ["low", "medium", "high"] as const;
export type VerdictConfidence = (typeof VERDICT_CONFIDENCES)[number];

/** How a candidate was found and scored; stored so a ranking can be explained. */
export type RetrievalSignals = {
  vectorSimilarity: number | null;
  vectorRank: number | null;
  keywordRank: number | null;
  keywordScore: number | null;
  errorMessageMatch: boolean;
  sharedLabels: string[];
  sharedComponents: string[];
  fusedScore: number;
};

/**
 * Candidate duplicates of one run, ranked. Every candidate the model judged
 * is stored, including "not_related" ones, so precision can be audited.
 */
export const duplicateSuggestions = pgTable(
  "duplicate_suggestions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    triageRunId: bigint("triage_run_id", { mode: "number" })
      .notNull()
      .references(() => issueTriageRuns.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    candidateIssueId: bigint("candidate_issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    verdict: text("verdict").$type<DuplicateVerdict>().notNull(),
    /** The model's stated confidence: a label, not a probability. */
    confidence: text("confidence").$type<VerdictConfidence>().notNull(),
    explanation: text("explanation").notNull(),
    sharedSignals: jsonb("shared_signals").$type<string[]>().notNull().default([]),
    differences: jsonb("differences").$type<string[]>().notNull().default([]),
    retrieval: jsonb("retrieval").$type<RetrievalSignals>().notNull(),
    vectorSimilarity: real("vector_similarity"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("duplicate_suggestions_run_candidate_idx").on(
      table.triageRunId,
      table.candidateIssueId,
    ),
    index("duplicate_suggestions_issue_idx").on(table.issueId),
    check(
      "duplicate_suggestions_verdict_check",
      sql`${table.verdict} in ('duplicate', 'related', 'not_related', 'insufficient_evidence')`,
    ),
    check(
      "duplicate_suggestions_confidence_check",
      sql`${table.confidence} in ('low', 'medium', 'high')`,
    ),
  ],
);

export const DUPLICATE_REVIEW_DECISIONS = ["confirmed", "rejected"] as const;
export type DuplicateReviewDecision = (typeof DUPLICATE_REVIEW_DECISIONS)[number];

/**
 * A person's decision that `issue` is (confirmed) or is not (rejected) a
 * duplicate of `candidate`. One row per ordered pair, so the decision
 * survives re-triage and later runs show it. A confirmation is recorded
 * here only: RepoLens does not close, label or comment on the issue.
 */
export const duplicateReviews = pgTable(
  "duplicate_reviews",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    candidateIssueId: bigint("candidate_issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    decision: text("decision").$type<DuplicateReviewDecision>().notNull(),
    /** The suggestion that was reviewed, kept for the record. */
    suggestionId: bigint("suggestion_id", { mode: "number" }).references(
      () => duplicateSuggestions.id,
      { onDelete: "set null" },
    ),
    reviewedByUserId: text("reviewed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("duplicate_reviews_pair_idx").on(table.issueId, table.candidateIssueId),
    index("duplicate_reviews_repository_idx").on(table.repositoryId),
    check(
      "duplicate_reviews_decision_check",
      sql`${table.decision} in ('confirmed', 'rejected')`,
    ),
    check(
      "duplicate_reviews_distinct_issues",
      sql`${table.issueId} <> ${table.candidateIssueId}`,
    ),
  ],
);

export type IssueRow = typeof issues.$inferSelect;
export type IssueEmbeddingRow = typeof issueEmbeddings.$inferSelect;
export type IssueTriageRunRow = typeof issueTriageRuns.$inferSelect;
export type DuplicateSuggestionRow = typeof duplicateSuggestions.$inferSelect;
export type DuplicateReviewRow = typeof duplicateReviews.$inferSelect;
