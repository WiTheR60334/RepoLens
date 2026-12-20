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
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { repositories } from "./github";
import { repositoryFiles } from "./indexing";
import { ISSUE_EMBEDDING_DIMENSIONS, issues } from "./triage";

/*
 * Stage 5: the AI investigation engine. An investigation gathers evidence
 * about one issue (the issue and its comments, related issues, source code,
 * commits and pull requests), asks the model for a structured report that
 * cites that evidence by stable ID, and checks every citation in code before
 * the report is stored. Every run is kept, with the model, prompt, retrieval
 * and validator versions that produced it. Nothing here writes to GitHub.
 */

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

/**
 * Line-range chunks of indexed source files, derived from repository_files
 * without any model call, for keyword and path retrieval. A file is chunked
 * again when its blob SHA or the chunker version changes; deleting the file
 * from the index deletes its chunks.
 */
export const codeChunks = pgTable(
  "code_chunks",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    fileId: bigint("file_id", { mode: "number" })
      .notNull()
      .references(() => repositoryFiles.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    /** Blob SHA of the file version this chunk was cut from. */
    blobSha: text("blob_sha").notNull(),
    commitSha: text("commit_sha").notNull(),
    /** 1-based, inclusive. */
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    content: text("content").notNull(),
    /** Path words and identifiers split into words, for the 'simple' tsvector. */
    searchText: text("search_text").notNull(),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`to_tsvector('simple', search_text)`,
    ),
    chunkerVersion: integer("chunker_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_chunks_file_start_idx").on(table.fileId, table.startLine),
    index("code_chunks_repository_path_idx").on(table.repositoryId, table.path),
    index("code_chunks_search_vector_idx").using("gin", table.searchVector),
    check(
      "code_chunks_line_range_check",
      sql`${table.startLine} >= 1 and ${table.endLine} >= ${table.startLine}`,
    ),
  ],
);

/** Dimensions of code chunk vectors: the same model and size as issues (D5). */
export const CODE_EMBEDDING_DIMENSIONS = ISSUE_EMBEDDING_DIMENSIONS;

/**
 * Vectors of code chunks for semantic code search, one per chunk and model.
 * A chunk is cut again (and so loses its vector through the foreign key)
 * when its file changes, so only changed files are embedded again.
 * `source_sha256` is the hash of the exact text that was embedded.
 */
export const codeChunkEmbeddings = pgTable(
  "code_chunk_embeddings",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    chunkId: bigint("chunk_id", { mode: "number" })
      .notNull()
      .references(() => codeChunks.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    taskType: text("task_type").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    embedding: vector("embedding", { dimensions: CODE_EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_chunk_embeddings_chunk_model_idx").on(
      table.chunkId,
      table.model,
      table.dimensions,
    ),
    index("code_chunk_embeddings_repository_idx").on(table.repositoryId, table.model),
  ],
);

export type CodeChunkEmbeddingRow = typeof codeChunkEmbeddings.$inferSelect;

export const INVESTIGATION_TRIGGERS = ["manual"] as const;
export type InvestigationTrigger = (typeof INVESTIGATION_TRIGGERS)[number];

export const INVESTIGATION_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];
export const ACTIVE_INVESTIGATION_STATUSES = ["queued", "running"] as const;

export const INVESTIGATION_PHASES = [
  "pending",
  /** Chunking changed source files and embedding the issue. */
  "preparing",
  /** Retrieving issues, code, commits and pull requests; storing evidence. */
  "gathering",
  /** Model call, citation validation, saving the report. */
  "analyzing",
  "done",
] as const;
export type InvestigationPhase = (typeof INVESTIGATION_PHASES)[number];

export const EVIDENCE_SUFFICIENCY = ["sufficient", "partial", "insufficient"] as const;
export type EvidenceSufficiency = (typeof EVIDENCE_SUFFICIENCY)[number];
export const REPORT_CONFIDENCES = ["low", "medium", "high"] as const;
export type ReportConfidence = (typeof REPORT_CONFIDENCES)[number];

export const EVIDENCE_KINDS = [
  "issue",
  "comment",
  "code",
  "commit",
  "pull_request",
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const ISSUE_RELATIONSHIPS = [
  "same_problem",
  "similar_symptoms",
  "previous_fix",
  "context",
] as const;
export type IssueRelationship = (typeof ISSUE_RELATIONSHIPS)[number];

export const CHANGE_RELATIONSHIPS = [
  "possible_cause",
  "possible_fix",
  "touched_area",
  "context",
] as const;
export type ChangeRelationship = (typeof CHANGE_RELATIONSHIPS)[number];

/**
 * Where a statement's support comes from, decided by code from the kinds of
 * its valid citations:
 *  - repository: at least one code excerpt, commit or pull request;
 *  - related_issues: other issues, but no code, commit or pull request;
 *  - issue_report: only the investigated issue and its comments, which are
 *    what the reporter says, not independent proof.
 */
export const EVIDENCE_BASES = ["repository", "related_issues", "issue_report"] as const;
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number];

