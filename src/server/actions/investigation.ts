"use server";

import "server-only";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { auditLog, issues } from "@/server/db/schema";
import { findRepositoryForUser } from "@/server/github-app/installations";
import { dispatchInvestigation } from "@/server/investigation/dispatch";
import { requestInvestigation } from "@/server/investigation/runs";
import { isInvestigationConfigured } from "@/server/investigation/runtime";
import { logger } from "@/server/shared/logger";

/*
 * "Investigate" on the issue page. Re-checks that the signed-in user manages
 * the repository, queues an investigation (or finds the active one) and
 * reports through a fixed ?investigation= code. Investigations only read;
 * nothing is changed on GitHub and no code is modified.
 */

const id = z.coerce.number().int().positive();

export async function investigateIssue(formData: FormData) {
  const user = await getSignedInUser();
  const input = z.object({ repositoryId: id, number: id }).safeParse({
    repositoryId: formData.get("repositoryId"),
    number: formData.get("number"),
  });
  if (user === null || !input.success) redirect("/repos");
  const { repositoryId, number } = input.data;
  const back = `/repos/${repositoryId}/issues/${number}`;
  if (!isInvestigationConfigured()) redirect(`${back}?investigation=not_configured`);

  const db = getDb();
  const repo = await findRepositoryForUser(db, user.id, repositoryId);
  if (repo === null || repo.selectedAt === null) redirect("/repos");
  const [issue] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.repositoryId, repositoryId), eq(issues.number, number)));
  if (!issue) redirect(`/repos/${repositoryId}/issues?triage=not_found`);

  let outcome: string;
  try {
    const result = await requestInvestigation(db, {
      issueId: issue.id,
      requestedByUserId: user.id,
    });
    outcome = result.outcome === "issue_missing" ? "not_found" : result.outcome;
    if (result.outcome === "queued") {
      await db.insert(auditLog).values({
        actor: `user:${user.id}`,
        action: "investigation.requested",
        targetType: "issue",
        targetId: String(issue.id),
        metadata: { investigationId: result.run.id, repositoryId, number },
      });
    }
    if (result.outcome === "queued" || result.outcome === "already_active") {
      // Also re-dispatches an active investigation whose workflow went quiet.
      await dispatchInvestigation(db, result.run.id);
    }
  } catch (error) {
    logger.error("investigation.request_failed", {
      userId: user.id,
      repositoryId,
      error,
    });
    outcome = "failed";
  }
  redirect(`${back}?investigation=${outcome}`);
}
