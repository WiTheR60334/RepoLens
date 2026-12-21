import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { toAiProviderError } from "@/server/ai/errors";
import type { AiGateway } from "@/server/ai/gateway";
import type { Database } from "@/server/db/client";
import {
  ACTIVE_TRIAGE_RUN_STATUSES,
  duplicateSuggestions,
  ISSUE_EMBEDDING_DIMENSIONS,
  issues,
  issueTriageRuns,
  repositories,
  type IssueRow,
  type IssueTriageRunRow,
} from "@/server/db/schema";
import { isVisibilityAllowed } from "@/server/github-app/repository-policy";
import type { Logger } from "@/server/shared/logger";
import { classifyIssue } from "@/server/triage/classify";
import {
  EMBED_BATCH_SIZE,
  embedIssues,
  findIssuesNeedingEmbedding,
  loadIssueEmbedding,
} from "@/server/triage/embeddings";
import {
  judgeCandidates,
  overallDuplicateStatus,
  rankJudgedCandidates,
  type JudgeCandidate,
  type Judgement,
} from "@/server/triage/judge";
import { extractErrorLines } from "@/server/triage/normalize";
import { retrieveCandidates } from "@/server/triage/retrieve";
import {
  CLASSIFY_PROMPT_VERSION,
  DUPLICATE_PROMPT_VERSION,
  RETRIEVAL_VERSION,
} from "@/server/triage/versions";

/*
 * The steps of one triage run: start → embed → classify → match. Each step
 * is idempotent and guarded by the run's lease (the workflow run ID), so a
 * replacement driver can resume from the stored phase, and a superseded one
 * stops without writing. Provider rate limits and quota exhaustion are
 * returned as "waiting" so the workflow sleeps durably; transient errors are
 * thrown for the workflow runtime to retry; configuration problems are fatal.
 */

export type TriageModels = {
  classifyModel: string;
  duplicateModel: string;
  embeddingModel: string;
};

export type TriageDeps = {
  db: Database;
  /** Null when Gemini is not configured. */
  gateway: AiGateway | null;
  models: TriageModels;
  candidateLimit: number;
  logger: Logger;
  now?: () => Date;
  /**
   * Evaluation only: compare an issue with issues opened before it, as if it
   * had just been filed. Production compares with every other issue.
   */
  onlyEarlierCandidates?: boolean;
};

export type TriageStepOutcome =
  | { state: "continue" }
  | { state: "done" }
  | { state: "waiting"; until: string; reason: string }
  | { state: "stopped"; reason: "superseded" | "cancelled" | "finished" };

/** A problem retrying will not fix; the run is marked failed. */
export class TriageFatalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "TriageFatalError";
    this.code = code;
  }
}

const FATAL_AI_KINDS = new Set([
  "auth",
  "not_configured",
  "model_not_found",
  "invalid_request",
]);
/** Answers that cannot be used, but do not stop the rest of the run. */
const DEGRADED_AI_KINDS = new Set(["blocked", "invalid_output"]);

const nowOf = (deps: TriageDeps) => (deps.now ?? (() => new Date()))();

function requireGateway(deps: TriageDeps): AiGateway {
  if (deps.gateway === null) {
    throw new TriageFatalError("not_configured", "GEMINI_API_KEY is not set");
  }
  return deps.gateway;
}

/** Refreshes the heartbeat if `owner` still holds the running run; null otherwise. */
async function holdLease(
  deps: TriageDeps,
  runId: number,
  owner: string,
): Promise<IssueTriageRunRow | null> {
  const [run] = await deps.db
    .update(issueTriageRuns)
    .set({
      heartbeatAt: nowOf(deps),
      updatedAt: nowOf(deps),
      waitingUntil: null,
      waitReason: null,
    })
    .where(
      and(
        eq(issueTriageRuns.id, runId),
        eq(issueTriageRuns.workflowRunId, owner),
        eq(issueTriageRuns.status, "running"),
      ),
    )
    .returning();
  return run ?? null;
}

async function stoppedReason(
  deps: TriageDeps,
  runId: number,
): Promise<TriageStepOutcome> {
  const [run] = await deps.db
    .select({ status: issueTriageRuns.status })
    .from(issueTriageRuns)
    .where(eq(issueTriageRuns.id, runId));
  if (!run || run.status === "cancelled")
    return { state: "stopped", reason: "cancelled" };
  if (run.status === "completed" || run.status === "failed") {
    return { state: "stopped", reason: "finished" };
  }
  return { state: "stopped", reason: "superseded" };
}

