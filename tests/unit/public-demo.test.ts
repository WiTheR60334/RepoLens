import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseRepositoryUrl, type ParsedRepository } from "@/lib/github-repository-url";
import { createGitHubClient } from "@/server/github-api/client";
import {
  ANONYMOUS_LOOKUP_WINDOW_MS,
  ANONYMOUS_LOOKUPS_PER_WINDOW,
  clearDemoCache,
  getPublicRepository,
} from "@/server/public-demo/get-public-repository";

import { silentLogger } from "../helpers/webhook-request";

// Relative to the real clock: Octokit's throttling plugin compares GitHub's
// reset time with Date.now(), so a fixed date stops behaving like a rate
// limit once it is in the past.
const now = new Date(Math.floor(Date.now() / 1000) * 1000);
const reset = Math.floor(now.getTime() / 1000) + 1800;

function target(input = "https://github.com/octo/demo"): ParsedRepository {
  const parsed = parseRepositoryUrl(input);
  if (!parsed.ok) throw new Error("bad test input");
  return parsed.value;
}

function rateHeaders(remaining: number, limit = 60) {
  return {
    "x-ratelimit-limit": String(limit),
    "x-ratelimit-remaining": String(remaining),
    "x-ratelimit-reset": String(reset),
    "x-ratelimit-resource": "core",
  };
}

const repoBody = {
  full_name: "octo/demo",
  private: false,
  visibility: "public",
  description: "A demo",
  html_url: "https://github.com/octo/demo",
  default_branch: "main",
  stargazers_count: 10,
  forks_count: 2,
  open_issues_count: 3,
  language: "TypeScript",
  license: { spdx_id: "MIT" },
  topics: ["demo"],
  archived: false,
  has_issues: true,
  pushed_at: "2026-12-17T00:00:00Z",
};

const issuesBody = [
  {
    number: 2,
    title: "Crash on start",
    html_url: "https://github.com/octo/demo/issues/2",
    user: { login: "alice" },
    labels: [{ name: "bug", color: "d73a4a" }],
    comments: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    number: 3,
    title: "Add feature (PR)",
    html_url: "https://github.com/octo/demo/pull/3",
    user: { login: "bob" },
    labels: [],
    comments: 0,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    pull_request: { url: "https://api.github.com/repos/octo/demo/pulls/3" },
  },
];

type Route = { status: number; body: unknown; headers?: Record<string, string> };

