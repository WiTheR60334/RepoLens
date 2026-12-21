import "server-only";

import { and, asc, eq, inArray, ne } from "drizzle-orm";

import type { Database, Executor } from "@/server/db/client";
import {
  auditLog,
  commentProposals,
  duplicateReviews,
  duplicateSuggestions,
  githubInstallations,
  investigationEvidence,
  investigations,
  issues,
  issueTriageRuns,
  repositories,
  type CommentErrorCode,
  type CommentKind,
  type CommentProposalRow,
} from "@/server/db/schema";
import { isVisibilityAllowed } from "@/server/github-app/repository-policy";
import type { Logger } from "@/server/shared/logger";

import { actorOf, loadIssueForUser } from "./access";
import {
  composeDuplicateComment,
  composeInvestigationComment,
  composeMissingInformationComment,
  markerLine,
  MAX_COMMENT_LENGTH,
  newMarker,
  normalizeBody,
  sha256,
  withMarker,
} from "./compose";
import {
  classifyPublishError,
  type CommentPublisher,
  type PublishFailure,
} from "./github-comments";

/*
 * Proposed GitHub comments and their review: draft, edit, reject, approve.
 *
 * Nothing is posted unless a person approves the exact text: the approve
 * form carries the SHA-256 of the text the person saw, and the approval is
 * refused if the stored text changed since. Duplicate posts are prevented
 * at every layer:
 *  - one open proposal per source (partial unique index on source_key);
 *  - the move to "publishing" is a guarded update under a row lock, so two
 *    clicks or two tabs start one attempt;
 *  - the same text is not posted twice on one issue;
 *  - the POST is never retried automatically, and an attempt whose outcome
 *    is unknown (timeout, 5xx, crash) is resolved by finding the hidden
 *    marker in the issue's comments before anything is sent again;
 *  - github_comment_id is unique.
 * Every step is written to audit_log with the person and the time.
 */

/** A "publishing" attempt older than this is treated as crashed and checked. */
export const PUBLISH_STALE_AFTER_MS = 2 * 60 * 1000;

export type CommentServiceDeps = {
  db: Database;
  /** Opens a publisher for one repository. Posts nothing by itself. */
  openPublisher: (repository: {
    githubRepoId: number;
    githubInstallationId: number;
  }) => Promise<CommentPublisher>;
  logger: Logger;
  now?: () => Date;
};

const audit = (
  db: Executor,
  userId: string,
  action: string,
  proposal: Pick<CommentProposalRow, "id" | "issueId" | "repositoryId" | "kind">,
  metadata: Record<string, unknown> = {},
) =>
  db.insert(auditLog).values({
    actor: actorOf(userId),
    action,
    targetType: "issue",
    targetId: String(proposal.issueId),
    metadata: {
      repositoryId: proposal.repositoryId,
      proposalId: proposal.id,
      kind: proposal.kind,
      ...metadata,
    },
  });

// ---------------------------------------------------------------- drafting

export type DraftInput = {
  userId: string;
  issueId: number;
  kind: CommentKind;
  /** Investigation ID, triage run ID, or duplicate suggestion ID, by kind. */
  sourceId: number;
};

export type DraftResult =
  | { outcome: "drafted" | "exists"; proposal: CommentProposalRow }
  | { outcome: "not_found" | "not_available" };

type Draft = {
  sourceKey: string;
  body: string;
  investigationId?: number;
  triageRunId?: number;
  duplicateReviewId?: number;
};

