import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { repositories } from "./github";

export const INDEX_RUN_TRIGGERS = [
  "selection",
  "push",
  "manual",
  "reconcile",
  "retry",
] as const;
export type IndexRunTrigger = (typeof INDEX_RUN_TRIGGERS)[number];

export const INDEX_RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;
export type IndexRunStatus = (typeof INDEX_RUN_STATUSES)[number];
/** Statuses that hold the repository's single "active run" slot. */
export const ACTIVE_INDEX_RUN_STATUSES = ["queued", "running"] as const;

export const INDEX_RUN_PHASES = [
  "pending",
  "resolving",
  "planning",
  "fetching",
  "finalizing",
  "done",
] as const;
export type IndexRunPhase = (typeof INDEX_RUN_PHASES)[number];

/**
 * One row per indexing attempt of one repository. This row is the source of
 * truth for progress, not the workflow: a workflow run that dies can be
 * replaced by a new one that continues from the phase and work items stored
 * here. At most one run per repository is queued or running (partial unique
 * index below), so concurrent triggers coalesce instead of racing.
 */
export const indexRuns = pgTable(
  "index_runs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<IndexRunTrigger>().notNull(),
    status: text("status").$type<IndexRunStatus>().notNull().default("queued"),
    phase: text("phase").$type<IndexRunPhase>().notNull().default("pending"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Head SHA named by the trigger (e.g. a push), for the record only. */
    requestedSha: text("requested_sha"),
    /**
     * The repository's latest pushed SHA when the run resolved its target. If
     * a push arrives during the run, the two differ at the end and a
     * follow-up run is queued.
     */
    observedShaAtStart: text("observed_sha_at_start"),

    /** Durable workflow run currently driving this index run. */
    workflowRunId: text("workflow_run_id"),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    /** Updated by every step; a stale heartbeat means the driver died. */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),

    defaultBranch: text("default_branch"),
    /** Index state the run started from (null for a first, full index). */
    baseCommitSha: text("base_commit_sha"),
    targetCommitSha: text("target_commit_sha"),
    targetTreeSha: text("target_tree_sha"),
    incremental: boolean("incremental").notNull().default(false),
    /** The limits the run applied, so a result can be explained later. */
    policy: jsonb("policy").$type<Record<string, unknown>>(),

    filesInTree: integer("files_in_tree").notNull().default(0),
    filesExcluded: integer("files_excluded").notNull().default(0),
    filesOverLimit: integer("files_over_limit").notNull().default(0),
    filesAdded: integer("files_added").notNull().default(0),
    filesModified: integer("files_modified").notNull().default(0),
    filesDeleted: integer("files_deleted").notNull().default(0),
    filesUnchanged: integer("files_unchanged").notNull().default(0),
    filesToFetch: integer("files_to_fetch").notNull().default(0),
    filesIndexed: integer("files_indexed").notNull().default(0),
    filesSkipped: integer("files_skipped").notNull().default(0),
    filesFailed: integer("files_failed").notNull().default(0),
    bytesFetched: bigint("bytes_fetched", { mode: "number" }).notNull().default(0),
    githubRequests: integer("github_requests").notNull().default(0),
    /** True when the tree listing had to be split because GitHub truncated it. */
    treeTruncated: boolean("tree_truncated").notNull().default(false),

    /** Set while the run waits for a GitHub rate limit to reset. */
    rateLimitedUntil: timestamp("rate_limited_until", { withTimezone: true }),
    /** Machine-readable failure reason, e.g. "not_public". */
    errorCode: text("error_code"),
    /** Error name and message; no stack traces, tokens or file contents. */
    errorMessage: text("error_message"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("index_runs_one_active_per_repository")
      .on(table.repositoryId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index("index_runs_repository_created_idx").on(table.repositoryId, table.createdAt),
    index("index_runs_status_idx").on(table.status, table.heartbeatAt),
    check(
      "index_runs_trigger_check",
      sql`${table.trigger} in ('selection', 'push', 'manual', 'reconcile', 'retry')`,
    ),
    check(
      "index_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "index_runs_phase_check",
      sql`${table.phase} in ('pending', 'resolving', 'planning', 'fetching', 'finalizing', 'done')`,
    ),
  ],
);

export type IndexWorkChange = "added" | "modified" | "deleted";
export const INDEX_WORK_STATUSES = ["pending", "done", "failed"] as const;
export type IndexWorkStatus = (typeof INDEX_WORK_STATUSES)[number];

/**
 * The work list of one run, written once when the run is planned: files to
 * fetch ("added", "modified") and paths to drop ("deleted"). Fetch steps take
 * pending rows in batches, so an interrupted run resumes with exactly the
 * files it had not finished. Deletions are applied when the run completes,
 * so a renamed file's content can be reused instead of downloaded. Rows are
 * removed when the run completes; failed rows are kept until the next run.
 */
export const indexRunFiles = pgTable(
  "index_run_files",
  {
    indexRunId: bigint("index_run_id", { mode: "number" })
      .notNull()
      .references(() => indexRuns.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    blobSha: text("blob_sha").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** "added", "modified" or "deleted". */
    change: text("change").$type<IndexWorkChange>().notNull(),
    status: text("status").$type<IndexWorkStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (table) => [
    primaryKey({ columns: [table.indexRunId, table.path] }),
    index("index_run_files_pending_idx").on(table.indexRunId, table.status),
    check(
      "index_run_files_change_check",
      sql`${table.change} in ('added', 'modified', 'deleted')`,
    ),
    check(
      "index_run_files_status_check",
      sql`${table.status} in ('pending', 'done', 'failed')`,
    ),
  ],
);

export const REPOSITORY_FILE_STATUSES = ["indexed", "skipped"] as const;
export type RepositoryFileStatus = (typeof REPOSITORY_FILE_STATUSES)[number];

/**
 * The current index of a repository's default branch: one row per file that
 * passed the path, type and size filters. `blob_sha` is Git's own content
 * hash, so an unchanged file is recognised from the tree listing alone and
 * never downloaded again. Files whose content turned out to be unusable
 * (binary, minified, generated) are kept as `skipped` rows without content,
 * so they are not downloaded again either.
 */
export const repositoryFiles = pgTable(
  "repository_files",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    /** Git blob SHA from the tree; changes exactly when the bytes change. */
    blobSha: text("blob_sha").notNull(),
    /** SHA-256 of the extracted (normalised) text; null when skipped. */
    contentSha256: text("content_sha256"),
    sizeBytes: integer("size_bytes").notNull(),
    language: text("language"),
    /** "source", "test", "docs" or "config". */
    category: text("category").notNull(),
    lineCount: integer("line_count"),
    status: text("status").$type<RepositoryFileStatus>().notNull(),
    /** Why the content was not kept, e.g. "binary", "minified", "generated". */
    skipReason: text("skip_reason"),
    /** Extracted UTF-8 text with LF line endings; null when skipped. */
    content: text("content"),
    /** Extraction rules version; a newer version re-processes the file. */
    extractorVersion: integer("extractor_version").notNull(),
    /** Commit at which this version of the file was indexed. */
    commitSha: text("commit_sha").notNull(),
    indexRunId: bigint("index_run_id", { mode: "number" }).references(
      () => indexRuns.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("repository_files_repository_path_idx").on(
      table.repositoryId,
      table.path,
    ),
    check(
      "repository_files_status_check",
      sql`${table.status} in ('indexed', 'skipped')`,
    ),
    check(
      "repository_files_content_matches_status",
      sql`(${table.status} = 'indexed' and ${table.content} is not null) or (${table.status} = 'skipped' and ${table.content} is null)`,
    ),
  ],
);

export type IndexRunRow = typeof indexRuns.$inferSelect;
export type IndexRunFileRow = typeof indexRunFiles.$inferSelect;
export type RepositoryFileRow = typeof repositoryFiles.$inferSelect;
