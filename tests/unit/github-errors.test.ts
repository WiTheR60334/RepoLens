import { RequestError } from "@octokit/request-error";
import { describe, expect, it } from "vitest";

import {
  GitHubApiError,
  GitHubRateLimitError,
  readRateLimit,
  toGitHubError,
} from "@/server/github-api/errors";

const now = new Date("2026-12-18T10:00:00Z");
const resetEpoch = Math.floor(now.getTime() / 1000) + 600;

function requestError(
  status: number,
  headers: Record<string, string>,
  message = "Forbidden",
) {
  return new RequestError(message, status, {
    request: { method: "GET", url: "https://api.github.com/repos/o/r", headers: {} },
    response: { status, url: "https://api.github.com/repos/o/r", headers, data: {} },
  });
}

describe("readRateLimit", () => {
  it("reads GitHub's x-ratelimit headers", () => {
    expect(
      readRateLimit({
        "x-ratelimit-limit": "60",
        "x-ratelimit-remaining": "12",
        "x-ratelimit-used": "48",
        "x-ratelimit-reset": String(resetEpoch),
        "x-ratelimit-resource": "core",
      }),
    ).toEqual({
      limit: 60,
      remaining: 12,
      used: 48,
      resetAt: new Date(resetEpoch * 1000),
      resource: "core",
    });
  });

  it("returns null when the headers are absent", () => {
    expect(readRateLimit({})).toBeNull();
  });
});

describe("toGitHubError", () => {
  it("recognises an exhausted primary rate limit and when it resets", () => {
    const error = toGitHubError(
      requestError(403, {
        "x-ratelimit-limit": "60",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(resetEpoch),
      }),
      now,
    );
    expect(error).toBeInstanceOf(GitHubRateLimitError);
    expect(error).toMatchObject({ kind: "primary", retryAfterSeconds: 600 });
    expect((error as GitHubRateLimitError).resetAt).toEqual(new Date(resetEpoch * 1000));
  });

  it("recognises a secondary rate limit from retry-after", () => {
    const error = toGitHubError(
      requestError(429, { "retry-after": "30", "x-ratelimit-remaining": "4000" }),
      now,
    );
    expect(error).toMatchObject({ kind: "secondary", retryAfterSeconds: 30 });
  });

  it("recognises a secondary rate limit from the message, waiting at least a minute", () => {
    const error = toGitHubError(
      requestError(403, {}, "You have exceeded a secondary rate limit"),
      now,
    );
    expect(error).toMatchObject({ kind: "secondary", retryAfterSeconds: 60 });
  });

  it("keeps an ordinary 403 or 404 as an API error without response details", () => {
    const forbidden = toGitHubError(
      requestError(403, {
        "x-ratelimit-remaining": "50",
        "x-github-request-id": "ABC:1",
      }),
      now,
    );
    expect(forbidden).toBeInstanceOf(GitHubApiError);
    expect(forbidden).toMatchObject({ status: 403, requestId: "ABC:1" });
    expect(toGitHubError(requestError(404, {}), now)).toMatchObject({ status: 404 });
  });

  it("passes through errors that did not come from GitHub", () => {
    const network = new TypeError("fetch failed");
    expect(toGitHubError(network)).toBe(network);
  });
});
