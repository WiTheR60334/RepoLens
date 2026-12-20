import "server-only";

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { toAiProviderError } from "@/server/ai/errors";
import type { AiGateway } from "@/server/ai/gateway";
import type { Database } from "@/server/db/client";
import {
  ACTIVE_INVESTIGATION_STATUSES,
  ISSUE_EMBEDDING_DIMENSIONS,
  investigationEvidence,
  investigations,
  issues,
  issueTriageRuns,
  repositories,
  type InvestigationEvidenceRow,
  type InvestigationRow,
  type IssueRow,
  type RepositoryRow,
  type RetrievalStats,
  type SemanticCodeStats,
  CODE_EMBEDDING_DIMENSIONS,
} from "@/server/db/schema";
import { GitHubRateLimitError } from "@/server/github-api/errors";
import { isVisibilityAllowed } from "@/server/github-app/repository-policy";
import type { Logger } from "@/server/shared/logger";
import {
  EMBED_BATCH_SIZE,
  embedIssues,
  findIssuesNeedingEmbedding,
  loadIssueEmbedding,
} from "@/server/triage/embeddings";
import { retrieveCandidates } from "@/server/triage/retrieve";

import {
  CODE_QUERY_TASK_TYPE,
  codeEmbeddingCoverage,
  codeQueryText,
  semanticCodeHits,
  syncCodeEmbeddings,
} from "./code-embeddings";
import { CHUNK_FILES_PER_BATCH, syncCodeChunks } from "./code-index";
import {
  assembleEvidence,
  codeKey,
  commentKey,
  commitKey,
  EXCERPT_LIMITS,
  issueKey,
  makeEvidence,
  numberLines,
  pullRequestKey,
  type EvidenceItem,
} from "./evidence";
import {
  DEFAULT_HISTORY_LIMITS,
  gatherHistory,
  optional,
  type CommitDetail,
  type GatheredHistory,
  type HistorySource,
  type IssueComment,
} from "./history";
import { buildInvestigationPrompt, INVESTIGATION_SYSTEM_PROMPT } from "./prompt";
import { buildInvestigationQuery, type InvestigationQuery } from "./query";
import { modelReportSchema } from "./report-schema";
import { findMissingReferences, indexSummary } from "./references";
import { searchCode } from "./retrieve-code";
import { newBoundary } from "./safety";
import { insufficientEvidenceReport, validateReport } from "./validate";
import {
  CHUNKER_VERSION,
  CITATION_VALIDATOR_VERSION,
  INVESTIGATION_PROMPT_VERSION,
  INVESTIGATION_RETRIEVAL_VERSION,
} from "./versions";

/*
 * The steps of one investigation: start → prepare → gather → analyze.
 *  - prepare: chunk changed source files (no model), embed the issue, and
 *    embed code chunks that have no vector yet (semantic code search);
 *  - gather: normalise the issue, retrieve related issues (vector + keyword
 *    + exact error text), source code (paths named in the issue + keyword
 *    + semantic code search),
 *    comments, commits and pull requests (GitHub, read-only), and store the
 *    evidence with stable IDs;
 *  - analyze: send the evidence to Gemini, validate every citation against
 *    the stored evidence, and save the report with all versions.
 * Each step is idempotent and guarded by the run's lease, like triage.
 * Provider and GitHub rate limits pause the run ("waiting"); configuration
 * problems fail it. Nothing is ever written to GitHub.
 */

export type InvestigationDeps = {
  db: Database;
  /** Null when Gemini is not configured. */
  gateway: AiGateway | null;
  models: { investigationModel: string; embeddingModel: string };
  /** Opens read-only GitHub history for a repository; throws when unavailable. */
  openHistory: (repository: RepositoryRow) => Promise<HistorySource>;
  maxCodeExcerpts: number;
  logger: Logger;
  now?: () => Date;
  /** Tests only: a fixed evidence boundary. */
  boundary?: () => string;
};

export type InvestigationStepOutcome =
  | { state: "continue" }
  | { state: "done" }
  | { state: "waiting"; until: string; reason: string }
  | { state: "stopped"; reason: "superseded" | "cancelled" | "finished" };

export class InvestigationFatalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "InvestigationFatalError";
    this.code = code;
  }
}

const FATAL_AI_KINDS = new Set([
  "auth",
  "not_configured",
  "model_not_found",
  "invalid_request",
]);
const UNUSABLE_AI_KINDS = new Set(["blocked", "invalid_output"]);

