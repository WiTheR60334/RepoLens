import "server-only";

import { RequestError } from "@octokit/request-error";

import type { ParsedRepository } from "@/lib/github-repository-url";
import { createGitHubClient, type GitHubClient } from "@/server/github-api/client";
import {
  GitHubApiError,
  GitHubRateLimitError,
  readRateLimit,
  toGitHubError,
  type RateLimitSnapshot,
} from "@/server/github-api/errors";
import { logger } from "@/server/shared/logger";
import { createFixedWindowLimiter } from "@/server/shared/rate-limit";

/*
 * Public repository demo mode. Read-only and stateless: nothing here touches
 * the database, the GitHub App, installation tokens or webhooks. Requests go
 * to GitHub either with the signed-in user's own OAuth token (decision D3)
 * or, for visitors who are not signed in, unauthenticated.
 */

export type DemoAuth = "user" | "anonymous";

export type DemoRepository = {
  fullName: string;
  description: string | null;
  htmlUrl: string;
  defaultBranch: string;
  stars: number;
  forks: number;
  /** GitHub's count; it includes open pull requests. */
  openIssuesAndPullRequests: number;
  language: string | null;
  license: string | null;
  topics: string[];
  archived: boolean;
  hasIssues: boolean;
  pushedAt: string | null;
};

export type DemoIssue = {
  number: number;
  title: string;
  htmlUrl: string;
  author: string | null;
  labels: { name: string; color: string | null }[];
  comments: number;
  createdAt: string;
  updatedAt: string;
};

export type DemoResult =
  | {
      ok: true;
      auth: DemoAuth;
      repository: DemoRepository;
      issues: DemoIssue[];
      /** True when GitHub has more open issues than were fetched. */
      issuesTruncated: boolean;
      rateLimit: RateLimitSnapshot | null;
      fetchedAt: string;
      /** Set when an anonymous result was served from the short cache. */
      cached: boolean;
    }
  | {
      ok: false;
      auth: DemoAuth;
      /**
       * rate_limited: GitHub's quota is used up. too_many_requests: this
       * visitor made too many anonymous lookups (RepoLens's own limit).
       */
      error:
        | "not_found"
        | "not_public"
        | "rate_limited"
        | "too_many_requests"
        | "github_unavailable";
      rateLimit: RateLimitSnapshot | null;
      /** When the caller may try again (rate limits only). */
      retryAt: string | null;
    };

/** Issues fetched per lookup: one page, to keep each lookup at two requests. */
export const DEMO_ISSUE_LIMIT = 30;

/**
 * Anonymous lookups share one small hourly quota per server IP address, so
 * successful anonymous results are reused for a short time. Results fetched
 * with a user's token are never cached or shared.
 */
const ANONYMOUS_CACHE_TTL_MS = 2 * 60 * 1000;
const ANONYMOUS_CACHE_MAX = 100;
const anonymousCache = new Map<string, { expiresAt: number; result: DemoResult }>();

/**
 * Abuse protection for the shared anonymous quota (60 requests an hour per
 * server IP, two per lookup). One visitor may make this many anonymous
 * lookups that reach GitHub per window; cached answers do not count.
 */
export const ANONYMOUS_LOOKUPS_PER_WINDOW = 8;
export const ANONYMOUS_LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const anonymousLimiter = createFixedWindowLimiter({
  limit: ANONYMOUS_LOOKUPS_PER_WINDOW,
  windowMs: ANONYMOUS_LOOKUP_WINDOW_MS,
});

/**
 * Once GitHub says the anonymous quota is used up, further anonymous
 * lookups are answered locally until the reset instead of each costing a
 * rejected request.
 */
let anonymousBlocked: { until: number; rateLimit: RateLimitSnapshot | null } | null =
  null;

export function clearDemoCache(): void {
  anonymousCache.clear();
  anonymousLimiter.clear();
  anonymousBlocked = null;
}

type RepoResponse = {
  full_name: string;
  private: boolean;
  visibility?: string;
  description: string | null;
  html_url: string;
  default_branch: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language?: string | null;
  license?: { spdx_id?: string | null; name?: string | null } | null;
  topics?: string[];
  archived: boolean;
  has_issues: boolean;
  pushed_at?: string | null;
};

type IssueResponse = {
  number: number;
  title: string;
  html_url: string;
  user: { login: string } | null;
  labels: (string | { name?: string; color?: string | null })[];
  comments: number;
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
};

function toRepository(data: RepoResponse): DemoRepository {
  return {
    fullName: data.full_name,
    description: data.description,
    htmlUrl: data.html_url,
    defaultBranch: data.default_branch,
    stars: data.stargazers_count,
    forks: data.forks_count,
    openIssuesAndPullRequests: data.open_issues_count,
    language: data.language ?? null,
    license: data.license?.spdx_id ?? data.license?.name ?? null,
    topics: data.topics ?? [],
    archived: data.archived,
    hasIssues: data.has_issues,
    pushedAt: data.pushed_at ?? null,
  };
}