/**
 * Turns an AI error into a step outcome: waitable errors pause the run,
 * fatal ones fail it, anything else is rethrown for the runtime to retry.
 */
async function onAiError(
  deps: TriageDeps,
  runId: number,
  owner: string,
  raw: unknown,
): Promise<TriageStepOutcome> {
  const error = toAiProviderError(raw, nowOf(deps));
  if (FATAL_AI_KINDS.has(error.kind)) {
    throw new TriageFatalError(error.kind, error.message);
  }
  if (error.waitable) {
    const until = error.retryAt ?? new Date(nowOf(deps).getTime() + 60_000);
    await deps.db
      .update(issueTriageRuns)
      .set({ waitingUntil: until, waitReason: error.kind, updatedAt: nowOf(deps) })
      .where(
        and(eq(issueTriageRuns.id, runId), eq(issueTriageRuns.workflowRunId, owner)),
      );
    deps.logger.info("triage.waiting", {
      runId,
      reason: error.kind,
      until: until.toISOString(),
    });
    return { state: "waiting", until: until.toISOString(), reason: error.kind };
  }
  throw error;
}

async function countAi(
  deps: TriageDeps,
  runId: number,
  calls: number,
  cacheHits: number,
): Promise<void> {
  if (calls === 0 && cacheHits === 0) return;
  await deps.db
    .update(issueTriageRuns)
    .set({
      aiCalls: sql`${issueTriageRuns.aiCalls} + ${calls}`,
      aiCacheHits: sql`${issueTriageRuns.aiCacheHits} + ${cacheHits}`,
    })
    .where(eq(issueTriageRuns.id, runId));
}

async function loadIssue(deps: TriageDeps, issueId: number): Promise<IssueRow> {
  const [issue] = await deps.db.select().from(issues).where(eq(issues.id, issueId));
  if (!issue) throw new TriageFatalError("issue_missing", "The issue no longer exists");
  return issue;
}

/** Claims a queued run for `owner` and checks the repository is still eligible. */
export async function startTriageRun(
  deps: TriageDeps,
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  const [claimed] = await deps.db
    .update(issueTriageRuns)
    .set({
      status: "running",
      workflowRunId: owner,
      startedAt: sql`coalesce(${issueTriageRuns.startedAt}, now())`,
      heartbeatAt: nowOf(deps),
      updatedAt: nowOf(deps),
    })
    .where(
      and(
        eq(issueTriageRuns.id, runId),
        inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
        or(
          isNull(issueTriageRuns.workflowRunId),
          eq(issueTriageRuns.workflowRunId, owner),
        ),
      ),
    )
    .returning();
  if (!claimed) return stoppedReason(deps, runId);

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
      .update(issueTriageRuns)
      .set({
        status: "cancelled",
        errorCode: "not_tracked",
        finishedAt: nowOf(deps),
        updatedAt: nowOf(deps),
      })
      .where(eq(issueTriageRuns.id, runId));
    return { state: "stopped", reason: "cancelled" };
  }
  requireGateway(deps);
  if (claimed.phase === "pending") {
    await deps.db
      .update(issueTriageRuns)
      .set({ phase: "embedding", embeddingModel: deps.models.embeddingModel })
      .where(eq(issueTriageRuns.id, runId));
  }
  return { state: "done" };
}

/**
 * Embeds the issue (first) and any other issue of the repository whose
 * vector is missing or stale, 100 per step, so candidates are searchable.
 */
export async function embedTriageStep(
  deps: TriageDeps,
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  const run = await holdLease(deps, runId, owner);
  if (!run) return stoppedReason(deps, runId);
  if (run.phase !== "embedding") return { state: "done" };
  const gateway = requireGateway(deps);
  const model = deps.models.embeddingModel;

  const batch = await findIssuesNeedingEmbedding(
    deps.db,
    run.repositoryId,
    model,
    EMBED_BATCH_SIZE,
    run.issueId,
  );
  if (batch.length > 0) {
    try {
      await embedIssues(deps.db, gateway, run.repositoryId, model, batch, {
        repositoryId: run.repositoryId,
        triageRunId: runId,
      });
      await countAi(deps, runId, 1, 0);
    } catch (error) {
      return onAiError(deps, runId, owner, error);
    }
  }
  if (batch.length === EMBED_BATCH_SIZE) return { state: "continue" };
  await deps.db
    .update(issueTriageRuns)
    .set({ phase: "classifying", updatedAt: nowOf(deps) })
    .where(and(eq(issueTriageRuns.id, runId), eq(issueTriageRuns.workflowRunId, owner)));
  return { state: "done" };
}

