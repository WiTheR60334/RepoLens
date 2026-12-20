import type { Notice } from "@/lib/github-notices";
import type { Tone } from "@/lib/triage-display";

/**
 * Plain-language labels for the review and feedback screens (Stage 7).
 * Client-safe: plain values in, strings out. Only known codes are shown;
 * anything else in the query string is ignored.
 */

export const FEEDBACK_VERDICT_LABELS: Record<string, string> = {
  accurate: "Accurate",
  partially_accurate: "Partly accurate",
  inaccurate: "Inaccurate",
};

export const FEEDBACK_VERDICT_TONES: Record<string, Tone> = {
  accurate: "positive",
  partially_accurate: "neutral",
  inaccurate: "warning",
};

export const CLASSIFICATION_ISSUE_LABELS: Record<string, string> = {
  wrong_category: "Wrong category",
  wrong_priority: "Wrong priority",
  wrong_components: "Wrong components",
  wrong_summary: "Summary misses the point",
  missed_information: "Missing-information list is wrong",
};

export const INVESTIGATION_ISSUE_LABELS: Record<string, string> = {
  wrong_root_cause: "Likely cause is wrong",
  missed_root_cause: "Missed the real cause",
  irrelevant_code: "Irrelevant code or files",
  bad_citation: "A citation does not say what is claimed",
  unsupported_claim: "Claim without support",
  unhelpful_next_steps: "Next steps not useful",
};

export const REANALYSIS_REASON_LABELS: Record<string, string> = {
  incorrect_result: "The result is wrong",
  incomplete_result: "The result is incomplete",
  new_information: "There is new information",
  other: "Other",
};

export const COMMENT_KIND_LABELS: Record<string, string> = {
  investigation_summary: "Investigation summary",
  missing_information: "Ask for missing information",
  duplicate_notice: "Duplicate notice",
};

export const COMMENT_STATUS_DISPLAY: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Awaiting approval", tone: "neutral" },
  rejected: { label: "Rejected", tone: "neutral" },
  publishing: { label: "Posting…", tone: "progress" },
  published: { label: "Posted on GitHub", tone: "positive" },
  failed: { label: "Not posted", tone: "negative" },
};

/** Status of a proposal for display; a stuck "publishing" says so. */
export function describeCommentStatus(
  proposal: { status: string; errorCode: string | null; publishStartedAt: Date | null },
  now: Date,
  staleAfterMs: number,
): { label: string; tone: Tone } {
  if (
    proposal.status === "publishing" &&
    proposal.publishStartedAt !== null &&
    now.getTime() - proposal.publishStartedAt.getTime() > staleAfterMs
  ) {
    return { label: "Outcome unknown: approve again to check", tone: "warning" };
  }
  if (proposal.status === "failed" && proposal.errorCode === "outcome_unknown") {
    return { label: "Outcome unknown", tone: "warning" };
  }
  return (
    COMMENT_STATUS_DISPLAY[proposal.status] ?? { label: proposal.status, tone: "neutral" }
  );
}

export const RUN_STATUS_LABELS: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const ACTION_LABELS: Record<string, string> = {
  "classification.reviewed": "reviewed the classification",
  "investigation.reviewed": "reviewed the investigation",
  "duplicate.confirmed": "confirmed a duplicate",
  "duplicate.rejected": "rejected a duplicate suggestion",
  "duplicate.cleared": "undid a duplicate decision",
  "reanalysis.requested": "requested a reanalysis",
  "investigation.requested": "started an investigation",
  "comment.drafted": "drafted a GitHub comment",
  "comment.edited": "edited a proposed comment",
  "comment.rejected": "rejected a proposed comment",
  "comment.approved": "approved a comment for posting",
  "comment.published": "posted a comment on GitHub",
  "comment.publish_failed": "tried to post a comment; GitHub did not accept it",
};

const str = (value: unknown) => (typeof value === "string" ? value : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);

/** One line of review activity, e.g. "confirmed a duplicate (#12)". */
export function describeActivity(item: {
  action: string;
  metadata: Record<string, unknown>;
}): string {
  const base = ACTION_LABELS[item.action] ?? item.action;
  const m = item.metadata;
  const details: string[] = [];
  const verdict = str(m.verdict);
  if (verdict) details.push(FEEDBACK_VERDICT_LABELS[verdict] ?? verdict);
  const candidate = num(m.candidateIssueNumber);
  if (candidate !== null) details.push(`#${candidate}`);
  const kind = str(m.kind);
  if (kind) details.push(COMMENT_KIND_LABELS[kind] ?? kind);
  const target = str(m.target);
  if (item.action === "reanalysis.requested" && target) {
    details.push(target === "triage" ? "triage" : "investigation");
    const reason = str(m.reason);
    if (reason) details.push(REANALYSIS_REASON_LABELS[reason] ?? reason);
  }
  if (item.action === "comment.publish_failed") {
    const code = str(m.errorCode);
    if (code) details.push(COMMENT_ERROR_LABELS[code] ?? code);
  }
  if (item.action === "comment.published" && m.foundExisting === true) {
    details.push("found the earlier attempt on GitHub");
  }
  return details.length > 0 ? `${base} (${details.join(", ")})` : base;
}