function toIssue(data: IssueResponse): DemoIssue {
  return {
    number: data.number,
    title: data.title,
    htmlUrl: data.html_url,
    author: data.user?.login ?? null,
    labels: data.labels.map((label) =>
      typeof label === "string"
        ? { name: label, color: null }
        : { name: label.name ?? "", color: label.color ?? null },
    ),
    comments: data.comments,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

export type GetPublicRepositoryOptions = {
  /** The signed-in user's GitHub token, or null for an anonymous visitor. */
  userToken: string | null;
  /**
   * Identifies an anonymous visitor (their IP address) for the per-visitor
   * lookup limit. Null or omitted: the visitor is not limited individually.
   */
  clientKey?: string | null;
  /** For tests. */
  client?: GitHubClient;
  now?: () => Date;
};

export async function getPublicRepository(
  target: ParsedRepository,
  options: GetPublicRepositoryOptions,
): Promise<DemoResult> {
  const auth: DemoAuth = options.userToken ? "user" : "anonymous";
  const now = options.now ?? (() => new Date());
  const cacheKey = target.fullName.toLowerCase();

  if (auth === "anonymous") {
    const hit = anonymousCache.get(cacheKey);
    if (hit && hit.expiresAt > now().getTime()) {
      return hit.result.ok ? { ...hit.result, cached: true } : hit.result;
    }
    if (anonymousBlocked && anonymousBlocked.until > now().getTime()) {
      return {
        ok: false,
        auth,
        error: "rate_limited",
        rateLimit: anonymousBlocked.rateLimit,
        retryAt: new Date(anonymousBlocked.until).toISOString(),
      };
    }
    if (options.clientKey) {
      const decision = anonymousLimiter.hit(options.clientKey, now());
      if (!decision.allowed) {
        logger.warn("demo.visitor_limited", { retryAt: decision.retryAt });
        return {
          ok: false,
          auth,
          error: "too_many_requests",
          rateLimit: null,
          retryAt: decision.retryAt.toISOString(),
        };
      }
    }
  }

  const client =
    options.client ??
    createGitHubClient({
      ...(options.userToken ? { auth: options.userToken } : {}),
      // Never sleep on the shared anonymous quota; say so instead.
      maxRateLimitWaitSeconds: auth === "anonymous" ? 0 : 5,
    });

  let rateLimit: RateLimitSnapshot | null = null;
  try {
    const repoResponse = await client.request("GET /repos/{owner}/{repo}", {
      owner: target.owner,
      repo: target.repo,
    });
    rateLimit = readRateLimit(repoResponse.headers);
    const repoData = repoResponse.data as RepoResponse;

    // The user's token has no repository scopes, so GitHub should already
    // hide private repositories; check anyway rather than rely on it.
    if (repoData.private || (repoData.visibility && repoData.visibility !== "public")) {
      return { ok: false, auth, error: "not_public", rateLimit, retryAt: null };
    }

    let issues: DemoIssue[] = [];
    let issuesTruncated = false;
    if (repoData.has_issues) {
      const issuesResponse = await client.request("GET /repos/{owner}/{repo}/issues", {
        owner: target.owner,
        repo: target.repo,
        state: "open",
        sort: "updated",
        direction: "desc",
        per_page: DEMO_ISSUE_LIMIT,
      });
      rateLimit = readRateLimit(issuesResponse.headers) ?? rateLimit;
      const page = issuesResponse.data as IssueResponse[];
      // The issues endpoint also returns pull requests.
      issues = page.filter((item) => item.pull_request === undefined).map(toIssue);
      issuesTruncated = /rel="next"/.test(String(issuesResponse.headers.link ?? ""));
    }

    const result: DemoResult = {
      ok: true,
      auth,
      repository: toRepository(repoData),
      issues,
      issuesTruncated,
      rateLimit,
      fetchedAt: now().toISOString(),
      cached: false,
    };
    if (auth === "anonymous") {
      if (anonymousCache.size >= ANONYMOUS_CACHE_MAX) {
        const oldest = anonymousCache.keys().next().value;
        if (oldest !== undefined) anonymousCache.delete(oldest);
      }
      anonymousCache.set(cacheKey, {
        expiresAt: now().getTime() + ANONYMOUS_CACHE_TTL_MS,
        result,
      });
    }
    return result;
  } catch (raw) {
    if (raw instanceof RequestError && raw.response) {
      rateLimit = readRateLimit(raw.response.headers) ?? rateLimit;
    }
    const error = toGitHubError(raw, now());
    if (error instanceof GitHubRateLimitError) {
      logger.warn("demo.rate_limited", {
        auth,
        kind: error.kind,
        resetAt: error.resetAt,
      });
      if (auth === "anonymous") {
        anonymousBlocked = {
          until: error.resetAt.getTime(),
          rateLimit: error.rateLimit ?? rateLimit,
        };
      }
      return {
        ok: false,
        auth,
        error: "rate_limited",
        rateLimit: error.rateLimit ?? rateLimit,
        retryAt: error.resetAt.toISOString(),
      };
    }
    if (error instanceof GitHubApiError && error.status === 404) {
      return { ok: false, auth, error: "not_found", rateLimit, retryAt: null };
    }
    logger.error("demo.github_failed", { auth, repository: target.fullName, error });
    return { ok: false, auth, error: "github_unavailable", rateLimit, retryAt: null };
  }
}
