import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";
import {
  githubInstallations,
  issueEvents,
  issueLinks,
  repositories,
  repositoryCommits,
  repositoryPullRequests,
  webhookDeliveries,
} from "@/server/db/schema";
import { GitHubApiError, GitHubRateLimitError } from "@/server/github-api/errors";
import { getIssueHistory } from "@/server/history/queries";
import {
  DEFAULT_HISTORY_LIMITS,
  failHistorySync,
  finishHistorySync,
  FIRST_HISTORY_CURSOR,
  syncHistoryPage,
  type HistoryCursor,
  type HistoryStepOutcome,
  type HistorySyncDeps,
  type RepositoryHistorySource,
} from "@/server/history/sync";
import { getInsights } from "@/server/insights/queries";
import {
  githubIssueSchema,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";
import { finishIssueSync, startIssueSync } from "@/server/triage/sync";

import { silentLogger } from "../helpers/webhook-request";

/*
 * History sync: issue events (reopens, closing and referencing commits),
 * pull requests that say they fix an issue, and the files linked changes
 * touched, read from a fake GitHub into Postgres; then the issue page's view
 * of them and Insights' reopen counts.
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

const FULL_NAME = "octo-org/widgets";
const SHA_FIX = "a".repeat(40);
const SHA_REF = "b".repeat(40);
const SHA_OTHER_REPO = "c".repeat(40);
const NOW = new Date("2026-12-20T00:00:00Z");

let repositoryId: number;
let issueIds: Map<number, number>;

type Fake = {
  events: unknown[];
  pulls: unknown[];
  commits: Map<string, unknown>;
  pullFiles: Map<number, unknown[]>;
  calls: string[];
  failNext: Error | null;
};
let fake: Fake;

function source(): RepositoryHistorySource {
  const page = <T>(all: T[], n: number, size: number) =>
    all.slice((n - 1) * size, n * size);
  const guard = (call: string) => {
    fake.calls.push(call);
    if (fake.failNext) {
      const error = fake.failNext;
      fake.failNext = null;
      throw error;
    }
  };
  return {
    async listIssueEvents({ page: n, perPage }) {
      guard(`events ${n}`);
      return page(fake.events, n, perPage);
    },
    async listPullRequests({ page: n, perPage }) {
      guard(`pulls ${n}`);
      return page(fake.pulls, n, perPage);
    },
    async getCommit(sha) {
      guard(`commit ${sha.slice(0, 7)}`);
      const commit = fake.commits.get(sha);
      if (!commit) throw new GitHubApiError(422, "No commit found", null);
      return commit;
    },
    async listPullRequestFiles(number) {
      guard(`files ${number}`);
      return fake.pullFiles.get(number) ?? [];
    },
  };
}

function deps(overrides: Partial<HistorySyncDeps> = {}): HistorySyncDeps {
  return {
    db,
    openHistorySource: async () => source(),
    limits: DEFAULT_HISTORY_LIMITS,
    logger: silentLogger().logger,
    now: () => NOW,
    ...overrides,
  };
}

function event(
  id: number,
  name: string,
  issue: number,
  at: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    event: name,
    commit_id: null,
    commit_url: null,
    created_at: at,
    actor: { login: "maintainer" },
    issue: { number: issue },
    ...extra,
  };
}

function commitEvent(
  id: number,
  name: string,
  issue: number,
  sha: string,
  repo = FULL_NAME,
) {
  return event(id, name, issue, "2026-11-10T10:00:00Z", {
    commit_id: sha,
    commit_url: `https://api.github.com/repos/${repo}/commits/${sha}`,
  });
}

function pull(
  number: number,
  title: string,
  body: string,
  extra: Record<string, unknown> = {},
) {
  return {
    number,
    title,
    body,
    state: "closed",
    merged_at: "2026-11-12T00:00:00Z",
    merge_commit_sha: "d".repeat(40),
    user: { login: "dev" },
    html_url: `https://github.com/${FULL_NAME}/pull/${number}`,
    created_at: "2026-11-11T00:00:00Z",
    updated_at: "2026-11-12T00:00:00Z",
    ...extra,
  };
}

beforeEach(async () => {
  await pool.query(
    "TRUNCATE issue_links, issue_events, repository_commits, repository_pull_requests, webhook_deliveries, issues, repositories, github_installations RESTART IDENTITY CASCADE",
  );
  fake = {
    events: [],
    pulls: [],
    commits: new Map(),
    pullFiles: new Map(),
    calls: [],
    failNext: null,
  };
  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 9201,
      accountId: 79,
      accountLogin: "octo-org",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: 4545,
      installationId: installation!.id,
      ownerLogin: "octo-org",
      name: "widgets",
      fullName: FULL_NAME,
      visibility: "public",
      defaultBranch: "main",
      htmlUrl: `https://github.com/${FULL_NAME}`,
      selectedAt: new Date(),
    })
    .returning();
  repositoryId = repo!.id;
  issueIds = new Map();
  for (const number of [1, 2, 3]) {
    const { issue } = await upsertIssue(
      db,
      issueSnapshotFromGitHub(
        repositoryId,
        githubIssueSchema.parse({
          id: 8000 + number,
          number,
          title: `Issue ${number}`,
          body: "",
          state: number === 1 ? "closed" : "open",
          state_reason: number === 1 ? "completed" : null,
          labels: [],
          user: { login: "reporter" },
          html_url: `https://github.com/${FULL_NAME}/issues/${number}`,
          comments: 0,
          created_at: "2026-09-01T00:00:00Z",
          updated_at: "2026-11-15T00:00:00Z",
          closed_at: number === 1 ? "2026-11-10T10:00:00Z" : null,
        }),
      ),
    );
    issueIds.set(number, issue.id);
  }
});

/** Runs a full sync the way the workflow does; returns every outcome. */
async function runSync(owner: string, d: HistorySyncDeps = deps()) {
  const start = await startIssueSync(
    {
      db,
      openSource: async () => ({ listIssues: async () => [] }),
      maxIssues: 10,
      logger: silentLogger().logger,
    },
    repositoryId,
    owner,
  );
  if (start.state !== "started") throw new Error("lease");
  const outcomes: HistoryStepOutcome[] = [];
  let cursor: HistoryCursor = FIRST_HISTORY_CURSOR;
  for (let i = 0; i < 50; i++) {
    const outcome = await syncHistoryPage(d, repositoryId, owner, cursor);
    outcomes.push(outcome);
    if (outcome.state === "continue") {
      cursor = outcome.next;
      continue;
    }
    if (outcome.state === "done") {
      await finishHistorySync(db, repositoryId, owner, start.startedAt);
    }
    break;
  }
  await finishIssueSync(
    {
      db,
      openSource: async () => ({ listIssues: async () => [] }),
      maxIssues: 10,
      logger: silentLogger().logger,
    },
    repositoryId,
    owner,
    start.startedAt,
  );
  return outcomes;
}

function seedHistory() {
  fake.events = [
    event(1, "closed", 1, "2026-10-01T00:00:00Z"),
    event(2, "reopened", 1, "2026-10-02T00:00:00Z"),
    commitEvent(3, "referenced", 1, SHA_REF),
    commitEvent(4, "closed", 1, SHA_FIX),
    // Ignored: a label event, an event on a pull request, a commit from a fork,
    // an issue the mirror does not have, and a malformed entry.
    event(5, "labeled", 2, "2026-10-03T00:00:00Z"),
    event(6, "closed", 9, "2026-10-03T00:00:00Z", {
      issue: { number: 9, pull_request: {} },
    }),
    commitEvent(7, "referenced", 2, SHA_OTHER_REPO, "someone/fork"),
    event(8, "reopened", 404, "2026-10-04T00:00:00Z"),
    { id: "x" },
  ];
  fake.pulls = [
    pull(20, "Fix avatar cache", "Fixes #2 and relates to #3.\n\nSee also #1."),
    pull(21, "Docs", "Nothing linked", { merged_at: null, state: "open" }),
  ];
  fake.commits.set(SHA_FIX, {
    sha: SHA_FIX,
    html_url: `https://github.com/${FULL_NAME}/commit/${SHA_FIX}`,
    author: { login: "dev" },
    commit: {
      message: "Invalidate cache on update\n\nCloses #1",
      author: { date: "2026-11-10T09:00:00Z" },
    },
    files: [{ filename: "src/users/cache.ts" }, { filename: "test/cache.test.ts" }],
  });
  // SHA_REF is unknown to GitHub (force-pushed away): 422, recorded, not retried.
  fake.pullFiles.set(20, [{ filename: "src/users/avatar.ts" }]);
}

describe("history sync", () => {
  it("stores reopen events, links commits and pull requests, and reads their files", async () => {
    seedHistory();
    const outcomes = await runSync("sync-1");
    expect(outcomes.at(-1)).toEqual({ state: "done", stored: 3 });
    expect(fake.calls).toEqual([
      "events 1",
      "pulls 1",
      `commit ${SHA_REF.slice(0, 7)}`,
      `commit ${SHA_FIX.slice(0, 7)}`,
      "files 20",
    ]);

    const events = await db
      .select()
      .from(issueEvents)
      .orderBy(asc(issueEvents.githubEventId));
    expect(events.map((e) => [e.githubEventId, e.event, e.issueId])).toEqual([
      [1, "closed", issueIds.get(1)],
      [2, "reopened", issueIds.get(1)],
      [3, "referenced", issueIds.get(1)],
      [4, "closed", issueIds.get(1)],
      [7, "referenced", issueIds.get(2)],
    ]);

    const links = await db.select().from(issueLinks).orderBy(asc(issueLinks.id));
    expect(
      links.map((l) => [l.issueId, l.targetKind, l.targetRef, l.relation, l.origin]),
    ).toEqual([
      [issueIds.get(1), "commit", SHA_REF, "referenced_by", "github"],
      [issueIds.get(1), "commit", SHA_FIX, "closed_by", "github"],
      [issueIds.get(2), "pull_request", "20", "fixes", "extracted"],
      [issueIds.get(1), "pull_request", "20", "mentions", "extracted"],
      [issueIds.get(3), "pull_request", "20", "mentions", "extracted"],
    ]);

    const [fix] = await db
      .select()
      .from(repositoryCommits)
      .where(eq(repositoryCommits.sha, SHA_FIX));
    expect(fix).toMatchObject({
      message: "Invalidate cache on update\n\nCloses #1",
      authorLogin: "dev",
      changedFiles: ["src/users/cache.ts", "test/cache.test.ts"],
      changedFileCount: 2,
      detailsError: null,
    });
    const [gone] = await db
      .select()
      .from(repositoryCommits)
      .where(eq(repositoryCommits.sha, SHA_REF));
    expect(gone).toMatchObject({ message: null, detailsError: "GitHub answered 422" });
    expect(gone!.detailsFetchedAt).not.toBeNull();
    const pulls = await db
      .select()
      .from(repositoryPullRequests)
      .orderBy(asc(repositoryPullRequests.number));
    expect(pulls.map((p) => [p.number, p.changedFiles])).toEqual([
      [20, ["src/users/avatar.ts"]],
      // Not linked to any issue: its files are not read.
      [21, null],
    ]);

    const [repo] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, repositoryId));
    expect(repo!.historySyncedAt).not.toBeNull();
    expect(repo!.historySyncError).toBeNull();
  });

  it("stores nothing twice and stops early on later syncs", async () => {
    seedHistory();
    await runSync("sync-1");
    const counts = async () => ({
      events: (await db.select().from(issueEvents)).length,
      links: (await db.select().from(issueLinks)).length,
      commits: (await db.select().from(repositoryCommits)).length,
    });
    const before = await counts();

    fake.calls = [];
    await runSync("sync-2");
    expect(await counts()).toEqual(before);
    // Nothing new on the first page of events; pull requests unchanged; no details to read.
    expect(fake.calls).toEqual(["events 1", "pulls 1"]);

    // A new reopen arrives: stored on the next sync.
    fake.events.unshift(event(10, "reopened", 1, "2026-12-19T00:00:00Z"));
    await runSync("sync-3");
    expect((await counts()).events).toBe(before.events + 1);
  });

  it("reads files again when a pull request is updated", async () => {
    seedHistory();
    await runSync("sync-1");
    fake.pulls[0] = { ...(fake.pulls[0] as object), updated_at: "2026-12-19T00:00:00Z" };
    fake.pullFiles.set(20, [
      { filename: "src/users/avatar.ts" },
      { filename: "src/users/cdn.ts" },
    ]);
    fake.calls = [];
    await runSync("sync-2");
    expect(fake.calls).toContain("files 20");
    const [pr] = await db
      .select()
      .from(repositoryPullRequests)
      .where(eq(repositoryPullRequests.number, 20));
    expect(pr!.changedFiles).toEqual(["src/users/avatar.ts", "src/users/cdn.ts"]);
  });

  it("reads pages up to the caps, and details in bounded batches", async () => {
    fake.events = Array.from({ length: 250 }, (_, i) =>
      event(
        1000 + i,
        i % 2 ? "closed" : "reopened",
        2,
        `2026-10-01T00:${String(i % 60).padStart(2, "0")}:00Z`,
      ),
    );
    fake.pulls = Array.from({ length: 30 }, (_, i) =>
      pull(100 + i, `Change ${i}`, i < 25 ? "Fixes #3" : ""),
    );
    for (let i = 0; i < 25; i++) fake.pullFiles.set(100 + i, [{ filename: `f${i}.ts` }]);
    const limits = {
      maxEventPages: 2,
      maxPullPages: 3,
      detailsPerStep: 10,
      detailsPerSync: 20,
    };
    await runSync("sync-1", deps({ limits }));
    expect(fake.calls.filter((c) => c.startsWith("events"))).toEqual([
      "events 1",
      "events 2",
    ]);
    expect((await db.select().from(issueEvents)).length).toBe(200);
    expect(fake.calls.filter((c) => c.startsWith("files"))).toHaveLength(20);

    // The next sync reads the remaining 5.
    fake.calls = [];
    await runSync("sync-2", deps({ limits }));
    expect(fake.calls.filter((c) => c.startsWith("files"))).toHaveLength(5);
  });

  it("pauses for a GitHub rate limit and does nothing without the lease", async () => {
    seedHistory();
    await startIssueSync(
      {
        db,
        openSource: async () => ({ listIssues: async () => [] }),
        maxIssues: 10,
        logger: silentLogger().logger,
      },
      repositoryId,
      "sync-1",
    );
    const resetAt = new Date("2026-12-20T01:00:00Z");
    fake.failNext = new GitHubRateLimitError({
      kind: "primary",
      retryAfterSeconds: 3600,
      resetAt,
      rateLimit: null,
    });
    expect(
      await syncHistoryPage(deps(), repositoryId, "sync-1", FIRST_HISTORY_CURSOR),
    ).toEqual({
      state: "waiting",
      until: resetAt.toISOString(),
    });
    expect(
      await syncHistoryPage(deps(), repositoryId, "someone-else", FIRST_HISTORY_CURSOR),
    ).toEqual({
      state: "stopped",
      reason: "lease_lost",
    });
    await failHistorySync(db, repositoryId, "sync-1", "GitHub answered 500");
    const [repo] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, repositoryId));
    expect(repo!.historySyncError).toBe("GitHub answered 500");
    expect(repo!.historySyncedAt).toBeNull();
  });

  it("is skipped when the GitHub App is not configured", async () => {
    expect(
      await syncHistoryPage(
        deps({ openHistorySource: null }),
        repositoryId,
        "x",
        FIRST_HISTORY_CURSOR,
      ),
    ).toEqual({ state: "done", stored: 0 });
  });
});