/** A name from the issue that the repository index does not contain. */
export type MissingReference = { kind: "path" | "identifier"; value: string };

/**
 * The stored report: the model's answer after server-side validation. Every
 * evidence ID in it exists in the investigation's evidence, every file path
 * and line range lies inside code the model was shown, and every commit or
 * pull request is one that was retrieved. Facts always cite evidence;
 * hypotheses are kept apart from facts and marked unsupported when none of
 * their citations survived.
 */
export type InvestigationReport = {
  problemSummary: string;
  evidenceSufficiency: EvidenceSufficiency;
  sufficiencyNote: string;
  components: {
    name: string;
    reason: string;
    evidenceIds: string[];
    /** Absent in reports from citations-v1. */
    basis?: EvidenceBasis;
    /** The component is a name from the issue that the index does not contain. */
    notFoundInRepository?: boolean;
  }[];
  facts: {
    statement: string;
    evidenceIds: string[];
    /** Absent in reports from citations-v1. */
    basis?: EvidenceBasis;
  }[];
  hypotheses: {
    title: string;
    explanation: string;
    likelihood: ReportConfidence;
    supportingEvidenceIds: string[];
    contradictingEvidenceIds: string[];
    verification: string;
    /** False when no supporting citation survived validation. */
    supported: boolean;
    /** Basis of the supporting citations, or "none". Absent in citations-v1. */
    support?: EvidenceBasis | "none";
    /**
     * True only when code, a commit or a pull request supports it and it
     * names nothing the index lacks. Absent in citations-v1.
     */
    verified?: boolean;
    /** Names in the hypothesis that were not found in the indexed repository. */
    unverifiedReferences?: string[];
  }[];
  relevantFiles: {
    evidenceId: string;
    path: string;
    startLine: number;
    endLine: number;
    reason: string;
  }[];
  relatedIssues: {
    evidenceId: string;
    number: number;
    relationship: IssueRelationship;
    explanation: string;
  }[];
  relatedChanges: {
    evidenceId: string;
    kind: "commit" | "pull_request";
    /** Full commit SHA or pull request number, from the evidence, not the model. */
    ref: string;
    relationship: ChangeRelationship;
    explanation: string;
  }[];
  nextSteps: { step: string; rationale: string; evidenceIds: string[] }[];
  /** Confidence after code adjusts the model's own for evidence and validation. */
  confidence: ReportConfidence;
  modelConfidence: ReportConfidence;
  limitations: string[];
  /** Names from the issue not found in the indexed repository. Absent in citations-v1. */
  missingReferences?: MissingReference[];
};

export const CITATION_ISSUE_KINDS = [
  "unknown_evidence",
  "wrong_evidence_kind",
  "path_mismatch",
  "invalid_line_range",
  "line_range_outside_evidence",
  "unverified_mention",
  "uncited_fact",
  "unsupported_hypothesis",
  "duplicate_entry",
] as const;
export type CitationIssueKind = (typeof CITATION_ISSUE_KINDS)[number];

/** What the validator checked and removed. */
export type CitationValidation = {
  validatorVersion: string;
  /** Evidence references and file ranges checked. */
  checked: number;
  valid: number;
  /** Citations, entries or mentions removed or rewritten. */
  removed: number;
  /**
   * Valid citations of a narrower line range inside a code excerpt that was
   * shown, mapped to that excerpt's ID. Absent in citations-v1.
   */
  narrowed?: number;
  issues: { location: string; kind: CitationIssueKind; detail: string }[];
};

/** How an evidence item was found. */
export type EvidenceSignals = {
  reasons: string[];
  score: number | null;
  vectorSimilarity?: number | null;
  keywordRank?: number | null;
  /** Code only (evidence-v3): rank and cosine similarity in semantic code search. */
  semanticRank?: number | null;
  semanticSimilarity?: number | null;
};

export type EvidenceMetadata = {
  state?: string | null;
  stateReason?: string | null;
  author?: string | null;
  date?: string | null;
  mergedAt?: string | null;
  files?: string[];
  labels?: string[];
};

export type RetrievalStats = {
  issues: number;
  codeChunks: number;
  commits: number;
  pullRequests: number;
  comments: number;
  /** Set when GitHub history could not be read; the report says so. */
  historyError: string | null;
  /** Indexed commit the code evidence came from, if any. */
  codeCommitSha: string | null;
  injectionFlagged: number;
  /** Limitations known before the model ran; repeated in the report. */
  notes: string[];
  /** Names from the issue not found in the index (evidence-v2). */
  missingReferences?: MissingReference[];
  /** Files in the repository index when the evidence was gathered (evidence-v2). */
  indexedFileCount?: number;
  /** Semantic code search over chunk embeddings (evidence-v3). */
  semanticCode?: SemanticCodeStats;
};

