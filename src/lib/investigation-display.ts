/**
 * Plain-language labels for investigations on the issue page.
 * Client-safe: plain values in, strings out.
 */

import type { Tone } from "@/lib/triage-display";

export const SUFFICIENCY_DISPLAY: Record<string, { label: string; tone: Tone }> = {
  sufficient: { label: "Evidence: sufficient", tone: "positive" },
  partial: { label: "Evidence: partial", tone: "warning" },
  insufficient: { label: "Evidence: insufficient", tone: "negative" },
};

export const CONFIDENCE_DISPLAY: Record<string, { label: string; tone: Tone }> = {
  high: { label: "Confidence: high", tone: "positive" },
  medium: { label: "Confidence: medium", tone: "neutral" },
  low: { label: "Confidence: low", tone: "warning" },
};

/** Where a fact's support comes from (citations-v2; absent before). */
export const FACT_BASIS_SECTIONS = [
  { basis: "repository", title: "Established from the repository" },
  { basis: "related_issues", title: "Reported in related issues" },
  { basis: "issue_report", title: "Reported in the issue (not independently verified)" },
] as const;

/** A hypothesis's verification state, for its badge. */
export function hypothesisStatus(hypothesis: {
  supported: boolean;
  support?: string;
  verified?: boolean;
  unverifiedReferences?: string[];
}): { label: string; tone: Tone } | null {
  if (!hypothesis.supported) {
    return { label: "No verified supporting evidence", tone: "warning" };
  }
  // Reports from citations-v1 carry no verification state.
  if (hypothesis.verified === undefined) return null;
  if (hypothesis.verified) {
    return { label: "Supported by code or history", tone: "positive" };
  }
  if ((hypothesis.unverifiedReferences?.length ?? 0) > 0) {
    return {
      label: "Unverified: names code not found in the repository",
      tone: "warning",
    };
  }
  if (hypothesis.support === "issue_report") {
    return { label: "Unverified: rests only on the issue report", tone: "warning" };
  }
  return {
    label: "Unverified: no supporting code, commit or pull request",
    tone: "warning",
  };
}

export const LIKELIHOOD_LABELS: Record<string, string> = {
  high: "Likely",
  medium: "Plausible",
  low: "Less likely",
};

export const ISSUE_RELATIONSHIP_LABELS: Record<string, string> = {
  same_problem: "Same problem",
  similar_symptoms: "Similar symptoms",
  previous_fix: "Fixed before",
  context: "Context",
};

export const CHANGE_RELATIONSHIP_LABELS: Record<string, string> = {
  possible_cause: "Possible cause",
  possible_fix: "Possible fix",
  touched_area: "Changed this area",
  context: "Context",
};

export const EVIDENCE_KIND_LABELS: Record<string, string> = {
  issue: "Issue",
  comment: "Comment",
  code: "Code",
  commit: "Commit",
  pull_request: "Pull request",
};

const PHASES: Record<string, string> = {
  pending: "Queued",
  preparing: "Preparing code index",
  gathering: "Gathering evidence",
  analyzing: "Analysing evidence",
  done: "Done",
};

const WAIT_REASONS: Record<string, string> = {
  rate_limited: "Gemini rate limit",
  quota_exhausted: "Gemini daily quota used up",
  budget_exhausted: "daily AI request budget used up",
  github_primary_rate_limit: "GitHub rate limit",
  github_secondary_rate_limit: "GitHub rate limit",
};

const FAILURES: Record<string, string> = {
  not_configured: "Gemini is not configured",
  auth: "the Gemini API key was refused",
  model_not_found: "the configured model does not exist",
  invalid_request: "Gemini rejected the request",
  model_invalid_output: "the model's answer could not be used",
  model_blocked: "the model declined to answer",
  issue_missing: "the issue no longer exists",
  not_tracked: "the repository is no longer tracked",
};

export type InvestigationRunView = {
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  waitingUntil: Date | null;
  waitReason: string | null;
  errorCode: string | null;
};

const time = (value: Date) => `${value.toISOString().slice(11, 16)} UTC`;

export function describeInvestigation(run: InvestigationRunView | null): {
  label: string;
  tone: Tone;
  active: boolean;
} {
  if (run === null) return { label: "Not investigated", tone: "neutral", active: false };
  if (run.status === "queued" || run.status === "running") {
    if (run.waitingUntil) {
      const reason = WAIT_REASONS[run.waitReason ?? ""] ?? "a rate limit";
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
    return {
      label: `Failed: ${FAILURES[run.errorCode ?? ""] ?? "an unexpected error"}`,
      tone: "negative",
      active: false,
    };
  }
  if (run.status === "cancelled")
    return { label: "Cancelled", tone: "neutral", active: false };
  return { label: "Investigated", tone: "positive", active: false };
}

const NOTICES: Record<
  string,
  { tone: "positive" | "neutral" | "negative"; message: string }
> = {
  queued: {
    tone: "positive",
    message: "Investigation started. The report appears here when it is ready.",
  },
  already_active: {
    tone: "neutral",
    message: "This issue is already being investigated.",
  },
  not_configured: {
    tone: "negative",
    message:
      "Investigations need GEMINI_API_KEY, which this deployment does not have yet.",
  },
  not_found: { tone: "negative", message: "That issue no longer exists." },
  failed: { tone: "negative", message: "Something went wrong. Try again in a moment." },
};

export function investigationNotice(
  code: string | string[] | undefined,
): { tone: "positive" | "neutral" | "negative"; message: string } | null {
  if (typeof code !== "string") return null;
  return NOTICES[code] ?? null;
}

/** Anchor ID for an evidence item on the page. */
export function evidenceAnchor(key: string): string {
  return `evidence-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** Footer label for semantic code search (evidence-v3; absent before). */
export function semanticCodeLabel(
  stats:
    | {
        status: "used" | "skipped";
        reason: string | null;
        embeddedChunks: number;
        totalChunks: number;
      }
    | undefined,
): string {
  if (!stats) return "semantic code search not available";
  if (stats.status === "skipped") {
    return `semantic code search skipped (${stats.reason ?? "unknown reason"})`;
  }
  return `semantic code search over ${stats.embeddedChunks} of ${stats.totalChunks} chunks`;
}
