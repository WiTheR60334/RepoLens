import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { AiConfig } from "@/server/ai/config";
import { createAiGateway } from "@/server/ai/gateway";
import * as schema from "@/server/db/schema";
import {
  aiFeedback,
  auditLog,
  commentProposals,
  duplicateSuggestions,
  githubInstallations,
  investigationEvidence,
  investigations,
  issueTriageRuns,
  reanalysisRequests,
  repositories,
  userInstallations,
  users,
  type InvestigationReport,
} from "@/server/db/schema";
import { GitHubApiError, GitHubRateLimitError } from "@/server/github-api/errors";
import { getInsights } from "@/server/insights/queries";
import {
  approveCommentProposal,
  draftCommentProposal,
  editCommentProposal,
  PUBLISH_STALE_AFTER_MS,
  rejectCommentProposal,
  type CommentServiceDeps,
} from "@/server/review/comments";
import { markerLine, sha256 } from "@/server/review/compose";
import { submitFeedback } from "@/server/review/feedback";
import type { CommentPublisher } from "@/server/review/github-comments";
import { getIssueReview, getReviewQueue } from "@/server/review/queries";
import { requestReanalysis } from "@/server/review/reanalysis";
import { reviewDuplicateSuggestion } from "@/server/triage/reviews";
import {
  githubIssueSchema,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";

import { createScriptedProvider } from "../helpers/scripted-provider";
import { silentLogger } from "../helpers/webhook-request";

/*
 * Stage 7: approval and rejection workflows against real Postgres, with a
 * fake GitHub comment publisher. Nothing here talks to GitHub.
 */

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set.");

const pool = new Pool({ connectionString: url, max: 8 });
const db = drizzle({ client: pool, schema });

beforeAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await pool.end();
});

const MAINTAINER = "maintainer";
const OTHER = "co-maintainer";
const STRANGER = "stranger";
const SHA = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

let repositoryId: number;
let installationRowId: number;
let issueId: number;
let originalIssueId: number;
let triageRunId: number;
let suggestionId: number;
let investigationId: number;

// ------------------------------------------------------------ fake GitHub

type Step =
  | "ok"
  | { error: unknown }
  /** GitHub stores the comment, then the connection drops. */
  | "post_then_fail";

function fakeGitHub() {
  const comments: { id: number; issueNumber: number; body: string }[] = [];
  const createScript: Step[] = [];
  const findScript: ({ error: unknown } | "ok")[] = [];
  const calls = { opened: 0, create: 0, find: 0 };
  let nextId = 5_000;
  const publisher: CommentPublisher = {
    async createComment(issueNumber, body) {
      calls.create++;
      const step = createScript.shift() ?? "ok";
      if (typeof step === "object") throw step.error;
      const comment = { id: nextId++, issueNumber, body };
      comments.push(comment);
      if (step === "post_then_fail")
        throw new GitHubApiError(502, "Bad gateway", "req-1");
      return {
        id: comment.id,
        htmlUrl: `https://github.com/octo-org/widgets/issues/${issueNumber}#issuecomment-${comment.id}`,
      };
    },
    async findComment(issueNumber, marker) {
      calls.find++;
      const step = findScript.shift() ?? "ok";
      if (step !== "ok") throw step.error;
      const found = comments.find(
        (c) => c.issueNumber === issueNumber && c.body.includes(marker),
      );
      return found
        ? {
            id: found.id,
            htmlUrl: `https://github.com/octo-org/widgets/issues/${issueNumber}#issuecomment-${found.id}`,
          }
        : null;
    },
  };
  return { publisher, comments, createScript, findScript, calls };
}

let github: ReturnType<typeof fakeGitHub>;
let tokenError: unknown = null;
let clock: Date;

function deps(): CommentServiceDeps {
  return {
    db,
    logger: silentLogger().logger,
    now: () => clock,
    openPublisher: async (target) => {
      github.calls.opened++;
      expect(target).toEqual({ githubRepoId: 4242, githubInstallationId: 9001 });
      if (tokenError) throw tokenError;
      return github.publisher;
    },
  };
}

// --------------------------------------------------------------- fixtures

let nextGithubIssueId = 1;
async function seedIssue(number: number, title: string, body: string) {
  const { issue } = await upsertIssue(
    db,
    issueSnapshotFromGitHub(
      repositoryId,
      githubIssueSchema.parse({
        id: nextGithubIssueId++,
        number,
        title,
        body,
        state: "open",
        state_reason: null,
        labels: [],
        user: { login: "reporter" },
        html_url: `https://github.com/octo-org/widgets/issues/${number}`,
        comments: 0,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        closed_at: null,
      }),
    ),
  );
  return issue;
}