export const DEFAULT_MAX_CODE_EXCERPTS = 10;
const MAX_RELATED_ISSUES = 6;
const MAX_COMMENTS = 12;

const nowOf = (deps: InvestigationDeps) => (deps.now ?? (() => new Date()))();

function requireGateway(deps: InvestigationDeps): AiGateway {
  if (deps.gateway === null) {
    throw new InvestigationFatalError("not_configured", "GEMINI_API_KEY is not set");
  }
  return deps.gateway;
}

async function holdLease(
  deps: InvestigationDeps,
  id: number,
  owner: string,
): Promise<InvestigationRow | null> {
  const [run] = await deps.db
    .update(investigations)
    .set({
      heartbeatAt: nowOf(deps),
      updatedAt: nowOf(deps),
      waitingUntil: null,
      waitReason: null,
    })
    .where(
      and(
        eq(investigations.id, id),
        eq(investigations.workflowRunId, owner),
        eq(investigations.status, "running"),
      ),
    )
    .returning();
  return run ?? null;
}

async function stoppedReason(
  deps: InvestigationDeps,
  id: number,
): Promise<InvestigationStepOutcome> {
  const [run] = await deps.db
    .select({ status: investigations.status })
    .from(investigations)
    .where(eq(investigations.id, id));
  if (!run || run.status === "cancelled")
    return { state: "stopped", reason: "cancelled" };
  if (run.status === "completed" || run.status === "failed") {
    return { state: "stopped", reason: "finished" };
  }
  return { state: "stopped", reason: "superseded" };
}

async function wait(
  deps: InvestigationDeps,
  id: number,
  owner: string,
  until: Date,
  reason: string,
): Promise<InvestigationStepOutcome> {
  await deps.db
    .update(investigations)
    .set({ waitingUntil: until, waitReason: reason, updatedAt: nowOf(deps) })
    .where(and(eq(investigations.id, id), eq(investigations.workflowRunId, owner)));
  deps.logger.info("investigation.waiting", { id, reason, until: until.toISOString() });
  return { state: "waiting", until: until.toISOString(), reason };
}

async function onAiError(
  deps: InvestigationDeps,
  id: number,
  owner: string,
  raw: unknown,
): Promise<InvestigationStepOutcome> {
  const error = toAiProviderError(raw, nowOf(deps));
  if (FATAL_AI_KINDS.has(error.kind)) {
    throw new InvestigationFatalError(error.kind, error.message);
  }
  if (error.waitable) {
    return wait(
      deps,
      id,
      owner,
      error.retryAt ?? new Date(nowOf(deps).getTime() + 60_000),
      error.kind,
    );
  }
  throw error;
}

async function countAi(deps: InvestigationDeps, id: number, calls: number, hits: number) {
  if (calls === 0 && hits === 0) return;
  await deps.db
    .update(investigations)
    .set({
      aiCalls: sql`${investigations.aiCalls} + ${calls}`,
      aiCacheHits: sql`${investigations.aiCacheHits} + ${hits}`,
    })
    .where(eq(investigations.id, id));
}

async function loadIssue(deps: InvestigationDeps, issueId: number): Promise<IssueRow> {
  const [issue] = await deps.db.select().from(issues).where(eq(issues.id, issueId));
  if (!issue)
    throw new InvestigationFatalError("issue_missing", "The issue no longer exists");
  return issue;
}

async function setPhase(
  deps: InvestigationDeps,
  id: number,
  owner: string,
  values: Partial<typeof investigations.$inferInsert>,
) {
  await deps.db
    .update(investigations)
    .set({ ...values, updatedAt: nowOf(deps) })
    .where(and(eq(investigations.id, id), eq(investigations.workflowRunId, owner)));
}

/** Claims a queued investigation and checks the repository is still eligible. */
export async function startInvestigation(
  deps: InvestigationDeps,
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  const [claimed] = await deps.db
    .update(investigations)
    .set({
      status: "running",
      workflowRunId: owner,
      startedAt: sql`coalesce(${investigations.startedAt}, now())`,
      heartbeatAt: nowOf(deps),
      updatedAt: nowOf(deps),
    })
    .where(
      and(
        eq(investigations.id, id),
        inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
        or(isNull(investigations.workflowRunId), eq(investigations.workflowRunId, owner)),
      ),
    )
    .returning();
  if (!claimed) return stoppedReason(deps, id);

  const [repo] = await deps.db
    .select()
    .from(repositories)
    .where(eq(repositories.id, claimed.repositoryId));
  if (
    !repo ||
    repo.selectedAt === null ||
    repo.removedAt !== null ||
    !isVisibilityAllowed(repo.visibility)
  ) {
    await deps.db
      .update(investigations)
      .set({
        status: "cancelled",
        errorCode: "not_tracked",
        finishedAt: nowOf(deps),
        updatedAt: nowOf(deps),
      })
      .where(eq(investigations.id, id));
    return { state: "stopped", reason: "cancelled" };
  }
  requireGateway(deps);
  if (claimed.phase === "pending") {
    await setPhase(deps, id, owner, {
      phase: "preparing",
      model: deps.models.investigationModel,
      embeddingModel: deps.models.embeddingModel,
    });
  }
  return { state: "done" };
}

