import { describe, expect, it } from "vitest";

import {
  chunkLines,
  chunkSearchText,
  identifierWords,
  MAX_CHUNK_LINES,
} from "@/server/investigation/chunking";
import { driveInvestigation } from "@/server/investigation/drive";
import {
  assembleEvidence,
  codeKey,
  commentKey,
  commitKey,
  issueKey,
  makeEvidence,
  numberLines,
  pullRequestKey,
} from "@/server/investigation/evidence";
import { timelineRefs } from "@/server/investigation/github-history";
import {
  closesNumbers,
  gatherHistory,
  scoreCommit,
  type HistorySource,
} from "@/server/investigation/history";
import {
  buildInvestigationQuery,
  extractIdentifiers,
  extractIssueRefs,
  extractPathMentions,
  extractShaMentions,
} from "@/server/investigation/query";
import { codeSearchTerms } from "@/server/investigation/retrieve-code";
import { GitHubApiError, GitHubRateLimitError } from "@/server/github-api/errors";

describe("stable evidence IDs", () => {
  it("are derived from GitHub identity and file ranges only", () => {
    expect(issueKey(12)).toBe("ISSUE-12");
    expect(commentKey(987654)).toBe("COMMENT-987654");
    expect(codeKey("src/a.ts", 10, 58)).toBe("FILE-src/a.ts#L10-L58");
    expect(commitKey("1A2B3C4D5E6F7A8B9C0D")).toBe("COMMIT-1a2b3c4d5e6f");
    expect(pullRequestKey(45)).toBe("PR-45");
  });

  it("give the same content hash for the same text in every investigation", () => {
    const draft = {
      key: "ISSUE-1",
      kind: "issue" as const,
      title: "t",
      url: null,
      path: null,
      startLine: null,
      endLine: null,
      commitSha: null,
      number: 1,
      text: "body",
      signals: { reasons: [], score: null },
      metadata: {},
    };
    expect(makeEvidence(draft).contentSha256).toBe(makeEvidence(draft).contentSha256);
  });
});

describe("assembleEvidence", () => {
  const item = (key: string, size: number) =>
    makeEvidence({
      key,
      kind: "code",
      title: key,
      url: null,
      path: "a",
      startLine: 1,
      endLine: 1,
      commitSha: null,
      number: null,
      text: "x".repeat(size),
      signals: { reasons: [], score: null },
      metadata: {},
    });

  it("ranks in group order, removes duplicate keys and keeps the first group whatever its size", () => {
    const { items, dropped } = assembleEvidence(
      [[item("A", 500)], [item("B", 100), item("A", 100)], [item("C", 900)]],
      800,
    );
    expect(items.map((i) => [i.key, i.rank])).toEqual([
      ["A", 1],
      ["B", 2],
    ]);
    expect(dropped).toBe(1);
  });

  it("numbers code lines from the chunk's first line", () => {
    expect(numberLines("a\nb", 9)).toBe(" 9 | a\n10 | b");
  });
});

describe("chunking", () => {
  it("covers every line exactly once with 1-based inclusive ranges", () => {
    const content = Array.from({ length: 250 }, (_, i) =>
      i % 40 === 39 ? "" : `line ${i + 1}`,
    ).join("\n");
    const chunks = chunkLines(`${content}\n`);
    expect(chunks[0]!.startLine).toBe(1);
    expect(chunks.at(-1)!.endLine).toBe(250);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.startLine).toBe(chunks[i - 1]!.endLine + 1);
    }
    for (const chunk of chunks) {
      expect(chunk.endLine - chunk.startLine + 1).toBeLessThanOrEqual(MAX_CHUNK_LINES);
      expect(chunk.content.split("\n")).toHaveLength(chunk.endLine - chunk.startLine + 1);
    }
  });

  it("keeps a short file in one chunk and gives an empty file one chunk", () => {
    expect(chunkLines("a\nb\n")).toEqual([{ startLine: 1, endLine: 2, content: "a\nb" }]);
    expect(chunkLines("")).toHaveLength(1);
  });

  it("indexes identifiers whole and split into words", () => {
    expect(identifierWords("getUserById")).toEqual(["get", "user", "by", "id"]);
    expect(identifierWords("HTTPServerError")).toEqual(["http", "server", "error"]);
    const text = chunkSearchText("src/user_cache.ts", "function getUserById() {}");
    expect(text).toContain("getuserbyid");
    expect(text).toContain("cache");
    expect(text.split(" ")).toContain("user");
  });
});