export const COMMENT_ERROR_LABELS: Record<string, string> = {
  app_unavailable: "GitHub App token unavailable",
  permission_denied: "permission denied",
  not_found: "issue not found",
  rejected_by_github: "rejected by GitHub",
  rate_limited: "rate limited",
  outcome_unknown: "outcome unknown",
  repository_unavailable: "repository unavailable",
};

export function formatTimestamp(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const NOTICES: Record<string, Notice> = {
  feedback_recorded: { tone: "positive", message: "Your review was saved." },
  feedback_updated: { tone: "positive", message: "Your review was updated." },
  feedback_unchanged: { tone: "neutral", message: "Your review was already saved." },
  feedback_not_available: {
    tone: "negative",
    message: "Only a completed result can be reviewed.",
  },
  reanalysis_queued: {
    tone: "positive",
    message: "Reanalysis started. The new result appears here when it is ready.",
  },
  reanalysis_already_active: {
    tone: "neutral",
    message: "An analysis is already running; your request was recorded and joined it.",
  },
  reanalysis_not_configured: {
    tone: "negative",
    message: "Reanalysis needs GEMINI_API_KEY on this deployment.",
  },
  comment_drafted: {
    tone: "positive",
    message:
      "Comment drafted. Read it, edit it if needed, then approve or reject it. Nothing is posted until you approve.",
  },
  comment_exists: {
    tone: "neutral",
    message: "A comment from this result was already proposed; it is shown below.",
  },
  comment_not_available: {
    tone: "negative",
    message: "There is nothing to draft a comment from yet.",
  },
  comment_edited: { tone: "positive", message: "Your edits were saved. Not posted yet." },
  comment_unchanged: { tone: "neutral", message: "The text did not change." },
  comment_changed: {
    tone: "negative",
    message:
      "The comment changed since you opened this page (someone else edited or acted on it). Nothing was posted; review the current text and try again.",
  },
  comment_invalid_body: {
    tone: "negative",
    message: "The comment must have between 1 and 60,000 characters. Nothing was posted.",
  },
  comment_not_editable: {
    tone: "negative",
    message: "This comment can no longer be edited.",
  },
  comment_rejected: {
    tone: "positive",
    message: "Comment rejected. It will not be posted.",
  },
  comment_already_rejected: {
    tone: "neutral",
    message: "This comment was already rejected. Nothing was posted.",
  },
  comment_already_published: {
    tone: "neutral",
    message: "This comment was already posted. It was not posted again.",
  },
  comment_already_publishing: {
    tone: "neutral",
    message: "This comment is being posted right now. It was not sent again.",
  },
  comment_publishing: {
    tone: "neutral",
    message: "This comment is being posted right now and cannot be rejected.",
  },
  comment_published: { tone: "positive", message: "Comment posted on GitHub." },
  comment_failed: {
    tone: "negative",
    message: "The comment was not posted. The reason is shown with the comment below.",
  },
  comment_duplicate_comment: {
    tone: "negative",
    message: "The same text was already posted on this issue. It was not posted again.",
  },
  comment_retry_later: {
    tone: "negative",
    message:
      "GitHub's rate limit has not reset yet. Nothing was posted; try again after the time shown.",
  },
  comment_repository_unavailable: {
    tone: "negative",
    message:
      "The repository is no longer tracked, public and reachable through the GitHub App. Nothing was posted.",
  },
  comment_not_configured: {
    tone: "negative",
    message:
      "Posting comments needs the GitHub App to be configured. Nothing was posted.",
  },
  not_found: {
    tone: "negative",
    message: "That item was not found or is not yours to review.",
  },
  failed: {
    tone: "negative",
    message: "Something went wrong and nothing was changed. Try again.",
  },
};

/** The ?review= code for a comment action's outcome. */
export function commentNoticeCode(outcome: string): string {
  if (outcome === "not_found") return "not_found";
  return outcome.startsWith("comment_") ? outcome : `comment_${outcome}`;
}

export function reviewNotice(code: string | string[] | undefined): Notice | null {
  if (typeof code !== "string") return null;
  return NOTICES[code] ?? null;
}
