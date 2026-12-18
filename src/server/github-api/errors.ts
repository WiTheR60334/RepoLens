import "server-only";

import { RequestError } from "@octokit/request-error";

type HeaderBag = Readonly<Record<string, string | number | undefined>>;

/** GitHub's rate-limit headers for one response, when present. */
export type RateLimitSnapshot = {
  limit: number;
  remaining: number;
  used: number | null;
  resetAt: Date;
  /** "core", "search", "graphql", ... */
  resource: string | null;
};

function headerNumber(headers: HeaderBag, name: string): number | null {
  const raw = headers[name];
  if (raw === undefined || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Reads x-ratelimit-* headers. Returns null if GitHub did not send them. */
export function readRateLimit(headers: HeaderBag): RateLimitSnapshot | null {
  const limit = headerNumber(headers, "x-ratelimit-limit");
  const remaining = headerNumber(headers, "x-ratelimit-remaining");
  const reset = headerNumber(headers, "x-ratelimit-reset");
  if (limit === null || remaining === null || reset === null) return null;
  const resource = headers["x-ratelimit-resource"];
  return {
    limit,
    remaining,
    used: headerNumber(headers, "x-ratelimit-used"),
    resetAt: new Date(reset * 1000),
    resource: typeof resource === "string" ? resource : null,
  };
}

export type RateLimitKind = "primary" | "secondary";

/**
 * GitHub refused the request because a rate limit was hit, and waiting for
 * it inside this request was not reasonable. `retryAfterSeconds` is when the
 * caller may try again.
 */
export class GitHubRateLimitError extends Error {
  readonly kind: RateLimitKind;
  readonly retryAfterSeconds: number;
  readonly resetAt: Date;
  readonly rateLimit: RateLimitSnapshot | null;

  constructor(options: {
    kind: RateLimitKind;
    retryAfterSeconds: number;
    resetAt: Date;
    rateLimit: RateLimitSnapshot | null;
  }) {
    super(
      options.kind === "primary"
        ? `GitHub API rate limit exhausted; resets at ${options.resetAt.toISOString()}`
        : `GitHub secondary rate limit hit; retry after ${options.retryAfterSeconds}s`,
    );
    this.name = "GitHubRateLimitError";
    this.kind = options.kind;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.resetAt = options.resetAt;
    this.rateLimit = options.rateLimit;
  }
}

/** A GitHub API failure other than a rate limit, with only safe details. */
export class GitHubApiError extends Error {
  readonly status: number;
  readonly requestId: string | null;

  constructor(status: number, message: string, requestId: string | null) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.requestId = requestId;
  }
}

/**
 * Turns an Octokit error into GitHubRateLimitError or GitHubApiError.
 * Rate limits are recognised the way GitHub documents them: a 403 or 429
 * with `x-ratelimit-remaining: 0` (primary), or with `retry-after` or a
 * "secondary rate limit" message (secondary). Anything that is not a
 * RequestError (network failures, bugs) is returned unchanged.
 */
export function toGitHubError(error: unknown, now: Date = new Date()): unknown {
  if (!(error instanceof RequestError)) return error;
  const headers: HeaderBag = error.response?.headers ?? {};
  const requestId =
    typeof headers["x-github-request-id"] === "string"
      ? headers["x-github-request-id"]
      : null;

  if (error.status === 403 || error.status === 429) {
    const rateLimit = readRateLimit(headers);
    const retryAfter = headerNumber(headers, "retry-after");
    if (rateLimit !== null && rateLimit.remaining === 0) {
      const seconds = Math.max(
        1,
        Math.ceil((rateLimit.resetAt.getTime() - now.getTime()) / 1000),
      );
      return new GitHubRateLimitError({
        kind: "primary",
        retryAfterSeconds: retryAfter ?? seconds,
        resetAt: rateLimit.resetAt,
        rateLimit,
      });
    }
    if (retryAfter !== null || /secondary rate limit/i.test(error.message)) {
      // GitHub asks for at least a minute when it gives no retry-after.
      const seconds = retryAfter ?? 60;
      return new GitHubRateLimitError({
        kind: "secondary",
        retryAfterSeconds: seconds,
        resetAt: new Date(now.getTime() + seconds * 1000),
        rateLimit,
      });
    }
  }

  return new GitHubApiError(
    error.status,
    `GitHub API request failed with status ${error.status}`,
    requestId,
  );
}