describe("issue page history", () => {
  it("lists linked work with each link's relation and origin, strongest first", async () => {
    seedHistory();
    await runSync("sync-1");
    const view = await getIssueHistory(db, repositoryId, issueIds.get(1)!);
    expect(view.items.map((item) => [item.kind, item.ref, item.relations])).toEqual([
      ["commit", SHA_FIX, [{ relation: "closed_by", origin: "github" }]],
      ["commit", SHA_REF, [{ relation: "referenced_by", origin: "github" }]],
      ["pull_request", "20", [{ relation: "mentions", origin: "extracted" }]],
    ]);
    expect(view.items[0]).toMatchObject({
      title: "Invalidate cache on update",
      url: `https://github.com/${FULL_NAME}/commit/${SHA_FIX}`,
      files: ["src/users/cache.ts", "test/cache.test.ts"],
      fileUrlBase: `https://github.com/${FULL_NAME}/blob/${SHA_FIX}/`,
    });
    expect(view.items[2]).toMatchObject({ state: "merged", title: "Fix avatar cache" });
    expect(view.events.map((e) => e.event)).toEqual(["closed", "reopened", "closed"]);

    const two = await getIssueHistory(db, repositoryId, issueIds.get(2)!);
    expect(two.items.map((item) => [item.ref, item.relations[0]!.relation])).toEqual([
      ["20", "fixes"],
    ]);
  });
});

describe("Insights reopens with history", () => {
  it("counts reopens from events, before tracking began, and a webhook only once", async () => {
    seedHistory();
    await runSync("sync-1");
    // A webhook for the same reopen GitHub's event records (2 minutes apart),
    // and one for a reopen the history sync has not read yet.
    await db.insert(webhookDeliveries).values([
      {
        deliveryId: "d-1",
        eventName: "issues",
        action: "reopened",
        githubRepoId: 4545,
        status: "processed",
        payload: { issue: { number: 1 } },
        payloadSha256: "x",
        receivedAt: new Date("2026-10-02T00:02:00Z"),
      },
      {
        deliveryId: "d-2",
        eventName: "issues",
        action: "reopened",
        githubRepoId: 4545,
        status: "processed",
        payload: { issue: { number: 2 } },
        payloadSha256: "y",
        receivedAt: new Date("2026-12-18T00:00:00Z"),
      },
    ] as (typeof webhookDeliveries.$inferInsert)[]);
    const snapshot = await getInsights(db, [repositoryId], NOW);
    expect(snapshot.reopens).toMatchObject({
      reopenEvents: 2,
      reopensFromEvents: 1,
      reopenedIssues: 2,
      historyRead: { repositories: 1, total: 1 },
    });
  });
});