describe("understanding the issue", () => {
  it("finds file paths and line numbers from stack traces and links", () => {
    const mentions = extractPathMentions(
      [
        "at getUser (src/users/cache.ts:30:5)",
        'File "app/models/user.py", line 88, in save',
        "see https://github.com/acme/app/blob/main/lib/db.go#L12",
        "Running Node.js 24.1.0 on example.com",
      ].join("\n"),
    );
    expect(mentions).toEqual(
      expect.arrayContaining([
        { path: "src/users/cache.ts", line: 30 },
        { path: "app/models/user.py", line: 88 },
        { path: "lib/db.go", line: 12 },
      ]),
    );
    expect(mentions.some((m) => m.path.includes("example.com"))).toBe(false);
  });

  it("extracts identifiers, issue references and SHAs", () => {
    expect(
      extractIdentifiers("Calling `updateUser()` throws TypeError in user_cache"),
    ).toEqual(expect.arrayContaining(["updateUser", "TypeError", "user_cache"]));
    expect(extractIssueRefs("dup of #12, see #42 (this one)", 42)).toEqual([12]);
    expect(extractShaMentions("broke in 1a2b3c4d, version 1234567 is fine")).toEqual([
      "1a2b3c4d",
    ]);
  });

  it("builds search terms from triage output and the issue", () => {
    const query = buildInvestigationQuery({
      number: 5,
      title: "Profile name stale after updateUser",
      body: "TypeError: x is undefined\n at src/a.ts:3",
      comments: ["Also happens in getProfile"],
      triage: {
        summary: "Stale cache",
        symptoms: ["old name"],
        components: ["UserCache"],
        errorMessages: null,
      },
    });
    expect(query.errorMessages).toContain("TypeError: x is undefined");
    expect(query.identifiers).toEqual(
      expect.arrayContaining(["updateUser", "getProfile"]),
    );
    expect(codeSearchTerms(query)).toEqual(
      expect.arrayContaining(["updateuser", "update", "user", "cache"]),
    );
  });
});

