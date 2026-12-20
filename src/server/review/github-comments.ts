import "server-only";

import type { GitHubClient } from "@/server/github-api/client";
import {
  GitHubApiError,
  GitHubRateLimitError,
  toGitHubError,
} from "@/server/github-api/errors";
import { createInstallationClient } from "@/server/github-app/clients";
import {
  COMMENT_TOKEN_PERMISSIONS,
  type GitHubAppConfig,
} from "@/server/github-app/config";
import type { CommentErrorCode } from "@/server/db/schema";

/*
 * Posting an approved comment on a GitHub issue. This is the only code that
 * writes to GitHub. It is reached only from approveCommentProposal (see
 * comments.ts), after a person approved the exact text.
 *
 * The POST is sent once: Octokit's automatic retry of 5xx errors is turned
 * off for it, because GitHub may have created the comment before the error.
 * A failure whose outcome is unknown is resolved later by looking for the
 * proposal's hidden marker in the issue's comments (findComment).
 */

export type PublishedComment = { id: number; htmlUrl: string };

export type CommentPublisher = {
  createComment(issueNumber: number, body: string): Promise<PublishedComment>;
  /** The comment on the issue whose body contains `marker`, if any. */
  findComment(
    issueNumber: number,
    marker: string,
    since: Date,
  ): Promise<PublishedComment | null>;
};

/** Comments scanned when looking for an earlier attempt (10 pages of 100). */
const MAX_COMMENT_PAGES = 10;

type Json = Record<string, unknown>;

function toPublished(raw: Json): PublishedComment {
  return { id: Number(raw.id), htmlUrl: String(raw.html_url ?? "") };
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toGitHubError(error);
  }
}

/** Addressed by repository ID, so a renamed repository still works. */
export function createGitHubCommentPublisher(
  client: GitHubClient,
  githubRepoId: number,
): CommentPublisher {
  return {
    async createComment(issueNumber, body) {
      const { data } = await call(() =>
        client.request(
          "POST /repositories/{repository_id}/issues/{issue_number}/comments",
          {
            repository_id: githubRepoId,
            issue_number: issueNumber,
            body,
            // Never resend a write: GitHub may have stored it before failing.
            request: { retries: 0 },
          },
        ),
      );
      return toPublished(data as Json);
    },
    async findComment(issueNumber, marker, since) {
      for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
        const { data } = await call(() =>
          client.request(
            "GET /repositories/{repository_id}/issues/{issue_number}/comments",
            {
              repository_id: githubRepoId,
              issue_number: issueNumber,
              since: since.toISOString(),
              per_page: 100,
              page,
            },
          ),
        );
        const rows = data as Json[];
        const found = rows.find(
          (row) => typeof row.body === "string" && row.body.includes(marker),
        );
        if (found) return toPublished(found);
        if (rows.length < 100) return null;
      }
      return null;
    },
  };
}

/**
 * A publisher with an installation token that can write issues, narrowed to
 * the one repository. Minting it posts nothing.
 */
export async function createInstallationCommentPublisher(
  config: GitHubAppConfig,
  githubInstallationId: number,
  githubRepoId: number,
): Promise<CommentPublisher> {
  const client = await createInstallationClient(config, githubInstallationId, {
    repositoryIds: [githubRepoId],
    permissions: COMMENT_TOKEN_PERMISSIONS,
  });
  return createGitHubCommentPublisher(client, githubRepoId);
}

export type PublishFailure = {
  code: CommentErrorCode;
  /** Shown to people; never includes a token or GitHub's response body. */
  message: string;
  /** False when GitHub certainly did not store the comment. */
  mayHavePosted: boolean;
  retryAfter: Date | null;
  status: number | null;
  requestId: string | null;
};

/**
 * What a failed POST means. Rate limits and 4xx answers mean GitHub did not
 * store the comment. 5xx answers, timeouts and network errors may have
 * stored it, so they are "outcome unknown" and the next attempt looks for
 * the comment first.
 */
export function classifyPublishError(
  error: unknown,
  now: Date = new Date(),
): PublishFailure {
  const base = { retryAfter: null, status: null, requestId: null };
  if (error instanceof GitHubRateLimitError) {
    const retryAfter = new Date(
      Math.max(error.resetAt.getTime(), now.getTime() + error.retryAfterSeconds * 1000),
    );
    return {
      ...base,
      code: "rate_limited",
      message: "GitHub's rate limit was reached. Nothing was posted; try again later.",
      mayHavePosted: false,
      retryAfter,
    };
  }
  if (error instanceof GitHubApiError) {
    const details = { status: error.status, requestId: error.requestId };
    if (error.status === 401 || error.status === 403) {
      return {
        ...base,
        ...details,
        code: "permission_denied",
        message:
          "GitHub refused the comment. The App may not have the Issues (write) permission on this repository, or the issue may be locked. Nothing was posted.",
        mayHavePosted: false,
      };
    }
    if (error.status === 404 || error.status === 410) {
      return {
        ...base,
        ...details,
        code: "not_found",
        message:
          "GitHub could not find the issue (it may have been deleted or transferred). Nothing was posted.",
        mayHavePosted: false,
      };
    }
    if (error.status >= 400 && error.status < 500) {
      return {
        ...base,
        ...details,
        code: "rejected_by_github",
        message: `GitHub rejected the comment (status ${error.status}). Nothing was posted.`,
        mayHavePosted: false,
      };
    }
    return {
      ...base,
      ...details,
      code: "outcome_unknown",
      message: `GitHub answered with an error (status ${error.status}). The comment may or may not have been posted; RepoLens checks before trying again.`,
      mayHavePosted: true,
    };
  }
  return {
    ...base,
    code: "outcome_unknown",
    message:
      "The request to GitHub did not complete (timeout or network error). The comment may or may not have been posted; RepoLens checks before trying again.",
    mayHavePosted: true,
  };
}
