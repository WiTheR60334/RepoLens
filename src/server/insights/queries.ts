import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";

import {
  computeInsights,
  INSIGHT_CATEGORIES,
  type AccuracyReviewFact,
  type AiCallGroup,
  type InsightCategory,
  type InsightsInput,
  type InsightsSnapshot,
  type InvestigationFact,
  type IssueFact,
  type ReopenFact,
  type ReviewFact,
  type SuggestionFact,
} from "@/lib/insights/metrics";
import type { Executor } from "@/server/db/client";
import {
  aiCalls,
  issueEvents,
  aiFeedback,
  duplicateReviews,
  duplicateSuggestions,
  investigations,
  issues,
  issueTriageRuns,
  repositories,
  webhookDeliveries,
} from "@/server/db/schema";

/*
 * Stage 6: reads the stored rows the Insights dashboard is computed from.
 * Every query is limited to the repository IDs passed in, which the page
 * has already checked the signed-in user may see. The numbers themselves
 * are computed by the pure functions in src/lib/insights/metrics.ts.
 */

function asCategory(value: string | null): InsightCategory | null {
  return value !== null && (INSIGHT_CATEGORIES as readonly string[]).includes(value)
    ? (value as InsightCategory)
    : null;
}

function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** The latest completed triage run of each issue in the given repositories. */
function latestCompletedTriage(db: Executor, repositoryIds: number[]) {
  return db
    .selectDistinctOn([issueTriageRuns.issueId], {
      id: issueTriageRuns.id,
      issueId: issueTriageRuns.issueId,
      category: issueTriageRuns.category,
      components: issueTriageRuns.components,
      errorMessages: issueTriageRuns.errorMessages,
      duplicateStatus: issueTriageRuns.duplicateStatus,
    })
    .from(issueTriageRuns)
    .where(
      and(
        inArray(issueTriageRuns.repositoryId, repositoryIds),
        eq(issueTriageRuns.status, "completed"),
      ),
    )
    .orderBy(issueTriageRuns.issueId, desc(issueTriageRuns.id))
    .as("latest_triage");
}