/** Chunks changed source files (in batches), then embeds the issue if needed. */
export async function prepareInvestigationStep(
  deps: InvestigationDeps,
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  const run = await holdLease(deps, id, owner);
  if (!run) return stoppedReason(deps, id);
  if (run.phase !== "preparing") return { state: "done" };

  const chunked = await syncCodeChunks(deps.db, run.repositoryId);
  if (chunked === CHUNK_FILES_PER_BATCH) return { state: "continue" };

  const gateway = requireGateway(deps);
  const model = deps.models.embeddingModel;
  if ((await loadIssueEmbedding(deps.db, run.issueId, model)) === null) {
    const batch = await findIssuesNeedingEmbedding(
      deps.db,
      run.repositoryId,
      model,
      EMBED_BATCH_SIZE,
      run.issueId,
    );
    try {
      await embedIssues(deps.db, gateway, run.repositoryId, model, batch, {
        repositoryId: run.repositoryId,
        investigationId: id,
      });
      await countAi(deps, id, 1, 0);
    } catch (error) {
      return onAiError(deps, id, owner, error);
    }
  }

  // Code chunk vectors for semantic code search. Unlike the issue's own
  // vector, these are optional: when quota runs out, the investigation goes
  // ahead with what is embedded and records the coverage.
  try {
    const progress = await syncCodeEmbeddings(
      deps.db,
      gateway,
      run.repositoryId,
      model,
      { repositoryId: run.repositoryId, investigationId: id },
      { onRequest: () => countAi(deps, id, 1, 0) },
    );
    if (progress.requests > 0) {
      deps.logger.info("investigation.code_embedded", { id, ...progress });
    }
  } catch (raw) {
    const error = toAiProviderError(raw, nowOf(deps));
    if (FATAL_AI_KINDS.has(error.kind)) {
      throw new InvestigationFatalError(error.kind, error.message);
    }
    deps.logger.warn("investigation.code_embedding_incomplete", {
      id,
      kind: error.kind,
    });
  }
  await setPhase(deps, id, owner, { phase: "gathering" });
  return { state: "done" };
}

/** Candidates taken from semantic code search before fusion. */
export const SEMANTIC_CODE_CANDIDATES = 20;

/**
 * Embeds the issue as a code search query and finds the nearest chunks.
 * Never throws: when it cannot run, the stats say why and code retrieval
 * falls back to paths and keywords alone.
 */
async function semanticCodeSearch(
  deps: InvestigationDeps,
  id: number,
  repositoryId: number,
  queryText: string,
): Promise<{
  hits: { id: number; similarity: number }[];
  stats: Omit<SemanticCodeStats, "hitsInEvidence">;
}> {
  const model = deps.models.embeddingModel;
  const coverage = await codeEmbeddingCoverage(deps.db, repositoryId, model);
  const base = { model, ...coverage };
  if (coverage.totalChunks === 0) {
    return { hits: [], stats: { ...base, status: "skipped", reason: "no indexed code" } };
  }
  if (coverage.embeddedChunks === 0) {
    return {
      hits: [],
      stats: {
        ...base,
        status: "skipped",
        reason: "no code chunk has been embedded yet",
      },
    };
  }
  if (deps.gateway === null || queryText.trim() === "") {
    return {
      hits: [],
      stats: { ...base, status: "skipped", reason: "the model is not configured" },
    };
  }
  try {
    const [vector] = await deps.gateway.embed({
      model,
      texts: [queryText],
      dimensions: CODE_EMBEDDING_DIMENSIONS,
      taskType: CODE_QUERY_TASK_TYPE,
      context: { repositoryId, investigationId: id },
    });
    await countAi(deps, id, 1, 0);
    if (!vector) {
      return {
        hits: [],
        stats: { ...base, status: "skipped", reason: "the query could not be embedded" },
      };
    }
    const hits = await semanticCodeHits(
      deps.db,
      repositoryId,
      model,
      vector,
      SEMANTIC_CODE_CANDIDATES,
    );
    return { hits, stats: { ...base, status: "used", reason: null } };
  } catch (raw) {
    const error = toAiProviderError(raw, nowOf(deps));
    deps.logger.warn("investigation.semantic_code_skipped", { id, kind: error.kind });
    return {
      hits: [],
      stats: {
        ...base,
        status: "skipped",
        reason: `the query could not be embedded (${error.kind.replace(/_/g, " ")})`,
      },
    };
  }
}