const REPORT: InvestigationReport = {
  problemSummary:
    "Saving a profile returns 200 but the old name is shown. Ping @octocat.",
  evidenceSufficiency: "partial",
  sufficiencyNote: "",
  components: [],
  facts: [],
  hypotheses: [
    {
      title: "Stale user cache",
      explanation: "getUser reads the cache that updateUser never clears.",
      likelihood: "high",
      supportingEvidenceIds: [
        "FILE-src/users/cache.ts#L12-L14",
        `COMMIT-${SHA.slice(0, 12)}`,
      ],
      contradictingEvidenceIds: [],
      verification: "Clear the cache after updateUser.",
      supported: true,
      support: "repository",
      verified: true,
    },
    {
      title: "Unsupported guess",
      explanation: "Something else entirely.",
      likelihood: "low",
      supportingEvidenceIds: [],
      contradictingEvidenceIds: [],
      verification: "",
      supported: false,
    },
  ],
  relevantFiles: [
    {
      evidenceId: "FILE-src/users/cache.ts#L1-L40",
      path: "src/users/cache.ts",
      startLine: 12,
      endLine: 14,
      reason: "Cache lookup",
    },
  ],
  relatedIssues: [],
  relatedChanges: [],
  nextSteps: [
    {
      step: "Add a test that updates then reads a user.",
      rationale: "",
      evidenceIds: [],
    },
  ],
  confidence: "medium",
  modelConfidence: "high",
  limitations: [],
};

beforeEach(async () => {
  await pool.query(
    "TRUNCATE comment_proposals, ai_feedback, reanalysis_requests, investigation_evidence, investigations, ai_calls, ai_response_cache, duplicate_reviews, duplicate_suggestions, issue_triage_runs, issues, audit_log, user_installations, repositories, github_installations, users RESTART IDENTITY CASCADE",
  );
  github = fakeGitHub();
  tokenError = null;
  clock = new Date("2026-12-20T10:00:00Z");

  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 9001,
      accountId: 77,
      accountLogin: "octo-org",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  installationRowId = installation!.id;
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: 4242,
      installationId: installationRowId,
      ownerLogin: "octo-org",
      name: "widgets",
      fullName: "octo-org/widgets",
      visibility: "public",
      defaultBranch: "main",
      htmlUrl: "https://github.com/octo-org/widgets",
      selectedAt: new Date(),
    })
    .returning();
  repositoryId = repo!.id;
  for (const id of [MAINTAINER, OTHER, STRANGER]) {
    await db
      .insert(users)
      .values({ id, name: `Name of ${id}`, email: `${id}@example.test` });
  }
  for (const id of [MAINTAINER, OTHER]) {
    await db
      .insert(userInstallations)
      .values({ userId: id, installationId: installationRowId });
  }

  const original = await seedIssue(1, "Profile name not saved", "Old name after save.");
  const issue = await seedIssue(
    3,
    "Name change does not stick",
    "Save shows the old name.",
  );
  originalIssueId = original.id;
  issueId = issue.id;

  const [run] = await db
    .insert(issueTriageRuns)
    .values({
      repositoryId,
      issueId,
      trigger: "opened",
      status: "completed",
      phase: "done",
      pipelineVersion: "test-pipeline",
      inputSha256: issue.contentSha256,
      category: "bug",
      summary: "Profile name does not persist",
      components: ["users"],
      suggestedPriority: "medium",
      missingInformation: ["Browser and version", "Steps to reproduce, @octocat"],
      classificationModel: "test-classify",
      classificationPromptVersion: "classify-v1",
      duplicateStatus: "likely_duplicate",
      finishedAt: new Date(),
    })
    .returning();
  triageRunId = run!.id;
  const [suggestion] = await db
    .insert(duplicateSuggestions)
    .values({
      triageRunId,
      issueId,
      candidateIssueId: originalIssueId,
      rank: 1,
      verdict: "duplicate",
      confidence: "high",
      explanation: "Both report the old name after saving.",
      retrieval: {
        vectorRank: 1,
        vectorSimilarity: 0.9,
        keywordRank: 1,
        errorMessageMatch: false,
        sharedLabels: [],
        sharedComponents: [],
        fusedScore: 0.03,
      } as never,
    })
    .returning();
  suggestionId = suggestion!.id;

  const [investigation] = await db
    .insert(investigations)
    .values({
      repositoryId,
      issueId,
      trigger: "manual",
      status: "completed",
      phase: "done",
      pipelineVersion: "investigate-v2",
      inputSha256: issue.contentSha256,
      model: "test-investigation",
      promptVersion: "investigate-v2",
      report: REPORT,
      confidence: "medium",
      evidenceSufficiency: "partial",
      finishedAt: new Date(),
    })
    .returning();
  investigationId = investigation!.id;
  await db.insert(investigationEvidence).values([
    {
      investigationId,
      evidenceKey: "FILE-src/users/cache.ts#L1-L40",
      kind: "code",
      rank: 1,
      title: "src/users/cache.ts",
      url: `https://github.com/octo-org/widgets/blob/${SHA}/src/users/cache.ts#L1-L40`,
      path: "src/users/cache.ts",
      startLine: 1,
      endLine: 40,
      excerpt: "export function getUser() {}",
      contentSha256: "x",
      signals: { reasons: ["path"], score: 1 },
    },
    {
      investigationId,
      evidenceKey: `COMMIT-${SHA.slice(0, 12)}`,
      kind: "commit",
      rank: 2,
      title: "Add user cache",
      url: `https://github.com/octo-org/widgets/commit/${SHA}`,
      commitSha: SHA,
      excerpt: "Add user cache",
      contentSha256: "y",
      signals: { reasons: ["history"], score: 1 },
    },
  ]);
});

const auditActions = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((row) => row.action);