export async function loadInsightsInput(
  db: Executor,
  repositoryIds: number[],
  now: Date,
): Promise<InsightsInput> {
  if (repositoryIds.length === 0) {
    return {
      now,
      issues: [],
      suggestions: [],
      reviews: [],
      reopens: [],
      investigations: [],
      aiCalls: [],
      accuracyReviews: [],
    };
  }
  const latest = latestCompletedTriage(db, repositoryIds);

  const accuracyRows = await db
    .select({
      target: aiFeedback.targetType,
      verdict: aiFeedback.verdict,
      snapshot: aiFeedback.aiSnapshot,
      correctedCategory: aiFeedback.correctedCategory,
      correctedPriority: aiFeedback.correctedPriority,
    })
    .from(aiFeedback)
    .where(inArray(aiFeedback.repositoryId, repositoryIds));
  const accuracyReviews: AccuracyReviewFact[] = accuracyRows.map((row) => ({
    target: row.target,
    verdict: row.verdict,
    promptVersion: row.snapshot.promptVersion ?? null,
    correctedCategory: row.correctedCategory,
    correctedPriority: row.correctedPriority,
  }));

  const [
    issueRows,
    suggestionRows,
    reviewRows,
    reopenRows,
    investigationRows,
    aiRows,
    reopenEventRows,
    historyRows,
  ] = await Promise.all([
    db
      .select({
        id: issues.id,
        repositoryId: issues.repositoryId,
        number: issues.number,
        title: issues.title,
        state: issues.state,
        htmlUrl: issues.htmlUrl,
        createdAt: issues.githubCreatedAt,
        closedAt: issues.closedAt,
        category: latest.category,
        components: latest.components,
        errorMessages: latest.errorMessages,
        duplicateStatus: latest.duplicateStatus,
      })
      .from(issues)
      .leftJoin(latest, eq(latest.issueId, issues.id))
      .where(inArray(issues.repositoryId, repositoryIds)),
    db
      .select({
        id: duplicateSuggestions.id,
        issueId: duplicateSuggestions.issueId,
        candidateIssueId: duplicateSuggestions.candidateIssueId,
        verdict: duplicateSuggestions.verdict,
      })
      .from(duplicateSuggestions)
      .innerJoin(latest, eq(latest.id, duplicateSuggestions.triageRunId)),
    db
      .select({
        issueId: duplicateReviews.issueId,
        candidateIssueId: duplicateReviews.candidateIssueId,
        decision: duplicateReviews.decision,
        suggestionVerdict: duplicateSuggestions.verdict,
      })
      .from(duplicateReviews)
      .leftJoin(
        duplicateSuggestions,
        eq(duplicateSuggestions.id, duplicateReviews.suggestionId),
      )
      .where(inArray(duplicateReviews.repositoryId, repositoryIds)),
    db
      .select({
        repositoryId: repositories.id,
        issueNumber: sql<
          number | null
        >`(${webhookDeliveries.payload} -> 'issue' ->> 'number')::int`,
        receivedAt: webhookDeliveries.receivedAt,
      })
      .from(webhookDeliveries)
      .innerJoin(
        repositories,
        eq(repositories.githubRepoId, webhookDeliveries.githubRepoId),
      )
      .where(
        and(
          eq(webhookDeliveries.eventName, "issues"),
          eq(webhookDeliveries.action, "reopened"),
          eq(webhookDeliveries.status, "processed"),
          inArray(repositories.id, repositoryIds),
        ),
      ),
    db
      .select({
        id: investigations.id,
        issueId: investigations.issueId,
        status: investigations.status,
        createdAt: investigations.createdAt,
        startedAt: investigations.startedAt,
        finishedAt: investigations.finishedAt,
        evidenceSufficiency: investigations.evidenceSufficiency,
        confidence: investigations.confidence,
        relevantFilePaths: sql<
          string[] | null
        >`jsonb_path_query_array(${investigations.report}, '$.relevantFiles[*].path')`,
        citationsChecked: sql<
          number | null
        >`(${investigations.validation} ->> 'checked')::int`,
        citationsRemoved: sql<
          number | null
        >`(${investigations.validation} ->> 'removed')::int`,
      })
      .from(investigations)
      .where(inArray(investigations.repositoryId, repositoryIds)),
    db
      .select({
        purpose: aiCalls.purpose,
        status: aiCalls.status,
        calls: sql<number>`count(*)::int`,
        inputTokens: sql<number>`coalesce(sum(${aiCalls.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${aiCalls.outputTokens}), 0)::bigint`,
        latencyMsSum: sql<number>`coalesce(sum(${aiCalls.latencyMs}), 0)::bigint`,
        latencyCount: sql<number>`count(${aiCalls.latencyMs})::int`,
      })
      .from(aiCalls)
      .where(inArray(aiCalls.repositoryId, repositoryIds))
      .groupBy(aiCalls.purpose, aiCalls.status),
    db
      .select({
        repositoryId: issueEvents.repositoryId,
        issueNumber: issues.number,
        occurredAt: issueEvents.occurredAt,
      })
      .from(issueEvents)
      .innerJoin(issues, eq(issues.id, issueEvents.issueId))
      .where(
        and(
          inArray(issueEvents.repositoryId, repositoryIds),
          eq(issueEvents.event, "reopened"),
        ),
      ),
    db
      .select({ historySyncedAt: repositories.historySyncedAt })
      .from(repositories)
      .where(inArray(repositories.id, repositoryIds)),
  ]);

  const issueFacts: IssueFact[] = issueRows.map((row) => ({
    id: row.id,
    repositoryId: row.repositoryId,
    number: row.number,
    title: row.title,
    state: row.state,
    htmlUrl: row.htmlUrl,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
    category: asCategory(row.category),
    components: row.components ?? [],
    errorMessages: row.errorMessages ?? [],
    duplicateStatus: row.duplicateStatus,
  }));
  const suggestions: SuggestionFact[] = suggestionRows;
  const reviews: ReviewFact[] = reviewRows;
  const reopens: ReopenFact[] = [
    ...reopenRows.map((row) => ({
      repositoryId: row.repositoryId,
      issueNumber: row.issueNumber === null ? null : toNumber(row.issueNumber),
      receivedAt: row.receivedAt,
      source: "webhook" as const,
    })),
    ...reopenEventRows.map((row) => ({
      repositoryId: row.repositoryId,
      issueNumber: row.issueNumber,
      receivedAt: row.occurredAt,
      source: "event" as const,
    })),
  ];
  const investigationFacts: InvestigationFact[] = investigationRows.map((row) => ({
    id: row.id,
    issueId: row.issueId,
    status: row.status,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    evidenceSufficiency: row.evidenceSufficiency,
    confidence: row.confidence,
    relevantFilePaths: (row.relevantFilePaths ?? []).filter(
      (path): path is string => typeof path === "string",
    ),
    citationsChecked:
      row.citationsChecked === null ? null : toNumber(row.citationsChecked),
    citationsRemoved:
      row.citationsRemoved === null ? null : toNumber(row.citationsRemoved),
  }));
  const aiGroups: AiCallGroup[] = aiRows.map((row) => ({
    purpose: row.purpose,
    status: row.status,
    calls: toNumber(row.calls),
    inputTokens: toNumber(row.inputTokens),
    outputTokens: toNumber(row.outputTokens),
    latencyMsSum: toNumber(row.latencyMsSum),
    latencyCount: toNumber(row.latencyCount),
  }));

  return {
    now,
    issues: issueFacts,
    suggestions,
    reviews,
    reopens,
    investigations: investigationFacts,
    aiCalls: aiGroups,
    accuracyReviews,
    historyReadRepositories: historyRows.filter((row) => row.historySyncedAt !== null)
      .length,
    repositoriesInScope: repositoryIds.length,
  };
}

/** Loads the stored rows for the repositories and computes every metric. */
export async function getInsights(
  db: Executor,
  repositoryIds: number[],
  now: Date = new Date(),
): Promise<InsightsSnapshot> {
  return computeInsights(await loadInsightsInput(db, repositoryIds, now));
}