function issueText(
  issue: Pick<IssueRow, "title" | "body" | "labels" | "state" | "stateReason">,
) {
  const lines = [`Title: ${issue.title}`];
  if (issue.labels.length) lines.push(`Labels: ${issue.labels.join(", ")}`);
  lines.push(
    `State: ${issue.state}${issue.stateReason ? ` (${issue.stateReason})` : ""}`,
    "",
    issue.body || "(empty body)",
  );
  return lines.join("\n");
}

function commitText(
  commit: GatheredHistory["commits"][number]["commit"],
  relevant: Set<string>,
) {
  const lines = [commit.message.trim() || "(no message)"];
  const files = "files" in commit ? (commit as CommitDetail).files : null;
  if (files && files.length > 0) {
    lines.push(
      "",
      "Changed files:",
      ...files
        .slice(0, 20)
        .map(
          (file) =>
            `- ${file.filename} (${file.status}, +${file.additions} -${file.deletions})`,
        ),
    );
    const patches = [...files]
      .sort((a, b) => Number(relevant.has(b.filename)) - Number(relevant.has(a.filename)))
      .filter((file) => file.patch)
      .slice(0, 3);
    for (const file of patches) {
      lines.push("", `Patch of ${file.filename}:`, file.patch!.slice(0, 800));
    }
  }
  return lines.join("\n");
}

/** Picks the first few and the latest comments. */
function selectComments(comments: readonly IssueComment[]): IssueComment[] {
  if (comments.length <= MAX_COMMENTS) return [...comments];
  return [...comments.slice(0, 4), ...comments.slice(-(MAX_COMMENTS - 4))];
}

/**
 * Normalises the issue, retrieves every kind of evidence and stores it with
 * stable IDs. GitHub history is optional: if it cannot be read, the report
 * says so. A GitHub rate limit pauses the run until the reset.
 */
