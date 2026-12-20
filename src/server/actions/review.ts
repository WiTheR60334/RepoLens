"use server";

import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";

import { commentNoticeCode } from "@/lib/review-display";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  CLASSIFICATION_FEEDBACK_ISSUES,
  COMMENT_KINDS,
  FEEDBACK_VERDICTS,
  INVESTIGATION_FEEDBACK_ISSUES,
  ISSUE_CATEGORIES,
  ISSUE_PRIORITIES,
  REANALYSIS_REASONS,
} from "@/server/db/schema";
import { dispatchInvestigation } from "@/server/investigation/dispatch";
import { isInvestigationConfigured } from "@/server/investigation/runtime";
import {
  approveCommentProposal,
  draftCommentProposal,
  editCommentProposal,
  rejectCommentProposal,
} from "@/server/review/comments";
import { submitFeedback } from "@/server/review/feedback";
import { requestReanalysis } from "@/server/review/reanalysis";
import {
  getCommentServiceDeps,
  isCommentPublishingConfigured,
} from "@/server/review/runtime";
import { logger } from "@/server/shared/logger";
import { dispatchTriageRun } from "@/server/triage/dispatch";
import { isTriageConfigured } from "@/server/triage/runtime";

/*
 * Server Actions for human review (Stage 7). Each one re-checks the signed-in
 * user's access in the service it calls, records who did what and when, and
 * reports its result through a fixed ?review= code. Only approveComment
 * posts to GitHub, and only the exact text the person approved.
 */

const id = z.coerce.number().int().positive();
const location = z.object({ repositoryId: id, number: id, issueId: id });

function back(
  input: { repositoryId: number; number: number },
  code: string,
  anchor: string,
): never {
  redirect(
    `/repos/${input.repositoryId}/issues/${input.number}?review=${code}#${anchor}`,
  );
}

function readLocation(formData: FormData) {
  return location.safeParse({
    repositoryId: formData.get("repositoryId"),
    number: formData.get("number"),
    issueId: formData.get("issueId"),
  });
}

/** Accuracy review of a classification or an investigation report. */
export async function submitReview(formData: FormData) {
  const user = await getSignedInUser();
  const where = readLocation(formData);
  const input = z
    .object({
      target: z.enum(["classification", "investigation"]),
      targetId: id,
      verdict: z.enum(FEEDBACK_VERDICTS),
      issues: z.array(
        z.enum([...CLASSIFICATION_FEEDBACK_ISSUES, ...INVESTIGATION_FEEDBACK_ISSUES]),
      ),
      correctedCategory: z.enum(ISSUE_CATEGORIES).optional(),
      correctedPriority: z.enum(ISSUE_PRIORITIES).optional(),
      note: z.string().max(1_000).optional(),
    })
    .safeParse({
      target: formData.get("target"),
      targetId: formData.get("targetId"),
      verdict: formData.get("verdict"),
      issues: formData.getAll("issues"),
      correctedCategory: formData.get("correctedCategory") || undefined,
      correctedPriority: formData.get("correctedPriority") || undefined,
      note: formData.get("note") ?? undefined,
    });
  if (user === null || !where.success) redirect("/repos");
  const anchor =
    formData.get("target") === "investigation"
      ? "investigation-review"
      : "classification";
  if (!input.success) back(where.data, "failed", anchor);
  let code: string;
  try {
    const outcome = await submitFeedback(getDb(), {
      userId: user.id,
      issueId: where.data.issueId,
      ...input.data,
      correctedCategory: input.data.correctedCategory ?? null,
      correctedPriority: input.data.correctedPriority ?? null,
      note: input.data.note ?? null,
    });
    code = outcome === "not_found" ? "not_found" : `feedback_${outcome}`;
  } catch (error) {
    logger.error("review.feedback_failed", { userId: user.id, error });
    code = "failed";
  }
  back(where.data, code, anchor);
}

