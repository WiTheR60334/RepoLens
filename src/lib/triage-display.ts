/**
 * Plain-language labels for triage results on the issues pages.
 * Client-safe: plain values in, strings out.
 */

export type Tone = "neutral" | "positive" | "negative" | "progress" | "warning";

export const CATEGORY_LABELS: Record<string, string> = {
  bug: "Bug",
  feature_request: "Feature request",
  documentation: "Documentation",
  question: "Question",
  other: "Other",
};

export const PRIORITY_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export const DUPLICATE_STATUS_DISPLAY: Record<string, { label: string; tone: Tone }> = {
  likely_duplicate: { label: "Possible duplicate", tone: "warning" },
  possibly_related: { label: "Related issues", tone: "neutral" },
  no_duplicates: { label: "No duplicates found", tone: "positive" },
  insufficient_evidence: { label: "Insufficient evidence", tone: "neutral" },
};

export const VERDICT_DISPLAY: Record<string, { label: string; tone: Tone }> = {
  duplicate: { label: "Likely duplicate", tone: "warning" },
  related: { label: "Related", tone: "neutral" },
  not_related: { label: "Not related", tone: "neutral" },
  insufficient_evidence: { label: "Insufficient evidence", tone: "neutral" },
};

const WAIT_REASONS: Record<string, string> = {
  rate_limited: "Gemini rate limit",
  quota_exhausted: "Gemini daily quota used up",
  budget_exhausted: "daily AI request budget used up",
};

const FAILURES: Record<string, string> = {
  not_configured: "Gemini is not configured",
  auth: "the Gemini API key was refused",
  model_not_found: "the configured model does not exist",
  invalid_request: "Gemini rejected the request",
  issue_missing: "the issue no longer exists",
  not_tracked: "the repository is no longer tracked",
};

export type RunView = {
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  waitingUntil: Date | null;
  waitReason?: string | null;
  errorCode: string | null;
};

const PHASES: Record<string, string> = {
  pending: "Queued",
  embedding: "Embedding issues",
  classifying: "Classifying",
  matching: "Looking for duplicates",
  done: "Done",
};

function time(value: Date): string {
  return value.toISOString().slice(11, 16) + " UTC";
}

/** One-line state of a triage run, e.g. "Waiting: Gemini rate limit until 14:05 UTC". */
export function describeRun(run: RunView | null): {
  label: string;
  tone: Tone;
  active: boolean;
} {
  if (run === null) return { label: "Not triaged", tone: "neutral", active: false };
  if (run.status === "queued" || run.status === "running") {
    if (run.waitingUntil) {
      const reason = WAIT_REASONS[run.waitReason ?? ""] ?? "provider limit";
      return {
        label: `Waiting: ${reason} until ${time(run.waitingUntil)}`,
        tone: "progress",
        active: true,
      };
    }
    return {
      label: run.status === "queued" ? "Queued" : (PHASES[run.phase] ?? "Running"),
      tone: "progress",
      active: true,
    };
  }
  if (run.status === "failed") {
    const reason = FAILURES[run.errorCode ?? ""] ?? "an unexpected error";
    return { label: `Failed: ${reason}`, tone: "negative", active: false };
  }
  if (run.status === "cancelled")
    return { label: "Cancelled", tone: "neutral", active: false };
  return { label: "Triaged", tone: "positive", active: false };
}

/** Notes for degraded but completed runs (a model answer was unusable). */
export function degradedNote(errorCode: string | null): string | null {
  if (errorCode === null) return null;
  if (errorCode.startsWith("classification_")) {
    return "Classification was unavailable for this run (the model's answer could not be used). Duplicate search used the issue text alone.";
  }
  if (errorCode.startsWith("judgement_")) {
    return "The duplicate assessment was unavailable for this run. Candidates below were found by search only and have not been judged.";
  }
  return null;
}

export function formatSimilarity(value: number | null): string {
  return value === null ? "–" : value.toFixed(2);
}

const TRIAGE_NOTICES: Record<
  string,
  { tone: "positive" | "neutral" | "negative"; message: string }
> = {
  queued: {
    tone: "positive",
    message: "Triage queued. Results appear here when it finishes.",
  },
  already_active: { tone: "neutral", message: "This issue is already being triaged." },
  unchanged: {
    tone: "neutral",
    message:
      "Nothing changed since the last triage. Use \u201cTriage again\u201d to re-run anyway.",
  },
  sync_started: {
    tone: "positive",
    message: "Issue sync started. The list updates as issues arrive.",
  },
  sync_running: { tone: "neutral", message: "An issue sync is already running." },
  not_configured: {
    tone: "negative",
    message: "Triage needs GEMINI_API_KEY, which this deployment does not have yet.",
  },
  confirmed: {
    tone: "positive",
    message:
      "Marked as a duplicate. Recorded in RepoLens only; nothing was changed on GitHub.",
  },
  rejected: { tone: "positive", message: "Marked as not a duplicate." },
  cleared: { tone: "neutral", message: "Decision cleared." },
  review_unchanged: { tone: "neutral", message: "That decision was already recorded." },
  not_found: {
    tone: "negative",
    message: "That item no longer exists or is not yours to change.",
  },
  failed: { tone: "negative", message: "Something went wrong. Try again in a moment." },
  invalid: { tone: "negative", message: "The request was not valid." },
};

/** Notice for a ?triage= result code; unknown codes are ignored. */
export function triageNotice(
  code: string | string[] | undefined,
): { tone: "positive" | "neutral" | "negative"; message: string } | null {
  if (typeof code !== "string") return null;
  return TRIAGE_NOTICES[code] ?? null;
}

/**
 * The "Last full sync" cell on the issues page. A full sync imports existing
 * issues from GitHub; issues opened or edited later arrive by webhook and do
 * not count as a sync, so a repository tracked before triage existed shows
 * "Not yet" until the first sync (Sync issues, or the daily catch-up).
 */
export function describeLastSync(
  syncRunning: boolean,
  syncedAt: Date | null,
): { value: string; hint: string | null } {
  if (syncRunning) return { value: "Running…", hint: null };
  if (syncedAt === null) {
    return {
      value: "Not yet",
      hint: "New and edited issues arrive by webhook. Older issues are imported by a full sync: use Sync issues, or wait for the daily catch-up.",
    };
  }
  return {
    value: `${syncedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    hint: null,
  };
}