export async function gatherInvestigationStep(
  deps: InvestigationDeps,
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  const run = await holdLease(deps, id, owner);
  if (!run) return stoppedReason(deps, id);
  if (run.phase !== "gathering") return { state: "done" };
  const issue = await loadIssue(deps, run.issueId);
  const [repo] = await deps.db
    .select()
    .from(repositories)
    .where(eq(repositories.id, run.repositoryId));
  if (!repo) throw new InvestigationFatalError("not_tracked", "The repository is gone");
  const [triage] = await deps.db
    .select()
    .from(issueTriageRuns)
    .where(
      and(eq(issueTriageRuns.issueId, issue.id), eq(issueTriageRuns.status, "completed")),
    )
    .orderBy(desc(issueTriageRuns.id))
    .limit(1);

  const notes: string[] = [];
  let history: HistorySource | null = null;
  let historyError: string | null = null;
  try {
    history = await deps.openHistory(repo);
  } catch (error) {
    historyError = error instanceof Error ? error.message.slice(0, 200) : "unavailable";
    notes.push(
      "Comments, commits and pull requests could not be read from GitHub, so they are not part of this investigation.",
    );
  }

  try {
    const comments = history
      ? selectComments(
          await optional(
            notes,
            "Issue comments",
            () => history.listIssueComments(issue.number, 50),
            [],
          ),
        )
      : [];

    // 1. Understand and normalise the issue.
    const query: InvestigationQuery = buildInvestigationQuery({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      comments: comments.map((comment) => comment.body),
      triage: triage
        ? {
            summary: triage.summary,
            symptoms: triage.symptoms,
            components: triage.components,
            errorMessages: triage.errorMessages,
          }
        : null,
    });

    // 2-3. Related issues: vector + keyword + exact error text, plus #refs.
    const retrieval = await retrieveCandidates(
      deps.db,
      {
        repositoryId: repo.id,
        issueId: issue.id,
        embedding: await loadIssueEmbedding(
          deps.db,
          issue.id,
          deps.models.embeddingModel,
        ),
        embeddingModel: deps.models.embeddingModel,
        embeddingDimensions: ISSUE_EMBEDDING_DIMENSIONS,
        keywordText: [
          issue.title,
          query.summary ?? "",
          ...query.symptoms,
          ...query.components,
          ...query.errorMessages,
        ].join("\n"),
        errorMessages: query.errorMessages,
        labels: issue.labels,
        components: query.components,
      },
      { limit: MAX_RELATED_ISSUES },
    );
    const referenced =
      query.issueRefs.length > 0
        ? await deps.db
            .select({ id: issues.id })
            .from(issues)
            .where(
              and(
                eq(issues.repositoryId, repo.id),
                inArray(issues.number, query.issueRefs),
              ),
            )
        : [];
    const relatedIds = [
      ...referenced.map((row) => row.id),
      ...retrieval.candidates.map((candidate) => candidate.issueId),
    ].filter((value, index, all) => value !== issue.id && all.indexOf(value) === index);
    const relatedRows =
      relatedIds.length > 0
        ? await deps.db.select().from(issues).where(inArray(issues.id, relatedIds))
        : [];
    const relatedById = new Map(relatedRows.map((row) => [row.id, row]));
    const signalsById = new Map(retrieval.candidates.map((c) => [c.issueId, c.signals]));
    const referencedIds = new Set(referenced.map((row) => row.id));
    const related = relatedIds.flatMap((relatedId) => {
      const row = relatedById.get(relatedId);
      return row ? [row] : [];
    });

    // 4. Source code: paths, keywords and semantic code search.
    const semantic = await semanticCodeSearch(
      deps,
      id,
      repo.id,
      codeQueryText({
        title: issue.title,
        body: issue.body,
        summary: query.summary,
        symptoms: query.symptoms,
        components: query.components,
        errorMessages: query.errorMessages,
        comments: comments.map((comment) => comment.body),
      }),
    );
    const codeHits = await searchCode(deps.db, repo.id, query, {
      limit: deps.maxCodeExcerpts,
      semantic: semantic.hits,
    });
    const semanticStats: SemanticCodeStats = {
      ...semantic.stats,
      hitsInEvidence: codeHits.filter((hit) => hit.semanticRank !== null).length,
    };
    if (semanticStats.status === "skipped" && semanticStats.totalChunks > 0) {
      notes.push(
        `Semantic code search was not used (${semanticStats.reason}), so code was found by paths and keywords only.`,
      );
    } else if (
      semanticStats.status === "used" &&
      semanticStats.embeddedChunks < semanticStats.totalChunks
    ) {
      notes.push(
        `Semantic code search covered ${semanticStats.embeddedChunks} of ${semanticStats.totalChunks} code chunks; the rest are embedded by later investigations.`,
      );
    }
    const relevantPaths = [...new Set(codeHits.map((hit) => hit.chunk.path))];
    // Names the issue relies on that the index does not contain.
    const index =
      repo.indexedCommitSha !== null
        ? await indexSummary(deps.db, repo.id, repo.indexedCommitSha)
        : null;
    const missingReferences = index
      ? await findMissingReferences(deps.db, repo.id, query.namedReferences)
      : [];

    // 5. Commits and pull requests.
    const resolved = related.filter(
      (row) =>
        row.state === "closed" &&
        (row.stateReason === "completed" || row.stateReason === null),
    );
    const gathered: GatheredHistory = history
      ? await gatherHistory(
          history,
          query,
          {
            relevantPaths,
            resolvedIssueNumbers: resolved.map((row) => row.number),
            relatedNumbers: related.map((row) => row.number),
          },
          DEFAULT_HISTORY_LIMITS,
        )
      : { commits: [], pullRequests: [], notes: [] };
    notes.push(...gathered.notes);

    // 6. Evidence with stable IDs.
    const target = makeEvidence({
      key: issueKey(issue.number),
      kind: "issue",
      title: `Issue #${issue.number} (under investigation): ${issue.title}`,
      url: issue.htmlUrl,
      path: null,
      startLine: null,
      endLine: null,
      commitSha: null,
      number: issue.number,
      text: issueText(issue),
      limit: EXCERPT_LIMITS.target,
      signals: { reasons: ["the issue under investigation"], score: null },
      metadata: {
        state: issue.state,
        stateReason: issue.stateReason,
        author: issue.authorLogin,
        date: issue.githubCreatedAt.toISOString(),
        labels: issue.labels,
      },
    });
    const commentItems = comments.map((comment) =>
      makeEvidence({
        key: commentKey(comment.id),
        kind: "comment",
        title: `Comment by ${comment.author ?? "unknown"} on #${issue.number}`,
        url: comment.htmlUrl || null,
        path: null,
        startLine: null,
        endLine: null,
        commitSha: null,
        number: null,
        text: comment.body,
        signals: { reasons: ["comment on the issue"], score: null },
        metadata: { author: comment.author, date: comment.createdAt },
      }),
    );
    const codeItems = codeHits.map((hit) =>
      makeEvidence({
        key: codeKey(hit.chunk.path, hit.chunk.startLine, hit.chunk.endLine),
        kind: "code",
        title: `${hit.chunk.path} lines ${hit.chunk.startLine}-${hit.chunk.endLine}`,
        url: repo.htmlUrl
          ? `${repo.htmlUrl}/blob/${hit.chunk.commitSha}/${hit.chunk.path}#L${hit.chunk.startLine}-L${hit.chunk.endLine}`
          : null,
        path: hit.chunk.path,
        startLine: hit.chunk.startLine,
        endLine: hit.chunk.endLine,
        commitSha: hit.chunk.commitSha,
        number: null,
        text: numberLines(hit.chunk.content, hit.chunk.startLine),
        signals: {
          reasons: hit.reasons,
          score: Number(hit.score.toFixed(6)),
          keywordRank: hit.keywordRank,
          semanticRank: hit.semanticRank,
          semanticSimilarity: hit.semanticSimilarity,
        },
        metadata: {},
      }),
    );
    const issueItems = related.map((row) => {
      const signals = signalsById.get(row.id);
      const reasons = [
        ...(referencedIds.has(row.id) ? ["referenced in the issue"] : []),
        ...(signals?.vectorRank ? [`semantic match #${signals.vectorRank}`] : []),
        ...(signals?.keywordRank ? [`keyword match #${signals.keywordRank}`] : []),
        ...(signals?.errorMessageMatch ? ["same error message"] : []),
        ...(row.state === "closed" && row.stateReason === "completed"
          ? ["resolved"]
          : []),
      ];
      return makeEvidence({
        key: issueKey(row.number),
        kind: "issue",
        title: `Issue #${row.number}: ${row.title}`,
        url: row.htmlUrl,
        path: null,
        startLine: null,
        endLine: null,
        commitSha: null,
        number: row.number,
        text: issueText(row),
        signals: {
          reasons,
          score: signals?.fusedScore ?? null,
          vectorSimilarity: signals?.vectorSimilarity ?? null,
          keywordRank: signals?.keywordRank ?? null,
        },
        metadata: {
          state: row.state,
          stateReason: row.stateReason,
          date: row.githubCreatedAt.toISOString(),
          labels: row.labels,
        },
      });
    });
    const relevantSet = new Set(relevantPaths);
    const commitItems = gathered.commits.map((entry) =>
      makeEvidence({
        key: commitKey(entry.commit.sha),
        kind: "commit",
        title: `Commit ${entry.commit.sha.slice(0, 12)}: ${entry.commit.message.split("\n")[0]!.slice(0, 200)}`,
        url: entry.commit.htmlUrl || null,
        path: null,
        startLine: null,
        endLine: null,
        commitSha: entry.commit.sha.toLowerCase(),
        number: null,
        text: commitText(entry.commit, relevantSet),
        signals: { reasons: entry.reasons, score: entry.score },
        metadata: {
          author: entry.commit.author,
          date: entry.commit.date,
          files:
            "files" in entry.commit
              ? (entry.commit as CommitDetail).files.slice(0, 30).map((f) => f.filename)
              : [],
        },
      }),
    );
    const prItems = gathered.pullRequests.map((entry) =>
      makeEvidence({
        key: pullRequestKey(entry.pullRequest.number),
        kind: "pull_request",
        title: `Pull request #${entry.pullRequest.number}: ${entry.pullRequest.title}`,
        url: entry.pullRequest.htmlUrl || null,
        path: null,
        startLine: null,
        endLine: null,
        commitSha: null,
        number: entry.pullRequest.number,
        text: [
          entry.pullRequest.body || "(no description)",
          ...(entry.files.length > 0
            ? [
                "",
                "Changed files:",
                ...entry.files.slice(0, 25).map((file) => `- ${file}`),
              ]
            : []),
        ].join("\n"),
        signals: { reasons: entry.reasons, score: entry.score },
        metadata: {
          state: entry.pullRequest.state,
          mergedAt: entry.pullRequest.mergedAt,
          author: entry.pullRequest.author,
          date: entry.pullRequest.updatedAt,
          files: entry.files.slice(0, 30),
        },
      }),
    );

    const assembled = assembleEvidence([
      [target],
      commentItems,
      codeItems,
      issueItems,
      commitItems,
      prItems,
    ]);
    if (assembled.dropped > 0) {
      notes.push(
        `${assembled.dropped} lower-ranked evidence items were left out to fit the model's input limit.`,
      );
    }
    if (repo.indexedCommitSha === null) {
      notes.push(
        "The repository has not been indexed yet, so no source code could be searched.",
      );
    } else if (codeItems.length === 0) {
      notes.push(
        "No source code matched the issue's paths, identifiers, keywords or meaning.",
      );
    }
    const stats: RetrievalStats = {
      issues: issueItems.length,
      codeChunks: codeItems.length,
      commits: commitItems.length,
      pullRequests: prItems.length,
      comments: commentItems.length,
      historyError,
      codeCommitSha: codeHits[0]?.chunk.commitSha ?? repo.indexedCommitSha,
      injectionFlagged: assembled.items.filter((item) => item.injectionFlags.length > 0)
        .length,
      notes: [...new Set(notes)],
      missingReferences,
      ...(index ? { indexedFileCount: index.fileCount } : {}),
      semanticCode: semanticStats,
    };

    const stored = await deps.db.transaction(async (tx) => {
      const [owned] = await tx
        .update(investigations)
        .set({
          phase: "analyzing",
          retrievalVersion: INVESTIGATION_RETRIEVAL_VERSION,
          chunkerVersion: CHUNKER_VERSION,
          retrievalStats: stats,
          evidenceCount: assembled.items.length,
          updatedAt: nowOf(deps),
        })
        .where(
          and(
            eq(investigations.id, id),
            eq(investigations.workflowRunId, owner),
            eq(investigations.status, "running"),
          ),
        )
        .returning({ id: investigations.id });
      if (!owned) return false;
      await tx
        .delete(investigationEvidence)
        .where(eq(investigationEvidence.investigationId, id));
      for (let i = 0; i < assembled.items.length; i += 100) {
        await tx.insert(investigationEvidence).values(
          assembled.items.slice(i, i + 100).map((item) => ({
            investigationId: id,
            evidenceKey: item.key,
            kind: item.kind,
            rank: item.rank,
            title: item.title,
            url: item.url,
            path: item.path,
            startLine: item.startLine,
            endLine: item.endLine,
            commitSha: item.commitSha,
            number: item.number,
            excerpt: item.excerpt,
            contentSha256: item.contentSha256,
            signals: item.signals,
            metadata: item.metadata,
            injectionFlags: item.injectionFlags,
          })),
        );
      }
      return true;
    });
    if (!stored) return stoppedReason(deps, id);
    deps.logger.info("investigation.gathered", { id, ...stats });
    return { state: "done" };
  } catch (error) {
    if (error instanceof GitHubRateLimitError) {
      return wait(deps, id, owner, error.resetAt, `github_${error.kind}_rate_limit`);
    }
    throw error;
  }
}