async function buildDraft(
  db: Database,
  issueId: number,
  kind: CommentKind,
  sourceId: number,
): Promise<Draft | "not_found" | "not_available"> {
  if (kind === "investigation_summary") {
    const [run] = await db
      .select()
      .from(investigations)
      .where(and(eq(investigations.id, sourceId), eq(investigations.issueId, issueId)));
    if (!run) return "not_found";
    if (run.status !== "completed" || run.report === null) return "not_available";
    const evidence = await db
      .select({
        evidenceKey: investigationEvidence.evidenceKey,
        kind: investigationEvidence.kind,
        url: investigationEvidence.url,
        path: investigationEvidence.path,
        startLine: investigationEvidence.startLine,
        endLine: investigationEvidence.endLine,
        commitSha: investigationEvidence.commitSha,
        number: investigationEvidence.number,
      })
      .from(investigationEvidence)
      .where(eq(investigationEvidence.investigationId, run.id))
      .orderBy(asc(investigationEvidence.rank));
    return {
      sourceKey: `investigation:${run.id}`,
      body: composeInvestigationComment(run.report, evidence),
      investigationId: run.id,
    };
  }
  if (kind === "missing_information") {
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(and(eq(issueTriageRuns.id, sourceId), eq(issueTriageRuns.issueId, issueId)));
    if (!run) return "not_found";
    if (run.status !== "completed" || !run.missingInformation?.length) {
      return "not_available";
    }
    return {
      sourceKey: `triage:${run.id}:missing_information`,
      body: composeMissingInformationComment(run.missingInformation),
      triageRunId: run.id,
    };
  }
  // duplicate_notice: only after a person confirmed the duplicate.
  const [suggestion] = await db
    .select()
    .from(duplicateSuggestions)
    .where(
      and(
        eq(duplicateSuggestions.id, sourceId),
        eq(duplicateSuggestions.issueId, issueId),
      ),
    );
  if (!suggestion) return "not_found";
  const [review] = await db
    .select()
    .from(duplicateReviews)
    .where(
      and(
        eq(duplicateReviews.issueId, issueId),
        eq(duplicateReviews.candidateIssueId, suggestion.candidateIssueId),
      ),
    );
  if (!review || review.decision !== "confirmed") return "not_available";
  const [candidate] = await db
    .select()
    .from(issues)
    .where(eq(issues.id, suggestion.candidateIssueId));
  if (!candidate) return "not_found";
  return {
    sourceKey: `duplicate:${issueId}:${candidate.id}`,
    body: composeDuplicateComment({
      number: candidate.number,
      title: candidate.title,
      state: candidate.state,
      explanation: suggestion.explanation,
    }),
    triageRunId: suggestion.triageRunId,
    duplicateReviewId: review.id,
  };
}

/**
 * Drafts a proposal, or returns the open one from the same source. Drafting
 * never contacts GitHub.
 */
export async function draftCommentProposal(
  db: Database,
  input: DraftInput,
): Promise<DraftResult> {
  const access = await loadIssueForUser(db, input.userId, input.issueId);
  if (access === null) return { outcome: "not_found" };
  const { issue } = access;
  const draft = await buildDraft(db, issue.id, input.kind, input.sourceId);
  if (typeof draft === "string") return { outcome: draft };

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(commentProposals)
      .values({
        repositoryId: issue.repositoryId,
        issueId: issue.id,
        kind: input.kind,
        sourceKey: draft.sourceKey,
        investigationId: draft.investigationId ?? null,
        triageRunId: draft.triageRunId ?? null,
        duplicateReviewId: draft.duplicateReviewId ?? null,
        generatedBody: draft.body,
        body: draft.body,
        bodySha256: sha256(draft.body),
        marker: newMarker(),
        createdByUserId: input.userId,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const [existing] = await tx
        .select()
        .from(commentProposals)
        .where(
          and(
            eq(commentProposals.sourceKey, draft.sourceKey),
            ne(commentProposals.status, "rejected"),
          ),
        );
      if (!existing) throw new Error("Comment proposal vanished after conflict");
      return { outcome: "exists" as const, proposal: existing };
    }
    await audit(tx, input.userId, "comment.drafted", created, {
      issueNumber: issue.number,
      sourceKey: draft.sourceKey,
      bodySha256: created.bodySha256,
    });
    return { outcome: "drafted" as const, proposal: created };
  });
}

// ----------------------------------------------------------------- editing

/** Edits are allowed until approval, and after a failure GitHub certainly refused. */
function editable(proposal: CommentProposalRow): boolean {
  return (
    proposal.status === "pending" ||
    (proposal.status === "failed" && proposal.errorCode !== "outcome_unknown")
  );
}

export type EditOutcome =
  | "edited"
  | "unchanged"
  | "comment_changed"
  | "invalid_body"
  | "not_editable"
  | "not_found";

async function lockProposalForUser(
  tx: Executor,
  userId: string,
  proposalId: number,
): Promise<CommentProposalRow | null> {
  const [proposal] = await tx
    .select()
    .from(commentProposals)
    .where(eq(commentProposals.id, proposalId))
    .for("update");
  if (!proposal) return null;
  const access = await loadIssueForUser(tx, userId, proposal.issueId);
  return access === null ? null : proposal;
}