async function draft(
  kind: "investigation_summary" | "missing_information" = "investigation_summary",
) {
  const result = await draftCommentProposal(db, {
    userId: MAINTAINER,
    issueId,
    kind,
    sourceId: kind === "investigation_summary" ? investigationId : triageRunId,
  });
  if (result.outcome !== "drafted" && result.outcome !== "exists") {
    throw new Error(`draft failed: ${result.outcome}`);
  }
  return result.proposal;
}

async function load(id: number) {
  const [row] = await db
    .select()
    .from(commentProposals)
    .where(eq(commentProposals.id, id));
  return row!;
}

// ------------------------------------------------------------------ tests

describe("proposed comments are never posted automatically", () => {
  it("drafting builds the text from the validated report and contacts nothing", async () => {
    const proposal = await draft();
    expect(proposal.status).toBe("pending");
    expect(proposal.createdByUserId).toBe(MAINTAINER);
    expect(proposal.body).toBe(proposal.generatedBody);
    expect(proposal.bodySha256).toBe(sha256(proposal.body));
    expect(proposal.body).toContain("Saving a profile returns 200");
    // Mentions from model text are neutralised; unsupported hypotheses are left out.
    expect(proposal.body).toContain("`@octocat`");
    expect(proposal.body).not.toMatch(/(^|[^`])@octocat/);
    expect(proposal.body).toContain("Stale user cache");
    expect(proposal.body).not.toContain("Unsupported guess");
    expect(proposal.body).toContain(
      `[\`src/users/cache.ts\` L12-L14](https://github.com/octo-org/widgets/blob/${SHA}/src/users/cache.ts#L12-L14)`,
    );
    expect(proposal.body).toContain(
      `[1a2b3c4](https://github.com/octo-org/widgets/commit/${SHA})`,
    );
    expect(proposal.body).not.toContain(proposal.marker);
    expect(github.calls).toEqual({ opened: 0, create: 0, find: 0 });
    expect(await auditActions()).toEqual(["comment.drafted"]);
  });

  it("drafting the same source again returns the open proposal instead of a second one", async () => {
    const first = await draft();
    const again = await draftCommentProposal(db, {
      userId: OTHER,
      issueId,
      kind: "investigation_summary",
      sourceId: investigationId,
    });
    expect(again).toMatchObject({ outcome: "exists", proposal: { id: first.id } });
    expect(await db.select().from(commentProposals)).toHaveLength(1);
  });

  it("concurrent drafts of one source create one proposal", async () => {
    const results = await Promise.all(
      [MAINTAINER, OTHER, MAINTAINER].map((userId) =>
        draftCommentProposal(db, {
          userId,
          issueId,
          kind: "missing_information",
          sourceId: triageRunId,
        }),
      ),
    );
    expect(results.filter((r) => r.outcome === "drafted")).toHaveLength(1);
    expect(await db.select().from(commentProposals)).toHaveLength(1);
  });

  it("a duplicate notice can only be drafted after a person confirmed the duplicate", async () => {
    const before = await draftCommentProposal(db, {
      userId: MAINTAINER,
      issueId,
      kind: "duplicate_notice",
      sourceId: suggestionId,
    });
    expect(before.outcome).toBe("not_available");
    await reviewDuplicateSuggestion(db, {
      userId: MAINTAINER,
      suggestionId,
      action: "confirmed",
    });
    const after = await draftCommentProposal(db, {
      userId: MAINTAINER,
      issueId,
      kind: "duplicate_notice",
      sourceId: suggestionId,
    });
    expect(after.outcome).toBe("drafted");
    if (after.outcome !== "drafted") return;
    expect(after.proposal.body).toContain("This looks like a duplicate of #1");
    expect(after.proposal.duplicateReviewId).not.toBeNull();
  });

  it("someone who does not manage the repository cannot draft, edit, approve or reject", async () => {
    const stranger = await draftCommentProposal(db, {
      userId: STRANGER,
      issueId,
      kind: "investigation_summary",
      sourceId: investigationId,
    });
    expect(stranger.outcome).toBe("not_found");
    const proposal = await draft();
    expect(
      await approveCommentProposal(deps(), {
        userId: STRANGER,
        proposalId: proposal.id,
        expectedSha256: proposal.bodySha256,
      }),
    ).toEqual({ outcome: "not_found" });
    expect(
      await rejectCommentProposal(db, { userId: STRANGER, proposalId: proposal.id }),
    ).toBe("not_found");
    expect(
      await editCommentProposal(db, {
        userId: STRANGER,
        proposalId: proposal.id,
        body: "hijacked",
        expectedSha256: proposal.bodySha256,
      }),
    ).toBe("not_found");
    expect((await load(proposal.id)).status).toBe("pending");
    expect(github.calls.create).toBe(0);
  });
});

describe("approval workflow", () => {
  it("posts exactly the approved text once, with the marker, and records who and when", async () => {
    const proposal = await draft();
    const result = await approveCommentProposal(deps(), {
      userId: OTHER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
      body: proposal.body,
    });
    expect(result.outcome).toBe("published");
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]!.issueNumber).toBe(3);
    expect(github.comments[0]!.body).toBe(
      `${proposal.body}\n\n${markerLine(proposal.marker)}`,
    );

    const row = await load(proposal.id);
    expect(row).toMatchObject({
      status: "published",
      approvedByUserId: OTHER,
      approvedAt: clock,
      publishedAt: clock,
      attempts: 1,
      githubCommentId: 5_000,
      errorCode: null,
    });
    expect(row.githubCommentUrl).toContain("#issuecomment-5000");

    const entries = await db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(entries.map((e) => [e.action, e.actor])).toEqual([
      ["comment.drafted", `user:${MAINTAINER}`],
      ["comment.approved", `user:${OTHER}`],
      ["comment.published", `user:${OTHER}`],
    ]);
    expect(entries[1]!.metadata).toMatchObject({
      proposalId: proposal.id,
      attempt: 1,
      bodySha256: proposal.bodySha256,
    });
    expect(entries[2]!.metadata).toMatchObject({
      githubCommentId: 5_000,
      foundExisting: false,
    });
    expect(
      entries.every((e) => e.targetType === "issue" && e.targetId === String(issueId)),
    ).toBe(true);
  });

  it("a second approval of a posted comment posts nothing", async () => {
    const proposal = await draft();
    const input = {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    };
    await approveCommentProposal(deps(), input);
    const again = await approveCommentProposal(deps(), input);
    expect(again.outcome).toBe("already_published");
    expect(github.calls.create).toBe(1);
    expect(github.calls.opened).toBe(1);
  });

  it("concurrent approvals (double click, two tabs) post once", async () => {
    const proposal = await draft();
    const input = {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    };
    const results = await Promise.all([
      approveCommentProposal(deps(), input),
      approveCommentProposal(deps(), input),
      approveCommentProposal(deps(), { ...input, userId: OTHER }),
    ]);
    expect(results.filter((r) => r.outcome === "published")).toHaveLength(1);
    expect(
      results.every((r) =>
        ["published", "already_publishing", "already_published"].includes(r.outcome),
      ),
    ).toBe(true);
    expect(github.comments).toHaveLength(1);
    expect((await auditActions()).filter((a) => a === "comment.approved")).toHaveLength(
      1,
    );
  });

  it("refuses an approval of text that changed since the page was loaded", async () => {
    const proposal = await draft();
    const seen = proposal.bodySha256;
    expect(
      await editCommentProposal(db, {
        userId: OTHER,
        proposalId: proposal.id,
        body: "Edited by someone else.",
        expectedSha256: seen,
      }),
    ).toBe("edited");
    const result = await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: seen,
      body: proposal.body,
    });
    expect(result.outcome).toBe("comment_changed");
    expect(github.calls).toEqual({ opened: 0, create: 0, find: 0 });
    expect((await load(proposal.id)).status).toBe("pending");
  });

  it("posts the person's edited text, and keeps the generated text for the record", async () => {
    const proposal = await draft("missing_information");
    const edited = "Thanks! Which browser are you using?\r\n";
    const result = await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
      body: edited,
    });
    expect(result.outcome).toBe("published");
    const row = await load(proposal.id);
    expect(row.body).toBe("Thanks! Which browser are you using?");
    expect(row.generatedBody).toBe(proposal.generatedBody);
    expect(row.editedByUserId).toBe(MAINTAINER);
    expect(
      github.comments[0]!.body.startsWith("Thanks! Which browser are you using?\n\n<!--"),
    ).toBe(true);
    expect(await auditActions()).toEqual([
      "comment.drafted",
      "comment.edited",
      "comment.approved",
      "comment.published",
    ]);
  });

  it("does not post the same text twice on one issue", async () => {
    const first = await draft("missing_information");
    const second = await draft("investigation_summary");
    await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: first.id,
      expectedSha256: first.bodySha256,
    });
    const result = await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: second.id,
      expectedSha256: second.bodySha256,
      body: first.body,
    });
    expect(result.outcome).toBe("duplicate_comment");
    expect(github.comments).toHaveLength(1);
  });

  it("refuses when the repository is no longer tracked or public", async () => {
    const proposal = await draft();
    await db
      .update(githubInstallations)
      .set({ suspendedAt: new Date() })
      .where(eq(githubInstallations.id, installationRowId));
    const result = await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    });
    expect(result.outcome).toBe("repository_unavailable");
    await db
      .update(repositories)
      .set({ selectedAt: null })
      .where(eq(repositories.id, repositoryId));
    expect(
      (
        await approveCommentProposal(deps(), {
          userId: MAINTAINER,
          proposalId: proposal.id,
          expectedSha256: proposal.bodySha256,
        })
      ).outcome,
    ).toBe("not_found");
    expect(github.calls.opened).toBe(0);
  });
});