export function evidenceFromRow(row: InvestigationEvidenceRow): EvidenceItem {
  return {
    key: row.evidenceKey,
    kind: row.kind,
    rank: row.rank,
    title: row.title,
    url: row.url,
    path: row.path,
    startLine: row.startLine,
    endLine: row.endLine,
    commitSha: row.commitSha,
    number: row.number,
    excerpt: row.excerpt,
    contentSha256: row.contentSha256,
    signals: row.signals,
    metadata: row.metadata,
    injectionFlags: row.injectionFlags,
  };
}

/**
 * Sends the evidence to the model, validates every citation and saves the
 * report. With nothing but the issue itself to go on, no model is called and
 * an "insufficient evidence" report is stored instead.
 */
export async function analyzeInvestigationStep(
  deps: InvestigationDeps,
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  const run = await holdLease(deps, id, owner);
  if (!run) return stoppedReason(deps, id);
  if (run.phase !== "analyzing") return { state: "done" };
  const gateway = requireGateway(deps);
  const issue = await loadIssue(deps, run.issueId);
  const [repo] = await deps.db
    .select()
    .from(repositories)
    .where(eq(repositories.id, run.repositoryId));
  const rows = await deps.db
    .select()
    .from(investigationEvidence)
    .where(eq(investigationEvidence.investigationId, id))
    .orderBy(investigationEvidence.rank);
  const evidence = rows.map(evidenceFromRow);
  const targetKey = issueKey(issue.number);
  const stats = run.retrievalStats;
  const context = {
    evidence,
    targetNumber: issue.number,
    retrievalLimitations: stats?.notes ?? [],
    missingReferences: stats?.missingReferences ?? [],
    index:
      stats?.indexedFileCount !== undefined
        ? {
            fileCount: stats.indexedFileCount,
            commitSha: stats.codeCommitSha ?? repo?.indexedCommitSha ?? null,
          }
        : null,
  };
  const hasSupport = evidence.some(
    (item) => item.key !== targetKey && item.kind !== "comment",
  );

  let result;
  let modelOutput: unknown = null;
  let usedModel: string | null = null;
  if (!hasSupport) {
    result = insufficientEvidenceReport({ ...context, title: issue.title });
  } else {
    const boundary = (deps.boundary ?? newBoundary)();
    try {
      const answer = await gateway.generateStructured({
        purpose: "investigate",
        model: deps.models.investigationModel,
        promptVersion: INVESTIGATION_PROMPT_VERSION,
        system: INVESTIGATION_SYSTEM_PROMPT,
        prompt: buildInvestigationPrompt(
          {
            number: issue.number,
            title: issue.title,
            repositoryFullName: repo?.fullName ?? "",
            triageSummary: null,
            missingReferences: context.missingReferences,
          },
          evidence,
          boundary,
        ),
        schema: modelReportSchema,
        maxOutputTokens: 8_192,
        context: { repositoryId: run.repositoryId, investigationId: id },
      });
      await countAi(deps, id, answer.requests, answer.cached ? 1 : 0);
      modelOutput = answer.data;
      usedModel = answer.model;
      result = validateReport(answer.data, context);
    } catch (raw) {
      const error = toAiProviderError(raw, nowOf(deps));
      if (UNUSABLE_AI_KINDS.has(error.kind)) {
        throw new InvestigationFatalError(`model_${error.kind}`, error.message);
      }
      return onAiError(deps, id, owner, error);
    }
  }

  const finishedAt = nowOf(deps);
  const cited = [...result.citedKeys];
  const done = await deps.db.transaction(async (tx) => {
    const [owned] = await tx
      .update(investigations)
      .set({
        status: "completed",
        phase: "done",
        model: usedModel ?? null,
        promptVersion: usedModel ? INVESTIGATION_PROMPT_VERSION : null,
        validatorVersion: CITATION_VALIDATOR_VERSION,
        evidenceSufficiency: result.report.evidenceSufficiency,
        confidence: result.report.confidence,
        report: result.report,
        modelOutput,
        validation: result.validation,
        citedEvidenceCount: evidence.filter((item) => result.citedKeys.has(item.key))
          .length,
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(
        and(
          eq(investigations.id, id),
          eq(investigations.workflowRunId, owner),
          eq(investigations.status, "running"),
        ),
      )
      .returning({ id: investigations.id });
    if (!owned) return false;
    await tx
      .update(investigationEvidence)
      .set({ cited: false })
      .where(eq(investigationEvidence.investigationId, id));
    if (cited.length > 0) {
      await tx
        .update(investigationEvidence)
        .set({ cited: true })
        .where(
          and(
            eq(investigationEvidence.investigationId, id),
            inArray(investigationEvidence.evidenceKey, cited),
          ),
        );
    }
    return true;
  });
  if (!done) return stoppedReason(deps, id);
  deps.logger.info("investigation.completed", {
    id,
    sufficiency: result.report.evidenceSufficiency,
    confidence: result.report.confidence,
    citationsChecked: result.validation.checked,
    citationsRemoved: result.validation.removed,
  });
  return { state: "done" };
}

export async function failInvestigation(
  deps: InvestigationDeps,
  id: number,
  owner: string,
  failure: { code: string; message: string },
): Promise<void> {
  await deps.db
    .update(investigations)
    .set({
      status: "failed",
      errorCode: failure.code.slice(0, 64),
      errorMessage: failure.message.slice(0, 500),
      finishedAt: nowOf(deps),
      updatedAt: nowOf(deps),
    })
    .where(
      and(
        eq(investigations.id, id),
        inArray(investigations.status, [...ACTIVE_INVESTIGATION_STATUSES]),
        or(isNull(investigations.workflowRunId), eq(investigations.workflowRunId, owner)),
      ),
    );
}