describe("history ranking", () => {
  const query = buildInvestigationQuery({
    number: 42,
    title: "Stale profile cache",
    body: "The user cache keeps old profile data",
    comments: [],
    triage: null,
  });
  const commit = (sha: string, message: string) => ({
    sha,
    message,
    author: "dev",
    date: "2026-12-01T00:00:00Z",
    htmlUrl: `https://github.com/acme/app/commit/${sha}`,
  });

  it("scores explicit links above keyword overlap and explains why", () => {
    const signals = {
      query,
      timelineCommits: new Map([["aaaaaaa1", "referenced"]]),
      resolvedCommits: new Map<string, number>(),
      pathCommits: new Map([["bbbbbbb2", ["src/users/cache.ts"]]]),
      relatedNumbers: new Set<number>(),
    };
    const linked = scoreCommit(commit("aaaaaaa1", "chore"), signals);
    const path = scoreCommit(commit("bbbbbbb2", "refactor"), signals);
    const words = scoreCommit(commit("ccccccc3", "tweak profile cache"), signals);
    const fixes = scoreCommit(commit("ddddddd4", "Fix #42"), signals);
    expect(linked.score).toBeGreaterThan(path.score);
    expect(fixes.reasons).toContain("message references #42");
    expect(path.reasons[0]).toMatch(/changed src\/users\/cache.ts/);
    expect(words.score).toBeGreaterThan(0);
    expect(closesNumbers("Fixes #42 and resolves #7")).toEqual(new Set([42, 7]));
  });

  it("parses timeline events into commit and pull request references", () => {
    expect(
      timelineRefs([
        { event: "referenced", commit_id: "abc123" },
        { event: "closed", commit_id: "def456" },
        { event: "cross-referenced", source: { issue: { number: 7, pull_request: {} } } },
        { event: "cross-referenced", source: { issue: { number: 8 } } },
        { event: "labeled" },
      ]),
    ).toEqual([
      { kind: "commit", sha: "abc123", event: "referenced" },
      { kind: "commit", sha: "def456", event: "closed" },
      { kind: "pull_request", number: 7, event: "cross-referenced" },
    ]);
  });

  function fakeSource(overrides: Partial<HistorySource> = {}): HistorySource {
    return {
      listIssueComments: async () => [],
      listTimeline: async (n) =>
        n === 17 ? [{ kind: "pull_request", number: 18, event: "cross-referenced" }] : [],
      listCommits: async ({ path }) =>
        path
          ? [commit("eeeeeee5", "refactor cache")]
          : [commit("fffffff6", "unrelated docs")],
      getCommit: async (sha) => ({ ...commit(sha, "refactor cache"), files: [] }),
      listPullRequests: async () => [
        {
          number: 18,
          title: "Invalidate avatar cache",
          body: "Fixes #17",
          state: "closed",
          mergedAt: "2026-11-01T00:00:00Z",
          author: "dev",
          updatedAt: null,
          htmlUrl: "u",
        },
        {
          number: 19,
          title: "Docs",
          body: "",
          state: "open",
          mergedAt: null,
          author: "dev",
          updatedAt: null,
          htmlUrl: "u",
        },
      ],
      getPullRequest: async () => {
        throw new GitHubApiError(404, "Not Found", null);
      },
      listPullRequestFiles: async (n) =>
        n === 18 ? ["src/users/cache.ts"] : ["README.md"],
      ...overrides,
    };
  }

  it("keeps matching commits and PRs, drops unrelated ones", async () => {
    const result = await gatherHistory(fakeSource(), query, {
      relevantPaths: ["src/users/cache.ts"],
      resolvedIssueNumbers: [17],
      relatedNumbers: [17],
    });
    expect(result.commits.map((c) => c.commit.sha)).toEqual(["eeeeeee5"]);
    expect(result.pullRequests.map((p) => p.pullRequest.number)).toEqual([18]);
    expect(result.pullRequests[0]!.reasons).toEqual(
      expect.arrayContaining([
        "linked from resolved issue #17",
        "changed src/users/cache.ts",
      ]),
    );
    expect(result.notes).toEqual([]);
  });

  it("notes GitHub errors as limitations but lets rate limits through", async () => {
    const failing = await gatherHistory(
      fakeSource({
        listPullRequests: async () => {
          throw new GitHubApiError(403, "Forbidden", null);
        },
      }),
      query,
      { relevantPaths: [], resolvedIssueNumbers: [], relatedNumbers: [] },
    );
    expect(failing.notes).toEqual([
      "Recent pull requests could not be read from GitHub (HTTP 403).",
    ]);
    const limited = new GitHubRateLimitError({
      kind: "primary",
      retryAfterSeconds: 60,
      resetAt: new Date(),
      rateLimit: null,
    });
    await expect(
      gatherHistory(
        fakeSource({
          listCommits: async () => {
            throw limited;
          },
        }),
        query,
        {
          relevantPaths: [],
          resolvedIssueNumbers: [],
          relatedNumbers: [],
        },
      ),
    ).rejects.toBe(limited);
  });
});

describe("driveInvestigation", () => {
  it("runs steps in order, repeats on continue and sleeps on waiting", async () => {
    const calls: string[] = [];
    let prepared = 0;
    let waited = false;
    const result = await driveInvestigation({
      start: async () => (calls.push("start"), { state: "done" }),
      prepare: async () => (
        calls.push("prepare"),
        ++prepared < 3 ? { state: "continue" } : { state: "done" }
      ),
      gather: async () => {
        calls.push("gather");
        if (!waited) {
          waited = true;
          return {
            state: "waiting",
            until: "2026-12-19T08:00:00Z",
            reason: "rate_limited",
          };
        }
        return { state: "done" };
      },
      analyze: async () => (calls.push("analyze"), { state: "done" }),
      sleepUntil: async (until) => void calls.push(`sleep ${until}`),
    });
    expect(result).toBe("completed");
    expect(calls).toEqual([
      "start",
      "prepare",
      "prepare",
      "prepare",
      "gather",
      "sleep 2026-12-19T08:00:00Z",
      "gather",
      "analyze",
    ]);
  });

  it("stops when a step reports it was superseded", async () => {
    const result = await driveInvestigation({
      start: async () => ({ state: "stopped", reason: "superseded" }),
      prepare: async () => {
        throw new Error("not reached");
      },
      gather: async () => ({ state: "done" }),
      analyze: async () => ({ state: "done" }),
      sleepUntil: async () => {},
    });
    expect(result).toBe("superseded");
  });
});
