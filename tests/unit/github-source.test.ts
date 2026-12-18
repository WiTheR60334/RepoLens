import { describe, expect, it } from "vitest";

import { createGitHubClient } from "@/server/github-api/client";
import { GitHubRateLimitError } from "@/server/github-api/errors";
import { createGitHubRepositorySource } from "@/server/indexing/github-source";

type Route = (url: URL) => {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

function fakeGitHub(route: Route) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    requests.push(url.pathname + url.search);
    const { status, body, headers } = route(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4321",
        "x-ratelimit-used": "679",
        "x-ratelimit-reset": "1797580000",
        "x-ratelimit-resource": "core",
        ...headers,
      },
    });
  };
  const client = createGitHubClient({ auth: "test-token", fetch: fetchImpl });
  const source = createGitHubRepositorySource(client, {
    githubRepoId: 42,
    ownerLogin: "old-owner",
    name: "old-name",
  });
  return { source, requests };
}

const repoBody = {
  id: 42,
  name: "api",
  full_name: "octo/api",
  html_url: "https://github.com/octo/api",
  owner: { login: "octo" },
  private: false,
  visibility: "public",
  archived: false,
  default_branch: "main",
  description: "An API",
  language: "Go",
  size: 321,
  topics: ["http"],
  pushed_at: "2026-12-17T10:00:00Z",
};

describe("GitHub repository source", () => {
  it("reads metadata by repository ID and follows renames for later requests", async () => {
    const { source, requests } = fakeGitHub((url) => {
      if (url.pathname === "/repositories/42") return { status: 200, body: repoBody };
      if (url.pathname === "/repos/octo/api/branches/main") {
        return {
          status: 200,
          body: { commit: { sha: "c1", commit: { tree: { sha: "t1" } } } },
        };
      }
      return { status: 404, body: { message: "Not Found" } };
    });
    expect(await source.getRepository()).toEqual({
      githubRepoId: 42,
      ownerLogin: "octo",
      name: "api",
      fullName: "octo/api",
      htmlUrl: "https://github.com/octo/api",
      visibility: "public",
      archived: false,
      defaultBranch: "main",
      description: "An API",
      primaryLanguage: "Go",
      sizeKb: 321,
      topics: ["http"],
      pushedAt: new Date("2026-12-17T10:00:00Z"),
    });
    expect(await source.getBranchHead("main")).toEqual({
      commitSha: "c1",
      treeSha: "t1",
    });
    expect(requests).toEqual(["/repositories/42", "/repos/octo/api/branches/main"]);
    expect(source.stats()).toMatchObject({ requests: 2, rateLimit: { remaining: 4321 } });
  });

  it("returns null for a missing branch (empty repository)", async () => {
    const { source } = fakeGitHub(() => ({
      status: 404,
      body: { message: "Branch not found" },
    }));
    expect(await source.getBranchHead("main")).toBeNull();
  });

  it("lists trees and decodes base64 blobs", async () => {
    const { source, requests } = fakeGitHub((url) => {
      if (url.pathname.endsWith("/git/trees/t1")) {
        return {
          status: 200,
          body: {
            truncated: false,
            tree: [
              { path: "a.ts", mode: "100644", type: "blob", sha: "b1", size: 5 },
              { path: "src", mode: "040000", type: "tree", sha: "t2" },
            ],
          },
        };
      }
      return {
        status: 200,
        body: {
          encoding: "base64",
          content: Buffer.from("hello\n")
            .toString("base64")
            .replace(/(.{4})/g, "$1\n"),
        },
      };
    });
    expect(await source.getTree("t1", { recursive: true })).toEqual({
      truncated: false,
      entries: [
        { path: "a.ts", mode: "100644", type: "blob", sha: "b1", size: 5 },
        { path: "src", mode: "040000", type: "tree", sha: "t2" },
      ],
    });
    expect(requests[0]).toBe("/repos/old-owner/old-name/git/trees/t1?recursive=1");
    expect(new TextDecoder().decode(await source.getBlob("b1"))).toBe("hello\n");
  });

  it("turns an exhausted rate limit into GitHubRateLimitError and keeps the snapshot", async () => {
    const { source } = fakeGitHub(() => ({
      status: 403,
      body: { message: "API rate limit exceeded" },
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
      },
    }));
    const error = await source.getBlob("b1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubRateLimitError);
    expect((error as GitHubRateLimitError).kind).toBe("primary");
    expect(source.stats().rateLimit?.remaining).toBe(0);
  });
});
