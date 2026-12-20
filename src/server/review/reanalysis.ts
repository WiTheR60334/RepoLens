import "server-only";

import { and, desc, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  auditLog,
  investigations,
  issueTriageRuns,
  REANALYSIS_REASONS,
  reanalysisRequests,
  type ReanalysisReason,
  type ReanalysisTarget,
} from "@/server/db/schema";
import { requestInvestigation } from "@/server/investigation/runs";
import { requestTriageRun } from "@/server/triage/runs";

import { actorOf, loadIssueForUser } from "./access";

/*
 * "Request reanalysis": a person asks RepoLens to triage or investigate an
 * issue again, with a reason. A triage rerun asks the model again instead of
 * reusing cached answers. The request row, the queued run and the audit
 * entry are written in one transaction (the run row is the outbox); the
 * caller dispatches the workflow after commit.
 */

export type ReanalysisInput = {
  userId: string;
  issueId: number;
  target: ReanalysisTarget;
  reason: ReanalysisReason;
  note?: string | null;
};

export type ReanalysisResult =
  | {
      outcome: "queued" | "already_active";
      requestId: number;
      triageRunId: number | null;
      investigationId: number | null;
    }
  | { outcome: "not_found" };

export async function requestReanalysis(
  db: Database,
  input: ReanalysisInput,
): Promise<ReanalysisResult> {
  const access = await loadIssueForUser(db, input.userId, input.issueId);
  if (access === null || !REANALYSIS_REASONS.includes(input.reason)) {
    return { outcome: "not_found" };
  }
  const { issue } = access;
  const note = input.note?.trim().slice(0, 1_000) || null;

  return db.transaction(async (tx) => {
    let outcome: "queued" | "already_active";
    let triageRunId: number | null = null;
    let investigationId: number | null = null;
    let previousTriageRunId: number | null = null;
    let previousInvestigationId: number | null = null;

    if (input.target === "triage") {
      const [previous] = await tx
        .select({ id: issueTriageRuns.id })
        .from(issueTriageRuns)
        .where(
          and(
            eq(issueTriageRuns.issueId, issue.id),
            eq(issueTriageRuns.status, "completed"),
          ),
        )
        .orderBy(desc(issueTriageRuns.id))
        .limit(1);
      previousTriageRunId = previous?.id ?? null;
      const result = await requestTriageRun(tx, {
        issueId: issue.id,
        trigger: "manual",
        requestedByUserId: input.userId,
        force: true,
        bypassAiCache: true,
      });
      if (result.outcome === "issue_missing") return { outcome: "not_found" as const };
      // force: true never answers "unchanged".
      outcome = result.outcome === "queued" ? "queued" : "already_active";
      triageRunId = result.run.id;
    } else {
      const [previous] = await tx
        .select({ id: investigations.id })
        .from(investigations)
        .where(
          and(
            eq(investigations.issueId, issue.id),
            eq(investigations.status, "completed"),
          ),
        )
        .orderBy(desc(investigations.id))
        .limit(1);
      previousInvestigationId = previous?.id ?? null;
      const result = await requestInvestigation(tx, {
        issueId: issue.id,
        requestedByUserId: input.userId,
      });
      if (result.outcome === "issue_missing") return { outcome: "not_found" as const };
      outcome = result.outcome;
      investigationId = result.run.id;
    }

    const [request] = await tx
      .insert(reanalysisRequests)
      .values({
        repositoryId: issue.repositoryId,
        issueId: issue.id,
        target: input.target,
        reason: input.reason,
        note,
        requestedByUserId: input.userId,
        previousTriageRunId,
        previousInvestigationId,
        triageRunId,
        investigationId,
        outcome,
      })
      .returning({ id: reanalysisRequests.id });
    await tx.insert(auditLog).values({
      actor: actorOf(input.userId),
      action: "reanalysis.requested",
      targetType: "issue",
      targetId: String(issue.id),
      metadata: {
        repositoryId: issue.repositoryId,
        issueNumber: issue.number,
        requestId: request!.id,
        target: input.target,
        reason: input.reason,
        outcome,
        triageRunId,
        investigationId,
        previousTriageRunId,
        previousInvestigationId,
      },
    });
    return { outcome, requestId: request!.id, triageRunId, investigationId };
  });
}
