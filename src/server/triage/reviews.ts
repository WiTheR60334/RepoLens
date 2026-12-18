import "server-only";

import { and, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  auditLog,
  duplicateReviews,
  duplicateSuggestions,
  issues,
  type DuplicateReviewDecision,
} from "@/server/db/schema";
import { findRepositoryForUser } from "@/server/github-app/installations";

/*
 * A person confirms or rejects a duplicate suggestion. The decision is
 * stored per pair of issues (so it survives re-triage) and written to the
 * audit log. Nothing is sent to GitHub: RepoLens never closes, labels or
 * comments on an issue because of a confirmation.
 */

export type ReviewAction = DuplicateReviewDecision | "cleared";

export type ReviewOutcome =
  "confirmed" | "rejected" | "cleared" | "unchanged" | "not_found";

export async function reviewDuplicateSuggestion(
  db: Database,
  input: {
    userId: string;
    suggestionId: number;
    action: ReviewAction;
    note?: string | null;
  },
): Promise<ReviewOutcome> {
  const [suggestion] = await db
    .select({
      id: duplicateSuggestions.id,
      issueId: duplicateSuggestions.issueId,
      candidateIssueId: duplicateSuggestions.candidateIssueId,
      triageRunId: duplicateSuggestions.triageRunId,
      verdict: duplicateSuggestions.verdict,
      repositoryId: issues.repositoryId,
      issueNumber: issues.number,
    })
    .from(duplicateSuggestions)
    .innerJoin(issues, eq(issues.id, duplicateSuggestions.issueId))
    .where(eq(duplicateSuggestions.id, input.suggestionId));
  if (!suggestion) return "not_found";
  // Only people who manage the repository may review its suggestions.
  const repo = await findRepositoryForUser(db, input.userId, suggestion.repositoryId);
  if (repo === null) return "not_found";

  const note = input.note?.trim().slice(0, 500) || null;
  const changed = await db.transaction(async (tx) => {
    // Serialise reviews of one issue, so a double-submitted form records
    // one decision and one audit entry, not two.
    await tx
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.id, suggestion.issueId))
      .for("update");
    const pair = and(
      eq(duplicateReviews.issueId, suggestion.issueId),
      eq(duplicateReviews.candidateIssueId, suggestion.candidateIssueId),
    );
    const [existing] = await tx
      .select({ decision: duplicateReviews.decision, note: duplicateReviews.note })
      .from(duplicateReviews)
      .where(pair);
    const unchanged =
      input.action === "cleared"
        ? existing === undefined
        : existing?.decision === input.action && existing.note === note;
    if (unchanged) return false;

    if (input.action === "cleared") {
      await tx.delete(duplicateReviews).where(pair);
    } else {
      await tx
        .insert(duplicateReviews)
        .values({
          repositoryId: suggestion.repositoryId,
          issueId: suggestion.issueId,
          candidateIssueId: suggestion.candidateIssueId,
          decision: input.action,
          suggestionId: suggestion.id,
          reviewedByUserId: input.userId,
          note,
        })
        .onConflictDoUpdate({
          target: [duplicateReviews.issueId, duplicateReviews.candidateIssueId],
          set: {
            decision: input.action,
            suggestionId: suggestion.id,
            reviewedByUserId: input.userId,
            note,
            updatedAt: new Date(),
          },
        });
    }
    const [candidate] = await tx
      .select({ number: issues.number })
      .from(issues)
      .where(eq(issues.id, suggestion.candidateIssueId));
    await tx.insert(auditLog).values({
      actor: `user:${input.userId}`,
      action: `duplicate.${input.action}`,
      targetType: "issue",
      targetId: String(suggestion.issueId),
      metadata: {
        issueNumber: suggestion.issueNumber,
        candidateIssueId: suggestion.candidateIssueId,
        candidateIssueNumber: candidate?.number ?? null,
        suggestionId: suggestion.id,
        triageRunId: suggestion.triageRunId,
        modelVerdict: suggestion.verdict,
        previousDecision: existing?.decision ?? null,
      },
    });
    return true;
  });
  if (!changed) return "unchanged";
  return input.action;
}