describe("rejection workflow", () => {
  it("rejects with a reason, records who and when, and can never be posted afterwards", async () => {
    const proposal = await draft();
    expect(
      await rejectCommentProposal(db, {
        userId: OTHER,
        proposalId: proposal.id,
        reason: "  Too speculative for the reporter.  ",
      }),
    ).toBe("rejected");
    const row = await load(proposal.id);
    expect(row).toMatchObject({
      status: "rejected",
      rejectedByUserId: OTHER,
      rejectionReason: "Too speculative for the reporter.",
    });
    expect(row.rejectedAt).toBeInstanceOf(Date);

    const approve = await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    });
    expect(approve.outcome).toBe("already_rejected");
    expect(
      await editCommentProposal(db, {
        userId: MAINTAINER,
        proposalId: proposal.id,
        body: "new",
        expectedSha256: proposal.bodySha256,
      }),
    ).toBe("not_editable");
    expect(
      await rejectCommentProposal(db, { userId: OTHER, proposalId: proposal.id }),
    ).toBe("already_rejected");
    expect(github.calls).toEqual({ opened: 0, create: 0, find: 0 });
    expect(await auditActions()).toEqual(["comment.drafted", "comment.rejected"]);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "comment.rejected"));
    expect(entry!.metadata).toMatchObject({
      reason: "Too speculative for the reporter.",
      previousStatus: "pending",
      mayHaveBeenPosted: false,
    });
  });

  it("after a rejection the same source can be drafted again as a new proposal", async () => {
    const proposal = await draft();
    await rejectCommentProposal(db, { userId: MAINTAINER, proposalId: proposal.id });
    const again = await draft();
    expect(again.id).not.toBe(proposal.id);
    expect(again.status).toBe("pending");
  });

  it("a posted comment cannot be rejected", async () => {
    const proposal = await draft();
    await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    });
    expect(
      await rejectCommentProposal(db, { userId: OTHER, proposalId: proposal.id }),
    ).toBe("already_published");
  });

  it("a failed comment can be rejected instead of retried", async () => {
    const proposal = await draft();
    github.createScript.push({ error: new GitHubApiError(403, "Forbidden", "req-9") });
    await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    });
    expect(
      await rejectCommentProposal(db, { userId: MAINTAINER, proposalId: proposal.id }),
    ).toBe("rejected");
  });
});

