import "server-only";

import { Octokit } from "@octokit/core";
import { paginateRest } from "@octokit/plugin-paginate-rest";
import { restEndpointMethods } from "@octokit/plugin-rest-endpoint-methods";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";

import { logger as defaultLogger, type Logger } from "@/server/shared/logger";

/**
 * Octokit with REST methods, pagination, retries of transient 5xx errors and
 * rate-limit throttling. Shared plumbing only: it knows nothing about who is
 * authenticating. The GitHub App and the public demo each build their own
 * client from it with their own credentials.
 */
export const GitHubClient = Octokit.plugin(
  restEndpointMethods,
  paginateRest,
  retry,
  throttling,
);
export type GitHubClient = InstanceType<typeof GitHubClient>;

type ClientOptions = ConstructorParameters<typeof GitHubClient>[0];

export type CreateGitHubClientOptions = {
  /** Octokit auth settings; omit for unauthenticated requests. */
  auth?: string;
  authStrategy?: NonNullable<ClientOptions>["authStrategy"];
  authOptions?: unknown;
  /**
   * Longest wait, in seconds, the client may spend sleeping on a rate limit
   * inside one request before giving up with a rate-limit error. Serverless
   * requests cannot wait out an hourly reset, so this stays small.
   */
  maxRateLimitWaitSeconds?: number;
  logger?: Logger;
  /** API origin; defaults to https://api.github.com. */
  baseUrl?: string;
  /** For tests: a custom fetch. */
  fetch?: typeof fetch;
};

export const USER_AGENT = "RepoLens";

export function createGitHubClient(
  options: CreateGitHubClientOptions = {},
): GitHubClient {
  const log = options.logger ?? defaultLogger;
  const maxWait = options.maxRateLimitWaitSeconds ?? 10;

  const onLimit =
    (kind: "primary" | "secondary") =>
    (
      retryAfter: number,
      request: { method: string; url: string },
      _octokit: unknown,
      retryCount: number,
    ) => {
      const willRetry = retryCount === 0 && retryAfter <= maxWait;
      log.warn("github.rate_limited", {
        kind,
        method: request.method,
        url: request.url,
        retryAfterSeconds: retryAfter,
        willRetry,
      });
      return willRetry;
    };

  return new GitHubClient({
    userAgent: USER_AGENT,
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    ...(options.auth !== undefined ? { auth: options.auth } : {}),
    ...(options.authStrategy !== undefined
      ? { authStrategy: options.authStrategy, auth: options.authOptions }
      : {}),
    request: {
      timeout: 10_000,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    },
    retry: { retries: 2 },
    throttle: {
      onRateLimit: onLimit("primary"),
      onSecondaryRateLimit: onLimit("secondary"),
    },
    // Octokit's own logger prints request details to the console; route
    // warnings through the redacting logger and drop debug/info noise.
    log: {
      debug: () => {},
      info: () => {},
      warn: (message: string) => log.warn("github.octokit.warning", { message }),
      error: (message: string) => log.error("github.octokit.error", { message }),
    },
  });
}
