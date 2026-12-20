import "server-only";

import { and, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  aiFeedback,
  auditLog,
  CLASSIFICATION_FEEDBACK_ISSUES,
  INVESTIGATION_FEEDBACK_ISSUES,
  investigations,
  ISSUE_CATEGORIES,
  ISSUE_PRIORITIES,
  issues,
  issueTriageRuns,
  type FeedbackIssue,
  type FeedbackSnapshot,
  type FeedbackTarget,
  type FeedbackVerdict,
} from "@/server/db/schema";

import { actorOf, loadIssueForUser } from "./access";

/*
 * A person's review of a classification or an investigation report: how
 * accurate it was, what was wrong, and (for classifications) what the
 * category and priority should have been. Stored with a snapshot of what
 * the AI said and the model and prompt versions, so the feedback can be
 * used to evaluate future versions. One row per person per output; changes
 * are audited.
 */

export type FeedbackInput = {
  userId: string;
  issueId: number;
  target: FeedbackTarget;
  /** Triage run ID (classification) or investigation ID. */
  targetId: number;
  verdict: FeedbackVerdict;
  issues?: readonly string[];
  correctedCategory?: string | null;
  correctedPriority?: string | null;
  note?: string | null;
};

export type FeedbackOutcome =
  "recorded" | "updated" | "unchanged" | "not_found" | "not_available";

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

export async function submitFeedback(
  db: Database,
  input: FeedbackInput,
): Promise<FeedbackOutcome> {
  const access = await loadIssueForUser(db, input.userId, input.issueId);
  if (access === null) return "not_found";
  const { issue } = access;

  let snapshot: FeedbackSnapshot;
  let allowedIssues: readonly string[];
  let aiCategory: string | null = null;
  let aiPriority: string | null = null;
  if (input.target === "classification") {
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(
        and(
          eq(issueTriageRuns.id, input.targetId),
          eq(issueTriageRuns.issueId, issue.id),
        ),
      );
    if (!run) return "not_found";
    if (run.status !== "completed") return "not_available";
    aiCategory = run.category;
    aiPriority = run.suggestedPriority;
    snapshot = {
      model: run.classificationModel,
      promptVersion: run.classificationPromptVersion,
      pipelineVersion: run.pipelineVersion,
      category: run.category,
      suggestedPriority: run.suggestedPriority,
      components: run.components,
    };
    allowedIssues = CLASSIFICATION_FEEDBACK_ISSUES;
  } else {
    const [run] = await db
      .select()
      .from(investigations)
      .where(
        and(eq(investigations.id, input.targetId), eq(investigations.issueId, issue.id)),
      );
    if (!run) return "not_found";
    if (run.status !== "completed" || run.report === null) return "not_available";
    snapshot = {
      model: run.model,
      promptVersion: run.promptVersion,
      pipelineVersion: run.pipelineVersion,
      confidence: run.confidence,
      evidenceSufficiency: run.evidenceSufficiency,
      hypotheses: run.report.hypotheses.length,
    };
    allowedIssues = INVESTIGATION_FEEDBACK_ISSUES;
  }

  const tags = [...new Set(input.issues ?? [])]
    .filter((tag) => allowedIssues.includes(tag))
    .sort() as FeedbackIssue[];
  const correctable = input.target === "classification" && input.verdict !== "accurate";
  const category =
    correctable &&
    input.correctedCategory &&
    (ISSUE_CATEGORIES as readonly string[]).includes(input.correctedCategory) &&
    input.correctedCategory !== aiCategory
      ? input.correctedCategory
      : null;
  const priority =
    correctable &&
    input.correctedPriority &&
    (ISSUE_PRIORITIES as readonly string[]).includes(input.correctedPriority) &&
    input.correctedPriority !== aiPriority
      ? input.correctedPriority
      : null;
  const note = input.note?.trim().slice(0, 1_000) || null;
  const targetColumn =
    input.target === "classification"
      ? { triageRunId: input.targetId, investigationId: null }
      : { triageRunId: null, investigationId: input.targetId };

  return db.transaction(async (tx) => {
    // Serialise reviews of one issue: a double-submitted form records once.
    await tx
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.id, issue.id))
      .for("update");
    const match = and(
      input.target === "classification"
        ? eq(aiFeedback.triageRunId, input.targetId)
        : eq(aiFeedback.investigationId, input.targetId),
      eq(aiFeedback.userId, input.userId),
    );
    const [existing] = await tx.select().from(aiFeedback).where(match);
    if (
      existing &&
      existing.verdict === input.verdict &&
      sameList(existing.issues, tags) &&
      existing.correctedCategory === category &&
      existing.correctedPriority === priority &&
      existing.note === note
    ) {
      return "unchanged" as const;
    }
    const now = new Date();
    if (existing) {
      await tx
        .update(aiFeedback)
        .set({
          verdict: input.verdict,
          issues: tags,
          correctedCategory: category,
          correctedPriority: priority,
          note,
          aiSnapshot: snapshot,
          updatedAt: now,
        })
        .where(eq(aiFeedback.id, existing.id));
    } else {
      await tx.insert(aiFeedback).values({
        repositoryId: issue.repositoryId,
        issueId: issue.id,
        targetType: input.target,
        ...targetColumn,
        userId: input.userId,
        verdict: input.verdict,
        issues: tags,
        correctedCategory: category,
        correctedPriority: priority,
        note,
        aiSnapshot: snapshot,
        createdAt: now,
        updatedAt: now,
      });
    }
    await tx.insert(auditLog).values({
      actor: actorOf(input.userId),
      action: `${input.target}.reviewed`,
      targetType: "issue",
      targetId: String(issue.id),
      metadata: {
        repositoryId: issue.repositoryId,
        issueNumber: issue.number,
        [input.target === "classification" ? "triageRunId" : "investigationId"]:
          input.targetId,
        verdict: input.verdict,
        previousVerdict: existing?.verdict ?? null,
        issues: tags,
        correctedCategory: category,
        correctedPriority: priority,
        model: snapshot.model,
        promptVersion: snapshot.promptVersion,
      },
    });
    return existing ? ("updated" as const) : ("recorded" as const);
  });
}