/** Classifies the issue and extracts summary, symptoms, components, errors, priority. */
export async function classifyTriageStep(
  deps: TriageDeps,
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  const run = await holdLease(deps, runId, owner);
  if (!run) return stoppedReason(deps, runId);
  if (run.phase !== "classifying") return { state: "done" };
  const gateway = requireGateway(deps);
  const issue = await loadIssue(deps, run.issueId);

  let update: Partial<typeof issueTriageRuns.$inferInsert>;
  try {
    const result = await classifyIssue(
      gateway,
      deps.models.classifyModel,
      issue,
      { repositoryId: run.repositoryId, triageRunId: runId },
      { skipCache: run.bypassAiCache },
    );
    await countAi(deps, runId, result.requests, result.cached ? 1 : 0);
    const c = result.data;
    update = {
      category: c.category,
      summary: c.summary,
      symptoms: c.symptoms,
      components: c.components,
      errorMessages: c.error_messages,
      suggestedPriority: c.suggested_priority,
      priorityRationale: c.priority_rationale,
      missingInformation: c.missing_information,
      hasSufficientDetail: c.has_sufficient_detail,
      classificationModel: result.model,
      classificationPromptVersion: result.promptVersion,
    };
  } catch (raw) {
    const error = toAiProviderError(raw, nowOf(deps));
    if (!DEGRADED_AI_KINDS.has(error.kind)) return onAiError(deps, runId, owner, error);
    // Matching still works from the raw text; record why there is no classification.
    deps.logger.warn("triage.classification_unavailable", { runId, kind: error.kind });
    update = {
      classificationModel: deps.models.classifyModel,
      classificationPromptVersion: CLASSIFY_PROMPT_VERSION,
      errorCode: `classification_${error.kind}`,
      errorMessage: error.message,
    };
  }
  await deps.db
    .update(issueTriageRuns)
    .set({ ...update, phase: "matching", updatedAt: nowOf(deps) })
    .where(and(eq(issueTriageRuns.id, runId), eq(issueTriageRuns.workflowRunId, owner)));
  return { state: "done" };
}

/**
 * Retrieves candidates, asks the model to judge them, ranks and stores the
 * suggestions, and completes the run. No candidates means no model call.
 */