async function applyEdit(
  tx: Executor,
  userId: string,
  proposal: CommentProposalRow,
  body: string,
  now: Date,
): Promise<CommentProposalRow> {
  const bodySha256 = sha256(body);
  const [updated] = await tx
    .update(commentProposals)
    .set({ body, bodySha256, editedByUserId: userId, editedAt: now, updatedAt: now })
    .where(eq(commentProposals.id, proposal.id))
    .returning();
  await audit(tx, userId, "comment.edited", proposal, {
    previousSha256: proposal.bodySha256,
    bodySha256,
  });
  return updated!;
}

function validBody(raw: string): string | null {
  const body = normalizeBody(raw);
  return body.length >= 1 && body.length <= MAX_COMMENT_LENGTH ? body : null;
}

export async function editCommentProposal(
  db: Database,
  input: { userId: string; proposalId: number; body: string; expectedSha256: string },
): Promise<EditOutcome> {
  const body = validBody(input.body);
  if (body === null) return "invalid_body";
  return db.transaction(async (tx) => {
    const proposal = await lockProposalForUser(tx, input.userId, input.proposalId);
    if (!proposal) return "not_found";
    if (!editable(proposal)) return "not_editable";
    if (proposal.bodySha256 !== input.expectedSha256) return "comment_changed";
    if (proposal.body === body) return "unchanged";
    await applyEdit(tx, input.userId, proposal, body, new Date());
    return "edited";
  });
}

// --------------------------------------------------------------- rejecting

export type RejectOutcome =
  "rejected" | "already_rejected" | "already_published" | "publishing" | "not_found";

export async function rejectCommentProposal(
  db: Database,
  input: { userId: string; proposalId: number; reason?: string | null },
): Promise<RejectOutcome> {
  const reason = input.reason?.trim().slice(0, 500) || null;
  return db.transaction(async (tx) => {
    const proposal = await lockProposalForUser(tx, input.userId, input.proposalId);
    if (!proposal) return "not_found";
    if (proposal.status === "rejected") return "already_rejected";
    if (proposal.status === "published") return "already_published";
    if (proposal.status === "publishing") return "publishing";
    const now = new Date();
    await tx
      .update(commentProposals)
      .set({
        status: "rejected",
        rejectedByUserId: input.userId,
        rejectedAt: now,
        rejectionReason: reason,
        updatedAt: now,
      })
      .where(eq(commentProposals.id, proposal.id));
    await audit(tx, input.userId, "comment.rejected", proposal, {
      previousStatus: proposal.status,
      reason,
      // After an unknown outcome the comment may exist on GitHub anyway.
      mayHaveBeenPosted: proposal.errorCode === "outcome_unknown",
    });
    return "rejected";
  });
}

// --------------------------------------------------------------- approving

export type ApproveOutcome =
  | "published"
  | "failed"
  | "already_published"
  | "already_rejected"
  | "already_publishing"
  | "comment_changed"
  | "invalid_body"
  | "duplicate_comment"
  | "retry_later"
  | "repository_unavailable"
  | "not_found";

export type ApproveResult = {
  outcome: ApproveOutcome;
  proposal?: CommentProposalRow;
  failure?: Pick<PublishFailure, "code" | "message" | "retryAfter">;
};

export type ApproveInput = {
  userId: string;
  proposalId: number;
  /** SHA-256 of the text the person was shown. */
  expectedSha256: string;
  /** The text in the form; when it differs, it is saved first (and audited). */
  body?: string;
};

type Claim =
  | { kind: "refused"; outcome: ApproveOutcome; proposal?: CommentProposalRow }
  | {
      kind: "claimed";
      proposal: CommentProposalRow;
      attempt: number;
      /** A previous attempt may have posted: look for the marker first. */
      check: boolean;
      issueNumber: number;
      githubRepoId: number;
      githubInstallationId: number;
    };