/** Triage or investigate again, with a reason. */
export async function requestReanalysisAction(formData: FormData) {
  const user = await getSignedInUser();
  const where = readLocation(formData);
  const input = z
    .object({
      target: z.enum(["triage", "investigation"]),
      reason: z.enum(REANALYSIS_REASONS),
      note: z.string().max(1_000).optional(),
    })
    .safeParse({
      target: formData.get("target"),
      reason: formData.get("reason"),
      note: formData.get("note") ?? undefined,
    });
  if (user === null || !where.success) redirect("/repos");
  if (!input.success) back(where.data, "failed", "reanalysis");
  const configured =
    input.data.target === "triage" ? isTriageConfigured() : isInvestigationConfigured();
  if (!configured) back(where.data, "reanalysis_not_configured", "reanalysis");

  const db = getDb();
  let code: string;
  try {
    const result = await requestReanalysis(db, {
      userId: user.id,
      issueId: where.data.issueId,
      ...input.data,
      note: input.data.note ?? null,
    });
    if (result.outcome === "not_found") {
      code = "not_found";
    } else {
      code = `reanalysis_${result.outcome}`;
      // After commit, as with every run: the row is the outbox.
      if (result.triageRunId !== null) await dispatchTriageRun(db, result.triageRunId);
      if (result.investigationId !== null) {
        await dispatchInvestigation(db, result.investigationId);
      }
    }
  } catch (error) {
    logger.error("review.reanalysis_failed", { userId: user.id, error });
    code = "failed";
  }
  back(where.data, code, "reanalysis");
}

/** Draft a comment from a result. Posts nothing. */
export async function draftComment(formData: FormData) {
  const user = await getSignedInUser();
  const where = readLocation(formData);
  const input = z
    .object({ kind: z.enum(COMMENT_KINDS), sourceId: id })
    .safeParse({ kind: formData.get("kind"), sourceId: formData.get("sourceId") });
  if (user === null || !where.success) redirect("/repos");
  if (!input.success) back(where.data, "failed", "comments");
  let code: string;
  try {
    const result = await draftCommentProposal(getDb(), {
      userId: user.id,
      issueId: where.data.issueId,
      ...input.data,
    });
    code = commentNoticeCode(result.outcome);
  } catch (error) {
    logger.error("review.draft_failed", { userId: user.id, error });
    code = "failed";
  }
  back(where.data, code, "comments");
}

const proposalForm = z.object({
  proposalId: id,
  intent: z.enum(["save", "approve"]),
  body: z.string().max(70_000),
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/**
 * "Save edits" or "Approve and post". Approval posts exactly the text in the
 * form, and only if the stored text has not changed since the page loaded.
 */
export async function updateComment(formData: FormData) {
  const user = await getSignedInUser();
  const where = readLocation(formData);
  const input = proposalForm.safeParse({
    proposalId: formData.get("proposalId"),
    intent: formData.get("intent"),
    body: formData.get("body"),
    expectedSha256: formData.get("expectedSha256"),
  });
  if (user === null || !where.success) redirect("/repos");
  if (!input.success) back(where.data, "failed", "comments");
  const { proposalId, intent, body, expectedSha256 } = input.data;

  let code: string;
  try {
    if (intent === "save") {
      const outcome = await editCommentProposal(getDb(), {
        userId: user.id,
        proposalId,
        body,
        expectedSha256,
      });
      code = commentNoticeCode(outcome);
    } else if (!isCommentPublishingConfigured()) {
      code = "comment_not_configured";
    } else {
      const result = await approveCommentProposal(getCommentServiceDeps(), {
        userId: user.id,
        proposalId,
        body,
        expectedSha256,
      });
      code = commentNoticeCode(result.outcome);
    }
  } catch (error) {
    logger.error("review.comment_action_failed", { userId: user.id, intent, error });
    code = "failed";
  }
  back(where.data, code, `comment-${proposalId}`);
}

export async function rejectComment(formData: FormData) {
  const user = await getSignedInUser();
  const where = readLocation(formData);
  const input = z
    .object({ proposalId: id, reason: z.string().max(500).optional() })
    .safeParse({
      proposalId: formData.get("proposalId"),
      reason: formData.get("reason") ?? undefined,
    });
  if (user === null || !where.success) redirect("/repos");
  if (!input.success) back(where.data, "failed", "comments");
  let code: string;
  try {
    const outcome = await rejectCommentProposal(getDb(), {
      userId: user.id,
      proposalId: input.data.proposalId,
      reason: input.data.reason ?? null,
    });
    code = commentNoticeCode(outcome);
  } catch (error) {
    logger.error("review.reject_failed", { userId: user.id, error });
    code = "failed";
  }
  back(where.data, code, `comment-${input.data.proposalId}`);
}
