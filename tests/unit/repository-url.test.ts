import { describe, expect, it } from "vitest";

import { parseRepositoryUrl } from "@/lib/github-repository-url";

describe("parseRepositoryUrl", () => {
  it.each([
    ["https://github.com/vercel/next.js", "vercel", "next.js"],
    ["https://github.com/vercel/next.js/", "vercel", "next.js"],
    ["http://github.com/vercel/next.js", "vercel", "next.js"],
    ["https://www.github.com/vercel/next.js", "vercel", "next.js"],
    ["https://GitHub.com/vercel/next.js", "vercel", "next.js"],
    ["https://github.com/octo-org/hello_world.git", "octo-org", "hello_world"],
    ["https://github.com/vercel/next.js/tree/canary/packages", "vercel", "next.js"],
    ["https://github.com/vercel/next.js/issues/123?q=1#top", "vercel", "next.js"],
    ["github.com/vercel/next.js", "vercel", "next.js"],
    ["  vercel/next.js  ", "vercel", "next.js"],
    ["a/.github", "a", ".github"],
  ])("accepts %s", (input, owner, repo) => {
    const result = parseRepositoryUrl(input);
    expect(result).toEqual({
      ok: true,
      value: {
        owner,
        repo,
        fullName: `${owner}/${repo}`,
        url: `https://github.com/${owner}/${repo}`,
      },
    });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["x".repeat(3000), "too_long"],
    ["https://gitlab.com/owner/repo", "not_github"],
    ["https://github.com.evil.test/owner/repo", "not_github"],
    ["https://gist.github.com/owner/abc123", "not_github"],
    ["https://api.github.com/repos/owner/repo", "not_github"],
    ["https://github.com:8443/owner/repo", "not_github"],
    ["ftp://github.com/owner/repo", "not_github"],
    ["javascript:alert(1)", "not_github"],
    ["git@github.com:owner/repo.git", "not_github"],
    ["https://user:token@github.com/owner/repo", "has_credentials"],
    ["https://github.com/owner", "missing_repository"],
    ["https://github.com/", "missing_repository"],
    ["https://github.com/-bad-/repo", "invalid_owner"],
    ["https://github.com/bad--owner/repo", "invalid_owner"],
    ["https://github.com/settings/profile", "invalid_owner"],
    ["https://github.com/orgs/vercel", "invalid_owner"],
    ["https://github.com/owner/re%20po", "invalid_repository"],
    ["https://github.com/owner/..", "missing_repository"],
    ["https://github.com/owner/%2E%2E", "missing_repository"],
    ["https://github.com/owner/%E0%A4%A", "invalid_url"],
  ])("rejects %s as %s", (input, error) => {
    expect(parseRepositoryUrl(input)).toEqual({ ok: false, error });
  });
});