export type SemanticCodeStats = {
  /** "used": the issue was compared with the embedded chunks. */
  status: "used" | "skipped";
  /** Why it was skipped, in words a person can read. */
  reason: string | null;
  model: string;
  /** Chunks with a vector for this model, and all chunks, when gathered. */
  embeddedChunks: number;
  totalChunks: number;
  /** Semantic matches that made it into the evidence. */
  hitsInEvidence: number;
};

/**
 * One investigation of one issue. Like triage runs, the row is the outbox
 * and the state of a durable workflow: the workflow run ID is the lease, and
 * a replacement driver resumes from the stored phase.
 */
export const investigations = pgTable(
  "investigations",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<InvestigationTrigger>().notNull(),
    status: text("status").$type<InvestigationStatus>().notNull().default("queued"),
    phase: text("phase").$type<InvestigationPhase>().notNull().default("pending"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    pipelineVersion: text("pipeline_version").notNull(),
    /** Issue content hash at request time. */
    inputSha256: text("input_sha256").notNull(),

    workflowRunId: text("workflow_run_id"),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
    waitReason: text("wait_reason"),

    // Versions that produced the result.
    model: text("model"),
    promptVersion: text("prompt_version"),
    embeddingModel: text("embedding_model"),
    retrievalVersion: text("retrieval_version"),
    chunkerVersion: integer("chunker_version"),
    validatorVersion: text("validator_version"),

    // Result.
    evidenceSufficiency: text("evidence_sufficiency").$type<EvidenceSufficiency>(),
    confidence: text("confidence").$type<ReportConfidence>(),
    report: jsonb("report").$type<InvestigationReport>(),
    /** The model's parsed answer before validation, kept for audit. */
    modelOutput: jsonb("model_output").$type<unknown>(),
    validation: jsonb("validation").$type<CitationValidation>(),
    retrievalStats: jsonb("retrieval_stats").$type<RetrievalStats>(),
    evidenceCount: integer("evidence_count"),
    citedEvidenceCount: integer("cited_evidence_count"),

    aiCalls: integer("ai_calls").notNull().default(0),
    aiCacheHits: integer("ai_cache_hits").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("investigations_one_active_per_issue")
      .on(table.issueId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index("investigations_issue_created_idx").on(table.issueId, table.createdAt),
    index("investigations_status_idx").on(table.status, table.heartbeatAt),
    check("investigations_trigger_check", sql`${table.trigger} in ('manual')`),
    check(
      "investigations_status_check",
      sql`${table.status} in ('queued', 'running', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "investigations_phase_check",
      sql`${table.phase} in ('pending', 'preparing', 'gathering', 'analyzing', 'done')`,
    ),
    check(
      "investigations_sufficiency_check",
      sql`${table.evidenceSufficiency} is null or ${table.evidenceSufficiency} in ('sufficient', 'partial', 'insufficient')`,
    ),
    check(
      "investigations_confidence_check",
      sql`${table.confidence} is null or ${table.confidence} in ('low', 'medium', 'high')`,
    ),
  ],
);

/**
 * The evidence of one investigation, exactly as the model saw it.
 * `evidence_key` is stable: the same issue, comment, commit, pull request or
 * file range gets the same key in every investigation (ISSUE-12,
 * COMMENT-987654, COMMIT-1a2b3c4d5e6f, PR-45, FILE-src/a.ts#L10-L58).
 * Citations are checked against these rows.
 */
export const investigationEvidence = pgTable(
  "investigation_evidence",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    investigationId: bigint("investigation_id", { mode: "number" })
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    evidenceKey: text("evidence_key").notNull(),
    kind: text("kind").$type<EvidenceKind>().notNull(),
    /** Order shown to the model (1 = first). */
    rank: integer("rank").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    path: text("path"),
    startLine: integer("start_line"),
    endLine: integer("end_line"),
    commitSha: text("commit_sha"),
    /** Issue or pull request number. */
    number: integer("number"),
    /** The text the model was shown: redacted, capped, never instructions. */
    excerpt: text("excerpt").notNull(),
    contentSha256: text("content_sha256").notNull(),
    signals: jsonb("signals").$type<EvidenceSignals>().notNull(),
    metadata: jsonb("metadata").$type<EvidenceMetadata>().notNull().default({}),
    /** Patterns that looked like instructions to an AI (treated as data). */
    injectionFlags: jsonb("injection_flags").$type<string[]>().notNull().default([]),
    /** Whether the validated report cites this item. */
    cited: boolean("cited").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("investigation_evidence_key_idx").on(
      table.investigationId,
      table.evidenceKey,
    ),
    check(
      "investigation_evidence_kind_check",
      sql`${table.kind} in ('issue', 'comment', 'code', 'commit', 'pull_request')`,
    ),
  ],
);

export type CodeChunkRow = typeof codeChunks.$inferSelect;
export type InvestigationRow = typeof investigations.$inferSelect;
export type InvestigationEvidenceRow = typeof investigationEvidence.$inferSelect;