async function claim(db: Database, input: ApproveInput, now: Date): Promise<Claim> {
  const submitted = input.body === undefined ? null : validBody(input.body);
  if (input.body !== undefined && submitted === null) {
    return { kind: "refused", outcome: "invalid_body" };
  }
  return db.transaction(async (tx): Promise<Claim> => {
    let proposal = await lockProposalForUser(tx, input.userId, input.proposalId);
    if (!proposal) return { kind: "refused", outcome: "not_found" };
    const stale =
      proposal.status === "publishing" &&
      (proposal.publishStartedAt === null ||
        now.getTime() - proposal.publishStartedAt.getTime() > PUBLISH_STALE_AFTER_MS);
    if (proposal.status === "published") {
      return { kind: "refused", outcome: "already_published", proposal };
    }
    if (proposal.status === "rejected") {
      return { kind: "refused", outcome: "already_rejected", proposal };
    }
    if (proposal.status === "publishing" && !stale) {
      return { kind: "refused", outcome: "already_publishing", proposal };
    }
    if (proposal.bodySha256 !== input.expectedSha256) {
      return { kind: "refused", outcome: "comment_changed", proposal };
    }
    if (
      proposal.status === "failed" &&
      proposal.errorCode === "rate_limited" &&
      proposal.retryAfter !== null &&
      proposal.retryAfter > now
    ) {
      return { kind: "refused", outcome: "retry_later", proposal };
    }
    if (submitted !== null && submitted !== proposal.body) {
      if (!editable(proposal))
        return { kind: "refused", outcome: "comment_changed", proposal };
      proposal = await applyEdit(tx, input.userId, proposal, submitted, now);
    }

    const [target] = await tx
      .select({
        issueNumber: issues.number,
        githubRepoId: repositories.githubRepoId,
        selectedAt: repositories.selectedAt,
        removedAt: repositories.removedAt,
        visibility: repositories.visibility,
        archived: repositories.archived,
        githubInstallationId: githubInstallations.githubInstallationId,
        suspendedAt: githubInstallations.suspendedAt,
        deletedAt: githubInstallations.deletedAt,
      })
      .from(issues)
      .innerJoin(repositories, eq(repositories.id, issues.repositoryId))
      .innerJoin(
        githubInstallations,
        eq(githubInstallations.id, repositories.installationId),
      )
      .where(eq(issues.id, proposal.issueId));
    if (
      !target ||
      target.selectedAt === null ||
      target.removedAt !== null ||
      !isVisibilityAllowed(target.visibility) ||
      target.archived ||
      target.suspendedAt !== null ||
      target.deletedAt !== null
    ) {
      return { kind: "refused", outcome: "repository_unavailable", proposal };
    }

    // The same text is never posted twice on one issue.
    const [twin] = await tx
      .select({ id: commentProposals.id })
      .from(commentProposals)
      .where(
        and(
          eq(commentProposals.issueId, proposal.issueId),
          eq(commentProposals.bodySha256, proposal.bodySha256),
          ne(commentProposals.id, proposal.id),
          inArray(commentProposals.status, ["published", "publishing"]),
        ),
      )
      .limit(1);
    if (twin) return { kind: "refused", outcome: "duplicate_comment", proposal };

    const check = stale || proposal.errorCode === "outcome_unknown";
    const attempt = proposal.attempts + 1;
    const [claimed] = await tx
      .update(commentProposals)
      .set({
        status: "publishing",
        publishStartedAt: now,
        attempts: attempt,
        approvedByUserId: input.userId,
        approvedAt: now,
        errorCode: null,
        errorMessage: null,
        retryAfter: null,
        updatedAt: now,
      })
      .where(eq(commentProposals.id, proposal.id))
      .returning();
    await audit(tx, input.userId, "comment.approved", proposal, {
      issueNumber: target.issueNumber,
      attempt,
      bodySha256: proposal.bodySha256,
      previousStatus: proposal.status,
      previousError: proposal.errorCode,
      checkFirst: check,
    });
    return {
      kind: "claimed",
      proposal: claimed!,
      attempt,
      check,
      issueNumber: target.issueNumber,
      githubRepoId: target.githubRepoId,
      githubInstallationId: target.githubInstallationId,
    };
  });
}

/** Records the result of an attempt, unless a newer attempt took over. */
async function finish(
  deps: CommentServiceDeps,
  userId: string,
  claimed: Extract<Claim, { kind: "claimed" }>,
  result:
    | { ok: true; commentId: number; url: string; reconciled: boolean }
    | { ok: false; failure: PublishFailure },
): Promise<CommentProposalRow | null> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.transaction(async (tx) => {
    const guard = and(
      eq(commentProposals.id, claimed.proposal.id),
      eq(commentProposals.status, "publishing"),
      eq(commentProposals.attempts, claimed.attempt),
    );
    const [updated] = await tx
      .update(commentProposals)
      .set(
        result.ok
          ? {
              status: "published",
              githubCommentId: result.commentId,
              githubCommentUrl: result.url,
              publishedAt: now,
              publishStartedAt: null,
              updatedAt: now,
            }
          : {
              status: "failed",
              errorCode: result.failure.code,
              errorMessage: result.failure.message,
              retryAfter: result.failure.retryAfter,
              publishStartedAt: null,
              updatedAt: now,
            },
      )
      .where(guard)
      .returning();
    if (!updated) {
      deps.logger.warn("review.comment_attempt_superseded", {
        proposalId: claimed.proposal.id,
        attempt: claimed.attempt,
      });
      return null;
    }
    await audit(
      tx,
      userId,
      result.ok ? "comment.published" : "comment.publish_failed",
      claimed.proposal,
      result.ok
        ? {
            attempt: claimed.attempt,
            githubCommentId: result.commentId,
            githubCommentUrl: result.url,
            foundExisting: result.reconciled,
          }
        : {
            attempt: claimed.attempt,
            errorCode: result.failure.code,
            status: result.failure.status,
            requestId: result.failure.requestId,
            mayHavePosted: result.failure.mayHavePosted,
          },
    );
    return updated;
  });
}

