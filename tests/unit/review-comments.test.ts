import { describe, expect, it } from "vitest";

import type { InvestigationReport } from "@/server/db/schema";
import { createGitHubClient } from "@/server/github-api/client";
import { GitHubApiError, GitHubRateLimitError } from "@/server/github-api/errors";
import {
  composeDuplicateComment,
  composeInvestigationComment,
  composeMissingInformationComment,
  evidenceReference,
  markerLine,
  MAX_COMMENT_LENGTH,
  normalizeBody,
  sanitizeGenerated,
  withMarker,
  type EvidenceLink,
} from "@/server/review/compose";
import {
  classifyPublishError,
  createGitHubCommentPublisher,
} from "@/server/review/github-comments";

describe("sanitizeGenerated", () => {
  it("puts @mentions and team mentions in code spans so a draft notifies nobody", () => {
    expect(sanitizeGenerated("Ask @octocat and @octo-org/core, cc:@a")).toBe(
      "Ask `@octocat` and `@octo-org/core`, cc:`@a`",
    );
  });

  it("leaves e-mail addresses, code spans and paths alone", () => {
    expect(
      sanitizeGenerated("Write to dev@example.com about `@decorator` in src/@types/x.ts"),
    ).toBe("Write to dev@example.com about `@decorator` in src/@types/x.ts");
  });

  it("removes HTML comments, including an unterminated one, so text cannot hide markers", () => {
    expect(sanitizeGenerated("a <!-- repolens:comment fake --> b <!-- rest")).toBe(
      "a  b",
    );
  });

  it("caps length", () => {
    expect(sanitizeGenerated("x".repeat(50), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

const evidence: EvidenceLink[] = [
  {
    evidenceKey: "FILE-src/a.ts#L1-L40",
    kind: "code",
    url: "https://github.com/o/r/blob/abc/src/a.ts#L1-L40",
    path: "src/a.ts",
    startLine: 1,
    endLine: 40,
    commitSha: null,
    number: null,
  },
  {
    evidenceKey: "COMMIT-1a2b3c4d5e6f",
    kind: "commit",
    url: "https://github.com/o/r/commit/1a2b3c4d5e6f7a8b",
    path: null,
    startLine: null,
    endLine: null,
    commitSha: "1a2b3c4d5e6f7a8b",
    number: null,
  },
  {
    evidenceKey: "PR-45",
    kind: "pull_request",
    url: "https://github.com/o/r/pull/45",
    path: null,
    startLine: null,
    endLine: null,
    commitSha: null,
    number: 45,
  },
];
const byKey = new Map(evidence.map((e) => [e.evidenceKey, e]));

describe("evidenceReference", () => {
  it("links code, commits and pull requests from the stored evidence", () => {
    expect(evidenceReference("FILE-src/a.ts#L1-L40", byKey)).toBe(
      "[`src/a.ts` L1-L40](https://github.com/o/r/blob/abc/src/a.ts#L1-L40)",
    );
    expect(evidenceReference("COMMIT-1a2b3c4d5e6f", byKey)).toBe(
      "[1a2b3c4](https://github.com/o/r/commit/1a2b3c4d5e6f7a8b)",
    );
    expect(evidenceReference("PR-45", byKey)).toBe("#45");
  });

  it("maps a narrower range inside a shown excerpt, and drops unknown IDs", () => {
    expect(evidenceReference("FILE-src/a.ts#L10-L12", byKey)).toBe(
      "[`src/a.ts` L10-L12](https://github.com/o/r/blob/abc/src/a.ts#L10-L12)",
    );
    expect(evidenceReference("FILE-src/a.ts#L30-L60", byKey)).toBeNull();
    expect(evidenceReference("FILE-src/b.ts#L1-L2", byKey)).toBeNull();
    expect(evidenceReference("ISSUE-99", byKey)).toBeNull();
  });
});

function report(overrides: Partial<InvestigationReport> = {}): InvestigationReport {
  return {
    problemSummary: "The cache is stale.",
    evidenceSufficiency: "sufficient",
    sufficiencyNote: "",
    components: [],
    facts: [],
    hypotheses: [],
    relevantFiles: [],
    relatedIssues: [],
    relatedChanges: [],
    nextSteps: [],
    confidence: "high",
    modelConfidence: "high",
    limitations: [],
    ...overrides,
  };
}

describe("composeInvestigationComment", () => {
  it("keeps only supported hypotheses, at most three, and says causes are unconfirmed", () => {
    const hypothesis = (title: string, supported: boolean) => ({
      title,
      explanation: `Because ${title}.`,
      likelihood: "medium" as const,
      supportingEvidenceIds: supported
        ? ["FILE-src/a.ts#L1-L40", "PR-45", "BOGUS-1"]
        : [],
      contradictingEvidenceIds: [],
      verification: "",
      supported,
    });
    const body = composeInvestigationComment(
      report({
        hypotheses: [
          hypothesis("one", true),
          hypothesis("two", false),
          hypothesis("three", true),
          hypothesis("four", true),
          hypothesis("five", true),
        ],
      }),
      evidence,
    );
    expect(body).toContain("**Possible causes (not confirmed)**");
    expect(body).toContain(
      "1. **one** (medium likelihood): Because one. Evidence: [`src/a.ts` L1-L40]",
    );
    expect(body).toContain(", #45.");
    expect(body).not.toContain("BOGUS");
    expect(body).not.toContain("**two**");
    expect(body).not.toContain("**five**");
    expect(body).toContain("Evidence: sufficient · Confidence: high");
    expect(body).toMatch(/<sub>Drafted by RepoLens.*not confirmed\.<\/sub>$/);
  });

  it("says when no cause is supported, and lists files, related items and next steps", () => {
    const body = composeInvestigationComment(
      report({
        relevantFiles: [
          {
            evidenceId: "FILE-src/a.ts#L1-L40",
            path: "src/a.ts",
            startLine: 3,
            endLine: 4,
            reason: "reads @team",
          },
        ],
        relatedIssues: [
          {
            evidenceId: "ISSUE-7",
            number: 7,
            relationship: "previous_fix",
            explanation: "",
          },
        ],
        relatedChanges: [
          {
            evidenceId: "COMMIT-1a2b3c4d5e6f",
            kind: "commit",
            ref: "1a2b3c4d5e6f7a8b",
            relationship: "possible_cause",
            explanation: "Added the cache",
          },
        ],
        nextSteps: [{ step: "Clear the cache.", rationale: "", evidenceIds: [] }],
      }),
      evidence,
    );
    expect(body).toContain("No cause could be supported by the evidence yet.");
    expect(body).toContain(
      "- [`src/a.ts` L3-L4](https://github.com/o/r/blob/abc/src/a.ts#L3-L4): reads `@team`",
    );
    expect(body).toContain("- #7 (earlier fix)");
    expect(body).toContain(
      "- [1a2b3c4](https://github.com/o/r/commit/1a2b3c4d5e6f7a8b) (possible cause): Added the cache",
    );
    expect(body).toContain("1. Clear the cache.");
  });

  it("never exceeds GitHub's limit", () => {
    const body = composeInvestigationComment(
      report({ problemSummary: "x".repeat(200_000) }),
      evidence,
    );
    expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_LENGTH);
  });
});

describe("other drafts", () => {
  it("asks for missing information without duplicates or mentions", () => {
    const body = composeMissingInformationComment(["Browser", "Browser", "Logs for @me"]);
    expect(body).toContain("- Browser\n- Logs for `@me`\n");
    expect(body.match(/- Browser/g)).toHaveLength(1);
  });

  it("names the duplicate and invites a correction", () => {
    const body = composeDuplicateComment({
      number: 12,
      title: "Upload fails @ 10MB for @alice",
      state: "closed",
      explanation: "Same error.",
    });
    expect(
      body.startsWith(
        "This looks like a duplicate of #12 (closed): Upload fails @ 10MB for `@alice`",
      ),
    ).toBe(true);
    expect(body).toContain("If this is a different problem");
  });

  it("adds the hidden marker on its own line and normalises line endings", () => {
    expect(withMarker("Hi\n\n", "abc")).toBe("Hi\n\n<!-- repolens:comment abc -->");
    expect(markerLine("abc")).toBe("<!-- repolens:comment abc -->");
    expect(normalizeBody("  a\r\nb\r  ")).toBe("a\nb");
  });
});

describe("classifyPublishError", () => {
  const now = new Date("2026-12-20T10:00:00Z");

  it("treats rate limits and 4xx answers as not posted", () => {
    const limit = classifyPublishError(
      new GitHubRateLimitError({
        kind: "secondary",
        retryAfterSeconds: 60,
        resetAt: now,
        rateLimit: null,
      }),
      now,
    );
    expect(limit).toMatchObject({ code: "rate_limited", mayHavePosted: false });
    expect(limit.retryAfter).toEqual(new Date(now.getTime() + 60_000));
    expect(classifyPublishError(new GitHubApiError(403, "x", "r"), now)).toMatchObject({
      code: "permission_denied",
      mayHavePosted: false,
      status: 403,
      requestId: "r",
    });
    expect(classifyPublishError(new GitHubApiError(410, "x", null), now).code).toBe(
      "not_found",
    );
    expect(classifyPublishError(new GitHubApiError(422, "x", null), now).code).toBe(
      "rejected_by_github",
    );
  });

  it("treats 5xx, timeouts and network errors as an unknown outcome", () => {
    expect(classifyPublishError(new GitHubApiError(502, "x", null), now)).toMatchObject({
      code: "outcome_unknown",
      mayHavePosted: true,
    });
    expect(classifyPublishError(new Error("ETIMEDOUT"), now)).toMatchObject({
      code: "outcome_unknown",
      mayHavePosted: true,
    });
  });

  it("never puts GitHub's response text in the message", () => {
    const failure = classifyPublishError(
      new GitHubApiError(403, "secret body", null),
      now,
    );
    expect(failure.message).not.toContain("secret body");
  });
});

describe("GitHub comment publisher over HTTP", () => {
  function fakeGitHub(respond: (method: string, url: URL, body: unknown) => Response) {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : String(input));
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      const raw = init?.body ? String(init.body) : null;
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ method, path: url.pathname + url.search, body });
      return respond(method, url, body);
    };
    const client = createGitHubClient({ auth: "test-token", fetch: fetchImpl });
    return { publisher: createGitHubCommentPublisher(client, 4242), requests };
  }
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("posts by repository ID and returns the comment", async () => {
    const { publisher, requests } = fakeGitHub(() =>
      json(201, { id: 99, html_url: "https://github.com/o/r/issues/3#issuecomment-99" }),
    );
    await expect(publisher.createComment(3, "Hello")).resolves.toEqual({
      id: 99,
      htmlUrl: "https://github.com/o/r/issues/3#issuecomment-99",
    });
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/repositories/4242/issues/3/comments",
        body: { body: "Hello" },
      },
    ]);
  });

  it("sends a failed POST once: no automatic retry that could post twice", async () => {
    const { publisher, requests } = fakeGitHub(() =>
      json(502, { message: "Bad gateway" }),
    );
    const error = await publisher.createComment(3, "Hello").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    expect((error as GitHubApiError).status).toBe(502);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("finds an earlier attempt by its marker across pages", async () => {
    const marker = markerLine("feedface");
    const { publisher, requests } = fakeGitHub((_method, url) => {
      const page = Number(url.searchParams.get("page"));
      if (page === 1) {
        return json(
          200,
          Array.from({ length: 100 }, (_, i) => ({
            id: i,
            body: "other",
            html_url: `u${i}`,
          })),
        );
      }
      return json(200, [{ id: 555, body: `text\n\n${marker}`, html_url: "found" }]);
    });
    const since = new Date("2026-12-20T09:55:00Z");
    await expect(publisher.findComment(3, marker, since)).resolves.toEqual({
      id: 555,
      htmlUrl: "found",
    });
    expect(requests.map((r) => r.path)).toEqual([
      `/repositories/4242/issues/3/comments?since=${encodeURIComponent(since.toISOString())}&per_page=100&page=1`,
      `/repositories/4242/issues/3/comments?since=${encodeURIComponent(since.toISOString())}&per_page=100&page=2`,
    ]);
  });

  it("answers null when the marker is not there", async () => {
    const { publisher } = fakeGitHub(() =>
      json(200, [{ id: 1, body: "x", html_url: "u" }]),
    );
    await expect(
      publisher.findComment(3, markerLine("nope"), new Date()),
    ).resolves.toBeNull();
  });
});