describe("GitHub API failures", () => {
  async function approveOnce(proposalId: number, sha: string) {
    return approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId,
      expectedSha256: sha,
    });
  }

  it("a permission error fails cleanly and can be retried after it is fixed", async () => {
    const proposal = await draft();
    github.createScript.push({ error: new GitHubApiError(403, "Forbidden", "req-1") });
    const failed = await approveOnce(proposal.id, proposal.bodySha256);
    expect(failed).toMatchObject({
      outcome: "failed",
      failure: { code: "permission_denied" },
    });
    expect(await load(proposal.id)).toMatchObject({
      status: "failed",
      errorCode: "permission_denied",
      githubCommentId: null,
    });

    const retried = await approveOnce(proposal.id, proposal.bodySha256);
    expect(retried.outcome).toBe("published");
    // GitHub said no the first time, so the retry posts without looking first.
    expect(github.calls).toMatchObject({ create: 2, find: 0 });
    expect(github.comments).toHaveLength(1);
    expect(await auditActions()).toEqual([
      "comment.drafted",
      "comment.approved",
      "comment.publish_failed",
      "comment.approved",
      "comment.published",
    ]);
    expect((await load(proposal.id)).attempts).toBe(2);
  });

  it("a rate limit stores when to try again and refuses earlier retries", async () => {
    const proposal = await draft();
    const resetAt = new Date(clock.getTime() + 15 * 60 * 1000);
    github.createScript.push({
      error: new GitHubRateLimitError({
        kind: "primary",
        retryAfterSeconds: 900,
        resetAt,
        rateLimit: null,
      }),
    });
    const failed = await approveOnce(proposal.id, proposal.bodySha256);
    expect(failed.failure?.code).toBe("rate_limited");
    expect((await load(proposal.id)).retryAfter).toEqual(resetAt);

    expect((await approveOnce(proposal.id, proposal.bodySha256)).outcome).toBe(
      "retry_later",
    );
    clock = new Date(resetAt.getTime() + 1_000);
    expect((await approveOnce(proposal.id, proposal.bodySha256)).outcome).toBe(
      "published",
    );
    expect(github.comments).toHaveLength(1);
  });

  it("a missing issue or a GitHub validation error is reported and nothing is posted", async () => {
    const proposal = await draft();
    github.createScript.push({ error: new GitHubApiError(404, "Not Found", null) });
    expect((await approveOnce(proposal.id, proposal.bodySha256)).failure?.code).toBe(
      "not_found",
    );
    github.createScript.push({ error: new GitHubApiError(422, "Unprocessable", null) });
    expect((await approveOnce(proposal.id, proposal.bodySha256)).failure?.code).toBe(
      "rejected_by_github",
    );
    expect(github.comments).toHaveLength(0);
  });

  it("when the token cannot be minted nothing is sent", async () => {
    const proposal = await draft();
    tokenError = new Error("permissions requested are not granted");
    const result = await approveOnce(proposal.id, proposal.bodySha256);
    expect(result.failure?.code).toBe("app_unavailable");
    expect(github.calls.create).toBe(0);
  });

  it("an unknown outcome (5xx after GitHub stored it) is found by its marker, not posted twice", async () => {
    const proposal = await draft();
    github.createScript.push("post_then_fail");
    const failed = await approveOnce(proposal.id, proposal.bodySha256);
    expect(failed.failure?.code).toBe("outcome_unknown");
    expect(github.comments).toHaveLength(1);
    // The text can no longer be edited: the comment may already exist.
    expect(
      await editCommentProposal(db, {
        userId: MAINTAINER,
        proposalId: proposal.id,
        body: "different",
        expectedSha256: proposal.bodySha256,
      }),
    ).toBe("not_editable");

    const retried = await approveOnce(proposal.id, proposal.bodySha256);
    expect(retried.outcome).toBe("published");
    expect(github.calls).toMatchObject({ create: 1, find: 1 });
    expect(github.comments).toHaveLength(1);
    expect((await load(proposal.id)).githubCommentId).toBe(github.comments[0]!.id);
    const [published] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "comment.published"));
    expect(published!.metadata).toMatchObject({ foundExisting: true });
  });

  it("an unknown outcome where GitHub did not store it is posted once on retry", async () => {
    const proposal = await draft();
    github.createScript.push({ error: new Error("socket hang up") });
    expect((await approveOnce(proposal.id, proposal.bodySha256)).failure?.code).toBe(
      "outcome_unknown",
    );
    expect((await approveOnce(proposal.id, proposal.bodySha256)).outcome).toBe(
      "published",
    );
    expect(github.calls).toMatchObject({ create: 2, find: 1 });
    expect(github.comments).toHaveLength(1);
  });

  it("if the check itself fails, nothing new is posted and the outcome stays unknown", async () => {
    const proposal = await draft();
    github.createScript.push("post_then_fail");
    await approveOnce(proposal.id, proposal.bodySha256);
    github.findScript.push({ error: new GitHubApiError(500, "boom", null) });
    const result = await approveOnce(proposal.id, proposal.bodySha256);
    expect(result.failure?.code).toBe("outcome_unknown");
    expect(github.calls.create).toBe(1);
    expect(github.comments).toHaveLength(1);
  });

  it("a crashed attempt (stuck in publishing) is checked before it is retried", async () => {
    const proposal = await draft();
    // Simulate a crash after GitHub stored the comment but before RepoLens recorded it.
    await db
      .update(commentProposals)
      .set({ status: "publishing", publishStartedAt: clock, attempts: 1 })
      .where(eq(commentProposals.id, proposal.id));
    github.comments.push({
      id: 7_777,
      issueNumber: 3,
      body: `${proposal.body}\n\n${markerLine(proposal.marker)}`,
    });

    const early = await approveOnce(proposal.id, proposal.bodySha256);
    expect(early.outcome).toBe("already_publishing");

    clock = new Date(clock.getTime() + PUBLISH_STALE_AFTER_MS + 1_000);
    const late = await approveOnce(proposal.id, proposal.bodySha256);
    expect(late.outcome).toBe("published");
    expect(github.calls.create).toBe(0);
    expect((await load(proposal.id)).githubCommentId).toBe(7_777);
  });
});