function unknownFailure(code: CommentErrorCode, message: string): PublishFailure {
  return {
    code,
    message,
    mayHavePosted: code === "outcome_unknown",
    retryAfter: null,
    status: null,
    requestId: null,
  };
}

/**
 * A person approves a proposal: the text is posted on the issue with the
 * GitHub App's installation token. The only path that writes to GitHub.
 */
export async function approveCommentProposal(
  deps: CommentServiceDeps,
  input: ApproveInput,
): Promise<ApproveResult> {
  const now = (deps.now ?? (() => new Date()))();
  const claimed = await claim(deps.db, input, now);
  if (claimed.kind === "refused") {
    return {
      outcome: claimed.outcome,
      ...(claimed.proposal ? { proposal: claimed.proposal } : {}),
    };
  }
  const { proposal } = claimed;
  const done = async (result: Parameters<typeof finish>[3]): Promise<ApproveResult> => {
    const updated = await finish(deps, input.userId, claimed, result);
    if (result.ok)
      return { outcome: "published", ...(updated ? { proposal: updated } : {}) };
    const { code, message, retryAfter } = result.failure;
    return {
      outcome: "failed",
      ...(updated ? { proposal: updated } : {}),
      failure: { code, message, retryAfter },
    };
  };

  let publisher: CommentPublisher;
  try {
    publisher = await deps.openPublisher({
      githubRepoId: claimed.githubRepoId,
      githubInstallationId: claimed.githubInstallationId,
    });
  } catch (error) {
    deps.logger.error("review.comment_token_failed", { proposalId: proposal.id, error });
    // No request reached the issue. A previous unknown outcome stays unknown.
    return done({
      ok: false,
      failure: claimed.check
        ? unknownFailure(
            "outcome_unknown",
            "RepoLens could not get a GitHub token to check whether an earlier attempt posted this comment. Nothing new was posted.",
          )
        : unknownFailure(
            "app_unavailable",
            "RepoLens could not get a GitHub token that can comment on this repository. Check that the GitHub App is installed with the Issues (write) permission. Nothing was posted.",
          ),
    });
  }

  if (claimed.check) {
    try {
      const since = new Date(proposal.createdAt.getTime() - 5 * 60 * 1000);
      const existing = await publisher.findComment(
        claimed.issueNumber,
        markerLine(proposal.marker),
        since,
      );
      if (existing) {
        deps.logger.info("review.comment_found_existing", { proposalId: proposal.id });
        return done({
          ok: true,
          commentId: existing.id,
          url: existing.htmlUrl,
          reconciled: true,
        });
      }
    } catch (error) {
      deps.logger.warn("review.comment_check_failed", { proposalId: proposal.id, error });
      const failure = classifyPublishError(error, now);
      return done({
        ok: false,
        failure: {
          ...failure,
          code: "outcome_unknown",
          mayHavePosted: true,
          message: `RepoLens could not check whether an earlier attempt posted this comment (${failure.message}) Nothing new was posted.`,
        },
      });
    }
  }

  try {
    const posted = await publisher.createComment(
      claimed.issueNumber,
      withMarker(proposal.body, proposal.marker),
    );
    deps.logger.info("review.comment_published", {
      proposalId: proposal.id,
      githubCommentId: posted.id,
    });
    return done({
      ok: true,
      commentId: posted.id,
      url: posted.htmlUrl,
      reconciled: false,
    });
  } catch (error) {
    const failure = classifyPublishError(error, now);
    deps.logger.warn("review.comment_publish_failed", {
      proposalId: proposal.id,
      code: failure.code,
      status: failure.status,
      requestId: failure.requestId,
    });
    return done({ ok: false, failure });
  }
}