/** A fetch that answers GitHub API paths from a table and records calls. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ url: url.pathname, authorization: headers.get("authorization") });
    const route = routes[url.pathname];
    if (!route)
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify(route.body), {
      status: route.status,
      headers: { "content-type": "application/json", ...route.headers },
    });
  });
  return { fetch: fetchImpl as unknown as typeof fetch, calls };
}

function client(fetchImpl: typeof fetch, auth?: string) {
  return createGitHubClient({
    fetch: fetchImpl,
    maxRateLimitWaitSeconds: 0,
    logger: silentLogger().logger,
    ...(auth ? { auth } : {}),
  });
}

beforeEach(() => clearDemoCache());

describe("getPublicRepository", () => {
  it("returns metadata and open issues, leaving pull requests out", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": { status: 200, body: repoBody, headers: rateHeaders(59) },
      "/repos/octo/demo/issues": {
        status: 200,
        body: issuesBody,
        headers: rateHeaders(58),
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({
      ok: true,
      auth: "anonymous",
      repository: { fullName: "octo/demo", license: "MIT", openIssuesAndPullRequests: 3 },
      issuesTruncated: false,
      rateLimit: { limit: 60, remaining: 58 },
      cached: false,
    });
    expect(result.ok && result.issues.map((issue) => issue.number)).toEqual([2]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.authorization).toBeNull();
  });

  it("uses the signed-in user's token when there is one and never caches it", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": {
        status: 200,
        body: repoBody,
        headers: rateHeaders(4999, 5000),
      },
      "/repos/octo/demo/issues": {
        status: 200,
        body: [],
        headers: rateHeaders(4998, 5000),
      },
    });
    const options = {
      userToken: "gho_user",
      client: client(fetch, "gho_user"),
      now: () => now,
    };
    const first = await getPublicRepository(target(), options);
    await getPublicRepository(target(), options);
    expect(first).toMatchObject({ ok: true, auth: "user", rateLimit: { limit: 5000 } });
    expect(calls).toHaveLength(4);
    expect(calls[0]?.authorization).toBe("token gho_user");
  });

  it("reuses an anonymous result for a short time to save the shared quota", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": { status: 200, body: repoBody, headers: rateHeaders(59) },
      "/repos/octo/demo/issues": { status: 200, body: [], headers: rateHeaders(58) },
    });
    const options = { userToken: null, client: client(fetch), now: () => now };
    await getPublicRepository(target(), options);
    const again = await getPublicRepository(target("github.com/OCTO/demo"), options);
    expect(again).toMatchObject({ ok: true, cached: true });
    expect(calls).toHaveLength(2);
  });

  it("refuses repositories GitHub reports as not public", async () => {
    const { fetch } = fakeFetch({
      "/repos/octo/demo": {
        status: 200,
        body: { ...repoBody, private: true, visibility: "private" },
        headers: rateHeaders(59),
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({ ok: false, error: "not_public" });
  });

  it("reports a missing (or hidden private) repository as not found, with the quota", async () => {
    const { fetch } = fakeFetch({
      "/repos/octo/demo": {
        status: 404,
        body: { message: "Not Found" },
        headers: rateHeaders(57),
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      rateLimit: { remaining: 57 },
    });
  });

  it("says plainly when the unauthenticated limit is used up, and when it resets", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": {
        status: 403,
        body: { message: "API rate limit exceeded for 203.0.113.1." },
        headers: rateHeaders(0),
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({
      ok: false,
      auth: "anonymous",
      error: "rate_limited",
      retryAt: new Date(reset * 1000).toISOString(),
      rateLimit: { limit: 60, remaining: 0 },
    });
    // No waiting and no workaround: one request, then stop.
    expect(calls).toHaveLength(1);
  });

  it("answers later anonymous lookups locally until GitHub's reset", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": {
        status: 403,
        body: { message: "API rate limit exceeded for 203.0.113.1." },
        headers: rateHeaders(0),
      },
    });
    const options = { userToken: null, client: client(fetch), now: () => now };
    await getPublicRepository(target(), options);
    const again = await getPublicRepository(target("github.com/octo/other"), options);
    expect(again).toMatchObject({
      ok: false,
      error: "rate_limited",
      retryAt: new Date(reset * 1000).toISOString(),
    });
    expect(calls).toHaveLength(1);
  });

  it("limits how many anonymous lookups one visitor can make", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": { status: 404, body: { message: "Not Found" } },
    });
    const visitor = { userToken: null, client: client(fetch), now: () => now };
    for (let i = 0; i < ANONYMOUS_LOOKUPS_PER_WINDOW; i++) {
      await getPublicRepository(target(), { ...visitor, clientKey: "203.0.113.9" });
    }
    const limited = await getPublicRepository(target(), {
      ...visitor,
      clientKey: "203.0.113.9",
    });
    expect(limited).toMatchObject({
      ok: false,
      auth: "anonymous",
      error: "too_many_requests",
      retryAt: new Date(now.getTime() + ANONYMOUS_LOOKUP_WINDOW_MS).toISOString(),
    });
    expect(calls).toHaveLength(ANONYMOUS_LOOKUPS_PER_WINDOW);
    // Other visitors and signed-in users are not affected.
    const other = await getPublicRepository(target(), {
      ...visitor,
      clientKey: "198.51.100.1",
    });
    expect(other).toMatchObject({ error: "not_found" });
    const signedIn = await getPublicRepository(target(), {
      userToken: "gho_user",
      client: client(fetch, "gho_user"),
      now: () => now,
      clientKey: "203.0.113.9",
    });
    expect(signedIn).toMatchObject({ auth: "user", error: "not_found" });
  });

  it("skips the issues request when issues are turned off", async () => {
    const { fetch, calls } = fakeFetch({
      "/repos/octo/demo": {
        status: 200,
        body: { ...repoBody, has_issues: false },
        headers: rateHeaders(59),
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({ ok: true, issues: [] });
    expect(calls).toHaveLength(1);
  });

  it("marks the issue list truncated when GitHub has another page", async () => {
    const { fetch } = fakeFetch({
      "/repos/octo/demo": { status: 200, body: repoBody, headers: rateHeaders(59) },
      "/repos/octo/demo/issues": {
        status: 200,
        body: issuesBody,
        headers: {
          ...rateHeaders(58),
          link: '<https://api.github.com/repositories/1/issues?page=2>; rel="next"',
        },
      },
    });
    const result = await getPublicRepository(target(), {
      userToken: null,
      client: client(fetch),
      now: () => now,
    });
    expect(result).toMatchObject({ ok: true, issuesTruncated: true });
  });
});