describe("duplicate suggestions: approve and reject", () => {
  it("approve, undo and reject are recorded per pair with the audit trail", async () => {
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: MAINTAINER,
        suggestionId,
        action: "confirmed",
      }),
    ).toBe("confirmed");
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: MAINTAINER,
        suggestionId,
        action: "confirmed",
      }),
    ).toBe("unchanged");
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: OTHER,
        suggestionId,
        action: "rejected",
      }),
    ).toBe("rejected");
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: STRANGER,
        suggestionId,
        action: "confirmed",
      }),
    ).toBe("not_found");
    expect(await auditActions()).toEqual(["duplicate.confirmed", "duplicate.rejected"]);
    const view = await getIssueReview(db, issueId);
    expect(view.activity.map((a) => [a.action, a.actorName])).toEqual([
      ["duplicate.rejected", `Name of ${OTHER}`],
      ["duplicate.confirmed", `Name of ${MAINTAINER}`],
    ]);
    // Reviewing a duplicate never contacts GitHub.
    expect(github.calls).toEqual({ opened: 0, create: 0, find: 0 });
  });
});

describe("accuracy feedback", () => {
  it("stores a classification review with corrections and a snapshot of what the AI said", async () => {
    const outcome = await submitFeedback(db, {
      userId: MAINTAINER,
      issueId,
      target: "classification",
      targetId: triageRunId,
      verdict: "partially_accurate",
      issues: ["wrong_priority", "wrong_priority", "not_a_tag", "bad_citation"],
      correctedCategory: "bug", // same as the AI: not a correction
      correctedPriority: "high",
      note: " Customers are blocked ",
    });
    expect(outcome).toBe("recorded");
    const [row] = await db.select().from(aiFeedback);
    expect(row).toMatchObject({
      targetType: "classification",
      triageRunId,
      investigationId: null,
      userId: MAINTAINER,
      verdict: "partially_accurate",
      issues: ["wrong_priority"],
      correctedCategory: null,
      correctedPriority: "high",
      note: "Customers are blocked",
      aiSnapshot: {
        model: "test-classify",
        promptVersion: "classify-v1",
        pipelineVersion: "test-pipeline",
        category: "bug",
        suggestedPriority: "medium",
      },
    });

    expect(
      await submitFeedback(db, {
        userId: MAINTAINER,
        issueId,
        target: "classification",
        targetId: triageRunId,
        verdict: "partially_accurate",
        issues: ["wrong_priority"],
        correctedPriority: "high",
        note: "Customers are blocked",
      }),
    ).toBe("unchanged");
    expect(
      await submitFeedback(db, {
        userId: MAINTAINER,
        issueId,
        target: "classification",
        targetId: triageRunId,
        verdict: "accurate",
        correctedPriority: "high", // dropped: an accurate result needs no correction
      }),
    ).toBe("updated");
    const [updated] = await db.select().from(aiFeedback);
    expect(updated).toMatchObject({
      verdict: "accurate",
      correctedPriority: null,
      issues: [],
    });

    const entries = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "classification.reviewed"))
      .orderBy(asc(auditLog.id));
    expect(entries.map((e) => [e.metadata.verdict, e.metadata.previousVerdict])).toEqual([
      ["partially_accurate", null],
      ["accurate", "partially_accurate"],
    ]);
  });

  it("keeps one review per person per result, and checks access and status", async () => {
    for (const userId of [MAINTAINER, OTHER]) {
      expect(
        await submitFeedback(db, {
          userId,
          issueId,
          target: "investigation",
          targetId: investigationId,
          verdict: userId === MAINTAINER ? "accurate" : "inaccurate",
          issues: ["wrong_root_cause", "wrong_category"],
        }),
      ).toBe("recorded");
    }
    const rows = await db
      .select()
      .from(aiFeedback)
      .where(eq(aiFeedback.investigationId, investigationId))
      .orderBy(asc(aiFeedback.id));
    expect(rows.map((r) => [r.userId, r.verdict, r.issues])).toEqual([
      [MAINTAINER, "accurate", ["wrong_root_cause"]],
      [OTHER, "inaccurate", ["wrong_root_cause"]],
    ]);
    expect(rows[0]!.aiSnapshot).toMatchObject({ confidence: "medium", hypotheses: 2 });

    expect(
      await submitFeedback(db, {
        userId: STRANGER,
        issueId,
        target: "investigation",
        targetId: investigationId,
        verdict: "accurate",
      }),
    ).toBe("not_found");
    await db
      .update(investigations)
      .set({ status: "failed" })
      .where(eq(investigations.id, investigationId));
    expect(
      await submitFeedback(db, {
        userId: MAINTAINER,
        issueId,
        target: "investigation",
        targetId: investigationId,
        verdict: "inaccurate",
      }),
    ).toBe("not_available");
  });

  it("feeds the accuracy metrics on Insights, scoped to the repository", async () => {
    await submitFeedback(db, {
      userId: MAINTAINER,
      issueId,
      target: "classification",
      targetId: triageRunId,
      verdict: "inaccurate",
      correctedCategory: "question",
    });
    await submitFeedback(db, {
      userId: OTHER,
      issueId,
      target: "investigation",
      targetId: investigationId,
      verdict: "accurate",
    });
    const insights = await getInsights(db, [repositoryId], clock);
    expect(insights.accuracy.classification).toMatchObject({
      reviews: 1,
      inaccurate: 1,
      categoryCorrections: 1,
      byPromptVersion: [{ promptVersion: "classify-v1", reviews: 1, accurate: 0 }],
    });
    expect(insights.accuracy.investigation).toMatchObject({
      reviews: 1,
      accuracyRate: 1,
    });
    const other = await getInsights(db, [repositoryId + 999], clock);
    expect(other.accuracy.classification.reviews).toBe(0);
  });

  it("concurrent identical submissions record once", async () => {
    const input = {
      userId: MAINTAINER,
      issueId,
      target: "classification" as const,
      targetId: triageRunId,
      verdict: "inaccurate" as const,
    };
    const results = await Promise.all([
      submitFeedback(db, input),
      submitFeedback(db, input),
    ]);
    expect(results.sort()).toEqual(["recorded", "unchanged"]);
    expect(await db.select().from(aiFeedback)).toHaveLength(1);
  });
});