export async function matchTriageStep(
  deps: TriageDeps,
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  const run = await holdLease(deps, runId, owner);
  if (!run) return stoppedReason(deps, runId);
  if (run.phase !== "matching") return { state: "done" };
  const gateway = requireGateway(deps);
  const issue = await loadIssue(deps, run.issueId);
  const model = deps.models.embeddingModel;

  const errorMessages = [
    ...new Set([...(run.errorMessages ?? []), ...extractErrorLines(issue.body)]),
  ];
  const keywordText = [
    issue.title,
    ...(run.symptoms ?? []),
    ...(run.components ?? []),
    ...errorMessages,
  ].join("\n");
  const retrieval = await retrieveCandidates(
    deps.db,
    {
      repositoryId: run.repositoryId,
      issueId: issue.id,
      embedding: await loadIssueEmbedding(deps.db, issue.id, model),
      embeddingModel: model,
      embeddingDimensions: ISSUE_EMBEDDING_DIMENSIONS,
      keywordText,
      errorMessages,
      labels: issue.labels,
      components: run.components ?? [],
      createdBefore: deps.onlyEarlierCandidates ? issue.githubCreatedAt : null,
    },
    { limit: deps.candidateLimit },
  );

  const candidateIds = retrieval.candidates.map((c) => c.issueId);
  const candidateRows =
    candidateIds.length > 0
      ? await deps.db.select().from(issues).where(inArray(issues.id, candidateIds))
      : [];
  const latestRuns =
    candidateIds.length > 0
      ? await deps.db
          .selectDistinctOn([issueTriageRuns.issueId], {
            issueId: issueTriageRuns.issueId,
            summary: issueTriageRuns.summary,
            symptoms: issueTriageRuns.symptoms,
            errorMessages: issueTriageRuns.errorMessages,
          })
          .from(issueTriageRuns)
          .where(
            and(
              inArray(issueTriageRuns.issueId, candidateIds),
              eq(issueTriageRuns.status, "completed"),
            ),
          )
          .orderBy(issueTriageRuns.issueId, sql`${issueTriageRuns.id} desc`)
      : [];
  const rowsById = new Map(candidateRows.map((row) => [row.id, row]));
  const extractedById = new Map(latestRuns.map((row) => [row.issueId, row]));
  const candidates: JudgeCandidate[] = retrieval.candidates.flatMap((fused) => {
    const row = rowsById.get(fused.issueId);
    if (!row) return [];
    const extracted = extractedById.get(row.id);
    return [
      {
        issueId: row.id,
        number: row.number,
        title: row.title,
        body: row.body,
        labels: row.labels,
        state: row.state,
        stateReason: row.stateReason,
        createdAt: row.githubCreatedAt,
        summary: extracted?.summary ?? null,
        symptoms: extracted?.symptoms ?? null,
        errorMessages: extracted?.errorMessages ?? null,
        signals: fused.signals,
      },
    ];
  });

  let judgement: Judgement | null = null;
  let fallback: string | undefined;
  let judgeError: string | null = null;
  if (candidates.length > 0) {
    try {
      const result = await judgeCandidates(
        gateway,
        deps.models.duplicateModel,
        {
          number: issue.number,
          title: issue.title,
          body: issue.body,
          labels: issue.labels,
          summary: run.summary,
          symptoms: run.symptoms,
          errorMessages,
        },
        candidates,
        { repositoryId: run.repositoryId, triageRunId: runId },
        { skipCache: run.bypassAiCache },
      );
      await countAi(deps, runId, result.requests, result.cached ? 1 : 0);
      judgement = result.data;
    } catch (raw) {
      const error = toAiProviderError(raw, nowOf(deps));
      if (!DEGRADED_AI_KINDS.has(error.kind)) return onAiError(deps, runId, owner, error);
      deps.logger.warn("triage.judgement_unavailable", { runId, kind: error.kind });
      judgeError = `judgement_${error.kind}`;
      fallback = `No assessment: the model's answer was unusable (${error.kind}). Found by retrieval only.`;
    }
  }

  const ranked = rankJudgedCandidates(candidates, judgement, fallback);
  const status = overallDuplicateStatus(ranked, run.hasSufficientDetail);
  const finishedAt = nowOf(deps);

  const done = await deps.db.transaction(async (tx) => {
    const [owned] = await tx
      .update(issueTriageRuns)
      .set({
        status: "completed",
        phase: "done",
        duplicateStatus: status,
        duplicateModel: candidates.length > 0 ? deps.models.duplicateModel : null,
        duplicatePromptVersion: candidates.length > 0 ? DUPLICATE_PROMPT_VERSION : null,
        embeddingModel: model,
        retrievalVersion: RETRIEVAL_VERSION,
        candidatesConsidered: candidates.length,
        ...(judgeError ? { errorCode: judgeError } : {}),
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(
        and(
          eq(issueTriageRuns.id, runId),
          eq(issueTriageRuns.workflowRunId, owner),
          eq(issueTriageRuns.status, "running"),
        ),
      )
      .returning({ id: issueTriageRuns.id });
    if (!owned) return false;
    await tx
      .delete(duplicateSuggestions)
      .where(eq(duplicateSuggestions.triageRunId, runId));
    if (ranked.length > 0) {
      await tx.insert(duplicateSuggestions).values(
        ranked.map((s) => ({
          triageRunId: runId,
          issueId: issue.id,
          candidateIssueId: s.candidateIssueId,
          rank: s.rank,
          verdict: s.verdict,
          confidence: s.confidence,
          explanation: s.explanation,
          sharedSignals: s.sharedSignals,
          differences: s.differences,
          retrieval: s.signals,
          vectorSimilarity: s.signals.vectorSimilarity,
        })),
      );
    }
    return true;
  });
  if (!done) return stoppedReason(deps, runId);
  deps.logger.info("triage.completed", {
    runId,
    issueId: issue.id,
    duplicateStatus: status,
    candidates: candidates.length,
  });
  return { state: "done" };
}

/** Marks a run failed, if `owner` still drives it. */
export async function failTriageRun(
  deps: TriageDeps,
  runId: number,
  owner: string,
  failure: { code: string; message: string },
): Promise<void> {
  await deps.db
    .update(issueTriageRuns)
    .set({
      status: "failed",
      errorCode: failure.code.slice(0, 64),
      errorMessage: failure.message.slice(0, 500),
      finishedAt: nowOf(deps),
      updatedAt: nowOf(deps),
    })
    .where(
      and(
        eq(issueTriageRuns.id, runId),
        inArray(issueTriageRuns.status, [...ACTIVE_TRIAGE_RUN_STATUSES]),
        or(
          isNull(issueTriageRuns.workflowRunId),
          eq(issueTriageRuns.workflowRunId, owner),
        ),
      ),
    );
}
