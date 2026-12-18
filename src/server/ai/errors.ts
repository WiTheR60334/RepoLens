import "server-only";

/*
 * Provider errors reduced to a few kinds the pipeline can act on. Gemini
 * reports quota problems as HTTP 429 RESOURCE_EXHAUSTED with structured
 * details (RetryInfo, QuotaFailure, ErrorInfo); those decide whether to
 * retry in a moment, wait for a per-minute window, or wait for the daily
 * quota to reset. Messages never include prompts, keys or response bodies.
 */

export const AI_ERROR_KINDS = [
  /** Per-minute request or token limit; retry after a short wait. */
  "rate_limited",
  /** Daily or project quota used up; wait until it resets. */
  "quota_exhausted",
  /** RepoLens's own daily request budget (AI_DAILY_REQUEST_LIMIT). */
  "budget_exhausted",
  /** Provider overloaded or failing (5xx, capacity); retry with backoff. */
  "unavailable",
  "timeout",
  /** Bad request; retrying the same request will not help. */
  "invalid_request",
  /** Missing, wrong or unauthorised API key. */
  "auth",
  "model_not_found",
  /** The provider refused to answer (safety filters, recitation). */
  "blocked",
  /** The answer did not match the required schema, even after a repair attempt. */
  "invalid_output",
  "not_configured",
] as const;
export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

const RETRYABLE: ReadonlySet<AiErrorKind> = new Set([
  "rate_limited",
  "quota_exhausted",
  "budget_exhausted",
  "unavailable",
  "timeout",
]);

/** Kinds that are waited out (durably) rather than retried at once. */
const WAITABLE: ReadonlySet<AiErrorKind> = new Set([
  "rate_limited",
  "quota_exhausted",
  "budget_exhausted",
]);

export class AiProviderError extends Error {
  readonly kind: AiErrorKind;
  readonly status: number | null;
  /** When it makes sense to try again, if the provider said or we can tell. */
  readonly retryAt: Date | null;

  constructor(
    kind: AiErrorKind,
    message: string,
    options: { status?: number | null; retryAt?: Date | null } = {},
  ) {
    super(message);
    this.name = "AiProviderError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAt = options.retryAt ?? null;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind);
  }

  /** True when the right response is to pause until `retryAt`. */
  get waitable(): boolean {
    return WAITABLE.has(this.kind);
  }
}

type GoogleErrorDetail = {
  "@type"?: string;
  retryDelay?: string;
  reason?: string;
  metadata?: Record<string, string>;
  violations?: { quotaId?: string; quotaMetric?: string }[];
};

type GoogleErrorBody = {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: GoogleErrorDetail[];
  };
};

/** Parses Google's duration strings such as "30s", "2970.9s" or "1m30s". */
export function parseGoogleDuration(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(value.trim());
  if (!match || match[0] === "") return null;
  const [, h, m, s] = match;
  const ms = (Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0)) * 1000;
  return Number.isFinite(ms) ? Math.round(ms) : null;
}

/**
 * Next midnight in America/Los_Angeles, when Gemini's daily quotas reset.
 * Used when a daily quota error carries no retry delay.
 */
export function nextPacificMidnight(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hourCycle: "h23",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsed = (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000;
  return new Date(now.getTime() - elapsed + 24 * 3600 * 1000 + 60_000);
}

function parseBody(message: string): GoogleErrorBody | null {
  const start = message.indexOf("{");
  if (start === -1) return null;
  try {
    return JSON.parse(message.slice(start)) as GoogleErrorBody;
  } catch {
    return null;
  }
}

const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
const DEFAULT_UNAVAILABLE_WAIT_MS = 30_000;

/** Turns an HTTP error from Gemini into an AiProviderError. */
export function classifyHttpError(
  status: number,
  message: string,
  now: Date = new Date(),
): AiProviderError {
  const body = parseBody(message);
  const details = body?.error?.details ?? [];
  const providerMessage = (body?.error?.message ?? "").slice(0, 300);
  const retryDelay = details
    .map((d) => parseGoogleDuration(d.retryDelay))
    .find((ms) => ms !== null);
  const errorInfo = details.find((d) => d.reason !== undefined);
  const quotaIds = details.flatMap((d) =>
    (d.violations ?? []).map((v) => `${v.quotaId ?? ""} ${v.quotaMetric ?? ""}`),
  );
  const at = (ms: number) => new Date(now.getTime() + ms);

  if (status === 429) {
    if (errorInfo?.reason === "MODEL_CAPACITY_EXHAUSTED") {
      return new AiProviderError("unavailable", "Model capacity exhausted", {
        status,
        retryAt: at(retryDelay ?? DEFAULT_UNAVAILABLE_WAIT_MS),
      });
    }
    const resetDelay = parseGoogleDuration(errorInfo?.metadata?.quotaResetDelay);
    const daily =
      quotaIds.some((id) => /per ?day|daily/i.test(id)) ||
      (resetDelay ?? retryDelay ?? 0) > 15 * 60 * 1000;
    if (daily) {
      return new AiProviderError("quota_exhausted", "Daily quota exhausted", {
        status,
        retryAt:
          resetDelay !== null || retryDelay !== undefined
            ? at(Math.max(resetDelay ?? 0, retryDelay ?? 0))
            : nextPacificMidnight(now),
      });
    }
    return new AiProviderError("rate_limited", "Rate limit reached", {
      status,
      retryAt: at(retryDelay ?? resetDelay ?? DEFAULT_RATE_LIMIT_WAIT_MS),
    });
  }
  if (status === 408) {
    return new AiProviderError("timeout", "Request timed out", { status });
  }
  if (status >= 500) {
    return new AiProviderError("unavailable", `Provider error (HTTP ${status})`, {
      status,
      retryAt: retryDelay !== undefined ? at(retryDelay) : null,
    });
  }
  if (status === 401 || status === 403 || /api key/i.test(providerMessage)) {
    return new AiProviderError("auth", "The Gemini API key was refused", { status });
  }
  if (status === 404) {
    return new AiProviderError("model_not_found", "Model not found", { status });
  }
  return new AiProviderError(
    "invalid_request",
    `Request rejected (HTTP ${status})${providerMessage ? `: ${providerMessage}` : ""}`,
    { status },
  );
}

/** Any thrown value from a provider call, as an AiProviderError. */
export function toAiProviderError(
  error: unknown,
  now: Date = new Date(),
): AiProviderError {
  if (error instanceof AiProviderError) return error;
  if (error instanceof Error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400) {
      return classifyHttpError(status, error.message, now);
    }
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return new AiProviderError("timeout", "Request timed out");
    }
    if (/timed? ?out/i.test(error.message)) {
      return new AiProviderError("timeout", "Request timed out");
    }
    if (
      /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(
        error.message,
      )
    ) {
      return new AiProviderError("unavailable", "Network error reaching the provider");
    }
  }
  return new AiProviderError("unavailable", "Unexpected provider error");
}