describe("reanalysis requests", () => {
  it("queues a cache-bypassing triage run and links it to the request", async () => {
    const result = await requestReanalysis(db, {
      userId: MAINTAINER,
      issueId,
      target: "triage",
      reason: "incorrect_result",
      note: "Category should be bug",
    });
    expect(result.outcome).toBe("queued");
    if (result.outcome !== "queued") return;
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, result.triageRunId!));
    expect(run).toMatchObject({
      status: "queued",
      bypassAiCache: true,
      requestedByUserId: MAINTAINER,
      trigger: "manual",
    });
    const [request] = await db.select().from(reanalysisRequests);
    expect(request).toMatchObject({
      target: "triage",
      reason: "incorrect_result",
      previousTriageRunId: triageRunId,
      triageRunId: run!.id,
      outcome: "queued",
      requestedByUserId: MAINTAINER,
    });

    const again = await requestReanalysis(db, {
      userId: OTHER,
      issueId,
      target: "triage",
      reason: "new_information",
    });
    expect(again).toMatchObject({ outcome: "already_active", triageRunId: run!.id });
    expect(
      (await auditActions()).filter((a) => a === "reanalysis.requested"),
    ).toHaveLength(2);

    const view = await getIssueReview(db, issueId);
    expect(view.reanalysis.map((r) => [r.outcome, r.runStatus])).toEqual([
      ["already_active", "queued"],
      ["queued", "queued"],
    ]);
  });

  it("queues a new investigation and keeps the previous one", async () => {
    const result = await requestReanalysis(db, {
      userId: MAINTAINER,
      issueId,
      target: "investigation",
      reason: "incomplete_result",
    });
    expect(result).toMatchObject({ outcome: "queued", triageRunId: null });
    const rows = await db
      .select({ id: investigations.id, status: investigations.status })
      .from(investigations)
      .orderBy(asc(investigations.id));
    expect(rows).toEqual([
      { id: investigationId, status: "completed" },
      { id: expect.any(Number), status: "queued" },
    ]);
    const [request] = await db.select().from(reanalysisRequests);
    expect(request!.previousInvestigationId).toBe(investigationId);
  });

  it("refuses people who do not manage the repository", async () => {
    expect(
      await requestReanalysis(db, {
        userId: STRANGER,
        issueId,
        target: "triage",
        reason: "other",
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await db.select().from(reanalysisRequests)).toHaveLength(0);
  });

  it("a cache-bypassing request asks the model again and replaces the cached answer", async () => {
    const scripted = createScriptedProvider();
    const config: AiConfig = {
      apiKey: "test",
      classifyModel: "m",
      duplicateModel: "m",
      investigationModel: "m",
      embeddingModel: "e",
      timeoutMs: 1_000,
      dailyRequestLimit: 100,
      maxInlineWaitMs: 0,
      maxAttempts: 1,
    };
    const gateway = createAiGateway({
      db,
      provider: scripted.provider,
      config,
      logger: silentLogger().logger,
      sleep: async () => {},
    });
    const request = {
      purpose: "classify" as const,
      model: "m",
      promptVersion: "p1",
      system: "s",
      prompt: "same input",
      schema: z.object({ answer: z.number() }),
    };
    scripted.generateScript.push({ text: '{"answer":1}' }, { text: '{"answer":2}' });
    expect((await gateway.generateStructured(request)).data.answer).toBe(1);
    expect(await gateway.generateStructured(request)).toMatchObject({
      data: { answer: 1 },
      cached: true,
    });
    expect(
      await gateway.generateStructured({ ...request, skipCache: true }),
    ).toMatchObject({
      data: { answer: 2 },
      cached: false,
    });
    expect(await gateway.generateStructured(request)).toMatchObject({
      data: { answer: 2 },
      cached: true,
    });
    expect(scripted.generated).toHaveLength(2);
  });
});

