"use server";

import "server-only";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { issues } from "@/server/db/schema";
import { findRepositoryForUser } from "@/server/github-app/installations";
import { logger } from "@/server/shared/logger";
import { dispatchIssueSync, dispatchTriageRun } from "@/server/triage/dispatch";
import { reviewDuplicateSuggestion } from "@/server/triage/reviews";
import { requestTriageRun } from "@/server/triage/runs";
import { isTriageConfigured } from "@/server/triage/runtime";

/*
 * Server Actions for the issues pages. Every action re-checks that the
 * signed-in user manages the repository (findRepositoryForUser) and reports
 * its result through a fixed ?triage= code.
 */

const id = z.coerce.number().int().positive();

function issuesPath(repositoryId: number, number?: number): string {
  return number === undefined
    ? `/repos/${repositoryId}/issues`
    : `/repos/${repositoryId}/issues/${number}`;
}

/** "Sync issues": mirror the repository's issues from GitHub. */
export async function syncRepositoryIssues(formData: FormData) {
  const user = await getSignedInUser();
  const input = z.object({ repositoryId: id }).safeParse({
    repositoryId: formData.get("repositoryId"),
  });
  if (user === null || !input.success) redirect("/repos");
  const { repositoryId } = input.data;
  const db = getDb();
  const repo = await findRepositoryForUser(db, user.id, repositoryId);
  if (repo === null || repo.selectedAt === null) redirect("/repos");
  const { dispatched } = await dispatchIssueSync(db, repositoryId);
  redirect(
    `${issuesPath(repositoryId)}?triage=${dispatched ? "sync_started" : "sync_running"}`,
  );
}

/** "Triage" / "Triage again" for one issue. */
export async function triageIssue(formData: FormData) {
  const user = await getSignedInUser();
  const input = z
    .object({ repositoryId: id, number: id, force: z.enum(["true", "false"]).optional() })
    .safeParse({
      repositoryId: formData.get("repositoryId"),
      number: formData.get("number"),
      force: formData.get("force") ?? undefined,
    });
  if (user === null || !input.success) redirect("/repos");
  const { repositoryId, number } = input.data;
  const back = issuesPath(repositoryId, number);
  if (!isTriageConfigured()) redirect(`${back}?triage=not_configured`);

  const db = getDb();
  const repo = await findRepositoryForUser(db, user.id, repositoryId);
  if (repo === null || repo.selectedAt === null) redirect("/repos");
  const [issue] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.repositoryId, repositoryId), eq(issues.number, number)));
  if (!issue) redirect(`${issuesPath(repositoryId)}?triage=not_found`);

  let outcome: string;
  try {
    const result = await requestTriageRun(db, {
      issueId: issue.id,
      trigger: "manual",
      requestedByUserId: user.id,
      force: input.data.force === "true",
    });
    outcome = result.outcome === "issue_missing" ? "not_found" : result.outcome;
    if (result.outcome === "queued" || result.outcome === "already_active") {
      // Also re-dispatches an active run whose workflow has gone quiet.
      await dispatchTriageRun(db, result.run.id);
    }
  } catch (error) {
    logger.error("triage.request_failed", { userId: user.id, repositoryId, error });
    outcome = "failed";
  }
  redirect(`${back}?triage=${outcome}`);
}

/** Confirm, reject or clear a duplicate suggestion. Recorded in RepoLens only. */
export async function reviewSuggestion(formData: FormData) {
  const user = await getSignedInUser();
  const input = z
    .object({
      repositoryId: id,
      number: id,
      suggestionId: id,
      action: z.enum(["confirmed", "rejected", "cleared"]),
      note: z.string().max(500).optional(),
    })
    .safeParse({
      repositoryId: formData.get("repositoryId"),
      number: formData.get("number"),
      suggestionId: formData.get("suggestionId"),
      action: formData.get("action"),
      note: formData.get("note") ?? undefined,
    });
  if (user === null || !input.success) redirect("/repos");
  let outcome: string;
  try {
    const result = await reviewDuplicateSuggestion(getDb(), {
      userId: user.id,
      suggestionId: input.data.suggestionId,
      action: input.data.action,
      note: input.data.note ?? null,
    });
    // "unchanged" already names a triage result; reviews get their own code.
    outcome = result === "unchanged" ? "review_unchanged" : result;
  } catch (error) {
    logger.error("triage.review_failed", { userId: user.id, error });
    outcome = "failed";
  }
  redirect(`${issuesPath(input.data.repositoryId, input.data.number)}?triage=${outcome}`);
}