describe("review queue", () => {
  it("lists what is waiting for the person and drops items once reviewed", async () => {
    const proposal = await draft();
    let queue = await getReviewQueue(db, MAINTAINER);
    expect(queue.repositoryCount).toBe(1);
    expect(queue.comments.map((c) => [c.id, c.status, c.number])).toEqual([
      [proposal.id, "pending", 3],
    ]);
    expect(queue.duplicates.map((d) => [d.number, d.candidateNumber])).toEqual([[3, 1]]);
    expect(queue.classifications.map((c) => c.runId)).toEqual([triageRunId]);
    expect(queue.investigations.map((i) => i.investigationId)).toEqual([investigationId]);
    expect(queue.activity.map((a) => a.action)).toEqual(["comment.drafted"]);

    await approveCommentProposal(deps(), {
      userId: MAINTAINER,
      proposalId: proposal.id,
      expectedSha256: proposal.bodySha256,
    });
    await reviewDuplicateSuggestion(db, {
      userId: MAINTAINER,
      suggestionId,
      action: "rejected",
    });
    await submitFeedback(db, {
      userId: OTHER,
      issueId,
      target: "classification",
      targetId: triageRunId,
      verdict: "accurate",
    });
    await submitFeedback(db, {
      userId: OTHER,
      issueId,
      target: "investigation",
      targetId: investigationId,
      verdict: "accurate",
    });
    queue = await getReviewQueue(db, MAINTAINER);
    expect(queue.comments).toEqual([]);
    expect(queue.duplicatesTotal).toBe(0);
    expect(queue.classificationsTotal).toBe(0);
    expect(queue.investigationsTotal).toBe(0);

    const stranger = await getReviewQueue(db, STRANGER);
    expect(stranger.repositoryCount).toBe(0);
    expect(stranger.activity).toEqual([]);
  });

  it("the issue view shows proposals, feedback and the activity trail", async () => {
    const proposal = await draft();
    await rejectCommentProposal(db, {
      userId: OTHER,
      proposalId: proposal.id,
      reason: "No",
    });
    const view = await getIssueReview(db, issueId);
    expect(view.proposals.map((p) => [p.id, p.status])).toEqual([
      [proposal.id, "rejected"],
    ]);
    expect(view.activity.map((a) => [a.action, a.actorName])).toEqual([
      ["comment.rejected", `Name of ${OTHER}`],
      ["comment.drafted", `Name of ${MAINTAINER}`],
    ]);
    expect(view.names[OTHER]).toBe(`Name of ${OTHER}`);
  });
});

describe("the audit log stays append-only", () => {
  it("review entries cannot be changed or deleted", async () => {
    await draft();
    await expect(pool.query("DELETE FROM audit_log")).rejects.toThrow();
    await expect(pool.query("UPDATE audit_log SET actor = 'x'")).rejects.toThrow();
    expect(
      await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, "comment.drafted"))),
    ).toHaveLength(1);
  });
});
