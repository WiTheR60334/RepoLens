import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/server/db/client";
import {
  issueEvents,
  issueLinks,
  issues,
  repositories,
  repositoryCommits,
  repositoryPullRequests,
  type IssueEventKind,
  type IssueLinkRelation,
  type RepositoryRow,
} from "@/server/db/schema";
import {
  GitHubApiError,
  GitHubRateLimitError,
  toGitHubError,
} from "@/server/github-api/errors";
import { closesNumbers, referencedNumbers } from "@/server/investigation/history";
import type { Logger } from "@/server/shared/logger";
import { holdSyncLease } from "@/server/triage/sync";

/*
 * History sync: after the issue sync mirrors issues, it reads what GitHub
 * records about them, in bounded pages:
 *  1. events: the repository's issue events. "reopened" and "closed" feed
 *     reopen counts for any period; "closed" and "referenced" events that
 *     name a commit of this repository link the issue to that commit;
 *  2. pulls: the most recently updated pull requests. A title or body that
 *     says "fixes #N" links the pull request to issue N as a fix, a bare
 *     "#N" as a mention;
 *  3. details: for linked commits and pull requests, the message and the
 *     files they changed (one request each, a bounded number per sync).
 *
 * Every step holds the issue sync's lease. Event IDs, commit SHAs, pull
 * request numbers and link keys are unique, so a page read twice stores
 * nothing twice. GitHub rate limits pause the sync until the reset; the
 * first sync reads up to the page caps, later syncs stop at the first page
 * with nothing new. That relies on GitHub listing issue events newest first,
 * which it does (checked against the API on 20 Dec 2026; the order is not
 * documented). Tokens are read-only.
 */

export interface RepositoryHistorySource {
  listIssueEvents(options: { page: number; perPage: number }): Promise<unknown[]>;
  /** State "all", most recently updated first. */
  listPullRequests(options: { page: number; perPage: number }): Promise<unknown[]>;
  getCommit(sha: string): Promise<unknown>;
  listPullRequestFiles(number: number, perPage: number): Promise<unknown[]>;
}

export type HistoryLimits = {
  /** Pages of 100 issue events read by one sync. */
  maxEventPages: number;
  /** Pages of 100 pull requests read by one sync. */
  maxPullPages: number;
  /** Commit and pull request details fetched by one step. */
  detailsPerStep: number;
  /** Commit and pull request details fetched by one sync. */
  detailsPerSync: number;
};

export const DEFAULT_HISTORY_LIMITS: HistoryLimits = {
  maxEventPages: 10,
  maxPullPages: 3,
  detailsPerStep: 10,
  detailsPerSync: 40,
};

export const HISTORY_PER_PAGE = 100;
/** Changed file paths kept per commit or pull request. */
export const MAX_CHANGED_FILES = 100;
/** Characters of a commit message kept. */
const MAX_MESSAGE_CHARS = 2_000;
/** Overlap with the previous sync for pull requests, against clock skew. */
const UPDATED_OVERLAP_MS = 5 * 60 * 1000;

export type HistoryCursor = {
  phase: "events" | "pulls" | "details";
  page: number;
  /** Details fetched so far in this sync. */
  details: number;
};

export const FIRST_HISTORY_CURSOR: HistoryCursor = {
  phase: "events",
  page: 1,
  details: 0,
};

export type HistoryStepOutcome =
  | { state: "continue"; next: HistoryCursor; stored: number }
  | { state: "done"; stored: number }
  | { state: "waiting"; until: string }
  | { state: "stopped"; reason: string };

export type HistorySyncDeps = {
  db: Database;
  /** Null when history sync is not available (no GitHub App configured). */
  openHistorySource:
    ((repository: RepositoryRow) => Promise<RepositoryHistorySource>) | null;
  limits: HistoryLimits;
  logger: Logger;
  now?: () => Date;
};

const nowOf = (deps: HistorySyncDeps) => (deps.now ?? (() => new Date()))();

// ---------------------------------------------------------------------------
// Parsing GitHub's answers

const login = z
  .object({ login: z.string() })
  .nullish()
  .transform((value) => value?.login ?? null);

const issueEventSchema = z.object({
  id: z.number().int(),
  event: z.string(),
  commit_id: z.string().nullish(),
  commit_url: z.string().nullish(),
  created_at: z.string(),
  actor: login,
  issue: z
    .object({ number: z.number().int(), pull_request: z.unknown().optional() })
    .nullish(),
});

const pullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  merged_at: z.string().nullish(),
  merge_commit_sha: z.string().nullish(),
  user: login,
  html_url: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

const commitSchema = z.object({
  sha: z.string(),
  html_url: z.string().optional(),
  author: login,
  commit: z.object({
    message: z.string(),
    author: z.object({ date: z.string().nullish() }).nullish(),
  }),
  files: z.array(z.object({ filename: z.string() })).optional(),
});

const fileSchema = z.object({ filename: z.string() });

export type ParsedIssueEvent = {
  githubEventId: number;
  event: IssueEventKind;
  issueNumber: number;
  actorLogin: string | null;
  commitSha: string | null;
  /** True when the commit is in this repository (its API URL says so). */
  commitInRepository: boolean;
  occurredAt: Date;
};

const KEPT_EVENTS = new Set<string>(["closed", "reopened", "referenced"]);

/**
 * The issue events RepoLens keeps, from one page of GitHub's answer. Events
 * on pull requests, other kinds of event and malformed entries are dropped.
 */
export function parseIssueEvents(
  raw: readonly unknown[],
  repositoryFullName: string,
): ParsedIssueEvent[] {
  const ownCommits = `/repos/${repositoryFullName.toLowerCase()}/commits/`;
  return raw.flatMap((item) => {
    const parsed = issueEventSchema.safeParse(item);
    if (!parsed.success) return [];
    const event = parsed.data;
    if (!KEPT_EVENTS.has(event.event) || !event.issue || event.issue.pull_request) {
      return [];
    }
    const sha =
      event.commit_id && /^[0-9a-f]{40}$/i.test(event.commit_id)
        ? event.commit_id.toLowerCase()
        : null;
    if (event.event === "referenced" && sha === null) return [];
    return [
      {
        githubEventId: event.id,
        event: event.event as IssueEventKind,
        issueNumber: event.issue.number,
        actorLogin: event.actor,
        commitSha: sha,
        commitInRepository:
          sha !== null && (event.commit_url ?? "").toLowerCase().includes(ownCommits),
        occurredAt: new Date(event.created_at),
      },
    ];
  });
}

export type ParsedPullRequest = {
  number: number;
  title: string;
  state: string;
  mergedAt: Date | null;
  mergeCommitSha: string | null;
  authorLogin: string | null;
  htmlUrl: string;
  createdAt: Date;
  updatedAt: Date;
  /** Issues the title or body says it fixes, closes or resolves. */
  fixes: number[];
  /** Other issues the title or body mentions with #N. */
  mentions: number[];
};

export function parsePullRequests(raw: readonly unknown[]): ParsedPullRequest[] {
  return raw.flatMap((item) => {
    const parsed = pullRequestSchema.safeParse(item);
    if (!parsed.success) return [];
    const pr = parsed.data;
    const text = `${pr.title}\n${pr.body ?? ""}`;
    const fixes = closesNumbers(text);
    const mentions = [...referencedNumbers(text)].filter(
      (number) => !fixes.has(number) && number !== pr.number,
    );
    return [
      {
        number: pr.number,
        title: pr.title.slice(0, 300),
        state: pr.state,
        mergedAt: pr.merged_at ? new Date(pr.merged_at) : null,
        mergeCommitSha: pr.merge_commit_sha ?? null,
        authorLogin: pr.user,
        htmlUrl: pr.html_url,
        createdAt: new Date(pr.created_at),
        updatedAt: new Date(pr.updated_at),
        fixes: [...fixes].filter((number) => number !== pr.number).sort((a, b) => a - b),
        mentions: mentions.sort((a, b) => a - b),
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Steps

async function issueIdsByNumber(
  db: Database,
  repositoryId: number,
  numbers: readonly number[],
): Promise<Map<number, number>> {
  if (numbers.length === 0) return new Map();
  const rows = await db
    .select({ id: issues.id, number: issues.number })
    .from(issues)
    .where(
      and(
        eq(issues.repositoryId, repositoryId),
        inArray(issues.number, [...new Set(numbers)]),
      ),
    );
  return new Map(rows.map((row) => [row.number, row.id]));
}

async function storeEvents(
  db: Database,
  repo: RepositoryRow,
  events: readonly ParsedIssueEvent[],
): Promise<number> {
  const ids = await issueIdsByNumber(
    db,
    repo.id,
    events.map((event) => event.issueNumber),
  );
  let inserted = 0;
  await db.transaction(async (tx) => {
    for (const event of events) {
      const issueId = ids.get(event.issueNumber);
      // Issues older than the mirror's cap are not stored, so neither are their events.
      if (issueId === undefined) continue;
      const rows = await tx
        .insert(issueEvents)
        .values({
          repositoryId: repo.id,
          issueId,
          githubEventId: event.githubEventId,
          event: event.event,
          actorLogin: event.actorLogin,
          commitSha: event.commitSha,
          occurredAt: event.occurredAt,
        })
        .onConflictDoNothing({ target: issueEvents.githubEventId })
        .returning({ id: issueEvents.id });
      inserted += rows.length;
      if (
        event.event === "reopened" ||
        event.commitSha === null ||
        !event.commitInRepository
      ) {
        continue;
      }
      const relation: IssueLinkRelation =
        event.event === "closed" ? "closed_by" : "referenced_by";
      await tx
        .insert(repositoryCommits)
        .values({
          repositoryId: repo.id,
          sha: event.commitSha,
          htmlUrl: `${repo.htmlUrl}/commit/${event.commitSha}`,
        })
        .onConflictDoNothing();
      await tx
        .insert(issueLinks)
        .values({
          repositoryId: repo.id,
          issueId,
          targetKind: "commit",
          targetRef: event.commitSha,
          relation,
          origin: "github",
          occurredAt: event.occurredAt,
        })
        .onConflictDoNothing();
    }
  });
  return inserted;
}

async function storePullRequests(
  db: Database,
  repo: RepositoryRow,
  pulls: readonly ParsedPullRequest[],
): Promise<number> {
  const ids = await issueIdsByNumber(
    db,
    repo.id,
    pulls.flatMap((pr) => [...pr.fixes, ...pr.mentions]),
  );
  let links = 0;
  await db.transaction(async (tx) => {
    for (const pr of pulls) {
      const values = {
        repositoryId: repo.id,
        number: pr.number,
        title: pr.title,
        state: pr.state,
        mergedAt: pr.mergedAt,
        mergeCommitSha: pr.mergeCommitSha,
        authorLogin: pr.authorLogin,
        htmlUrl: pr.htmlUrl,
        githubCreatedAt: pr.createdAt,
        githubUpdatedAt: pr.updatedAt,
      };
      const [existing] = await tx
        .select({ updatedAt: repositoryPullRequests.githubUpdatedAt })
        .from(repositoryPullRequests)
        .where(
          and(
            eq(repositoryPullRequests.repositoryId, repo.id),
            eq(repositoryPullRequests.number, pr.number),
          ),
        );
      await tx
        .insert(repositoryPullRequests)
        .values(values)
        .onConflictDoUpdate({
          target: [repositoryPullRequests.repositoryId, repositoryPullRequests.number],
          set: {
            ...values,
            updatedAt: new Date(),
            // New commits may change the files: read them again.
            ...(existing && existing.updatedAt.getTime() !== pr.updatedAt.getTime()
              ? { changedFiles: null, changedFileCount: null, detailsFetchedAt: null }
              : {}),
          },
        });
      const targets: [number, IssueLinkRelation][] = [
        ...pr.fixes.map((n): [number, IssueLinkRelation] => [n, "fixes"]),
        ...pr.mentions.map((n): [number, IssueLinkRelation] => [n, "mentions"]),
      ];
      for (const [number, relation] of targets) {
        const issueId = ids.get(number);
        if (issueId === undefined) continue;
        const rows = await tx
          .insert(issueLinks)
          .values({
            repositoryId: repo.id,
            issueId,
            targetKind: "pull_request",
            targetRef: String(pr.number),
            relation,
            origin: "extracted",
            occurredAt: pr.createdAt,
          })
          .onConflictDoNothing()
          .returning({ id: issueLinks.id });
        links += rows.length;
      }
    }
  });
  return links;
}

/** Linked commits and pull requests whose details have not been read yet. */
async function pendingDetails(
  db: Database,
  repositoryId: number,
  limit: number,
): Promise<{ commits: string[]; pulls: number[] }> {
  const commits = await db
    .select({ sha: repositoryCommits.sha })
    .from(repositoryCommits)
    .where(
      and(
        eq(repositoryCommits.repositoryId, repositoryId),
        isNull(repositoryCommits.detailsFetchedAt),
      ),
    )
    .orderBy(repositoryCommits.id)
    .limit(limit);
  const pulls =
    commits.length >= limit
      ? []
      : await db
          .select({ number: repositoryPullRequests.number })
          .from(repositoryPullRequests)
          .where(
            and(
              eq(repositoryPullRequests.repositoryId, repositoryId),
              isNull(repositoryPullRequests.detailsFetchedAt),
              sql`exists (
                select 1 from issue_links l
                where l.repository_id = ${repositoryId}
                  and l.target_kind = 'pull_request'
                  and l.target_ref = ${repositoryPullRequests.number}::text
              )`,
            ),
          )
          .orderBy(repositoryPullRequests.number)
          .limit(limit - commits.length);
  return {
    commits: commits.map((row) => row.sha),
    pulls: pulls.map((row) => row.number),
  };
}

/** 404 and 422 mean the item cannot be read from this repository: record it, move on. */
function unreadable(error: unknown): string | null {
  if (error instanceof GitHubApiError && [404, 410, 422].includes(error.status)) {
    return `GitHub answered ${error.status}`;
  }
  return null;
}

async function fetchDetails(
  deps: HistorySyncDeps,
  repo: RepositoryRow,
  source: RepositoryHistorySource,
  limit: number,
): Promise<number> {
  const { commits, pulls } = await pendingDetails(deps.db, repo.id, limit);
  let fetched = 0;
  for (const sha of commits) {
    const now = nowOf(deps);
    try {
      const parsed = commitSchema.safeParse(await source.getCommit(sha));
      if (!parsed.success) {
        await deps.db
          .update(repositoryCommits)
          .set({ detailsFetchedAt: now, detailsError: "unexpected answer from GitHub" })
          .where(
            and(
              eq(repositoryCommits.repositoryId, repo.id),
              eq(repositoryCommits.sha, sha),
            ),
          );
      } else {
        const files = parsed.data.files ?? [];
        await deps.db
          .update(repositoryCommits)
          .set({
            message: parsed.data.commit.message.slice(0, MAX_MESSAGE_CHARS),
            authorLogin: parsed.data.author,
            committedAt: parsed.data.commit.author?.date
              ? new Date(parsed.data.commit.author.date)
              : null,
            ...(parsed.data.html_url ? { htmlUrl: parsed.data.html_url } : {}),
            changedFiles: files.slice(0, MAX_CHANGED_FILES).map((file) => file.filename),
            changedFileCount: files.length,
            detailsFetchedAt: now,
            detailsError: null,
          })
          .where(
            and(
              eq(repositoryCommits.repositoryId, repo.id),
              eq(repositoryCommits.sha, sha),
            ),
          );
      }
    } catch (raw) {
      const error = toGitHubError(raw);
      const reason = unreadable(error);
      if (reason === null) throw error;
      await deps.db
        .update(repositoryCommits)
        .set({ detailsFetchedAt: now, detailsError: reason })
        .where(
          and(
            eq(repositoryCommits.repositoryId, repo.id),
            eq(repositoryCommits.sha, sha),
          ),
        );
    }
    fetched++;
  }
  for (const number of pulls) {
    const now = nowOf(deps);
    const where = and(
      eq(repositoryPullRequests.repositoryId, repo.id),
      eq(repositoryPullRequests.number, number),
    );
    try {
      const raw = await source.listPullRequestFiles(number, MAX_CHANGED_FILES);
      const files = raw.flatMap((item) => {
        const parsed = fileSchema.safeParse(item);
        return parsed.success ? [parsed.data.filename] : [];
      });
      await deps.db
        .update(repositoryPullRequests)
        .set({
          changedFiles: files,
          changedFileCount: files.length,
          detailsFetchedAt: now,
          detailsError: null,
        })
        .where(where);
    } catch (raw) {
      const error = toGitHubError(raw);
      const reason = unreadable(error);
      if (reason === null) throw error;
      await deps.db
        .update(repositoryPullRequests)
        .set({ detailsFetchedAt: now, detailsError: reason })
        .where(where);
    }
    fetched++;
  }
  return fetched;
}

/** Reads and stores one page (or one batch of details) of history. */
export async function syncHistoryPage(
  deps: HistorySyncDeps,
  repositoryId: number,
  owner: string,
  cursor: HistoryCursor,
): Promise<HistoryStepOutcome> {
  if (deps.openHistorySource === null) return { state: "done", stored: 0 };
  const repo = await holdSyncLease(deps, repositoryId, owner);
  if (!repo) return { state: "stopped", reason: "lease_lost" };
  const incremental = repo.historySyncedAt !== null;
  try {
    const source = await deps.openHistorySource(repo);
    if (cursor.phase === "events") {
      const raw = await source.listIssueEvents({
        page: cursor.page,
        perPage: HISTORY_PER_PAGE,
      });
      const stored = await storeEvents(
        deps.db,
        repo,
        parseIssueEvents(raw, repo.fullName),
      );
      const last =
        raw.length < HISTORY_PER_PAGE ||
        cursor.page >= deps.limits.maxEventPages ||
        // Later syncs: a full page with nothing new means the rest is known.
        (incremental && stored === 0);
      return {
        state: "continue",
        next: last
          ? { phase: "pulls", page: 1, details: cursor.details }
          : { ...cursor, page: cursor.page + 1 },
        stored,
      };
    }
    if (cursor.phase === "pulls") {
      const raw = await source.listPullRequests({
        page: cursor.page,
        perPage: HISTORY_PER_PAGE,
      });
      const pulls = parsePullRequests(raw);
      const stored = await storePullRequests(deps.db, repo, pulls);
      const since = repo.historySyncedAt
        ? repo.historySyncedAt.getTime() - UPDATED_OVERLAP_MS
        : null;
      const reachedKnown =
        since !== null && pulls.some((pr) => pr.updatedAt.getTime() < since);
      const last =
        raw.length < HISTORY_PER_PAGE ||
        cursor.page >= deps.limits.maxPullPages ||
        reachedKnown;
      return {
        state: "continue",
        next: last
          ? { phase: "details", page: 1, details: cursor.details }
          : { ...cursor, page: cursor.page + 1 },
        stored,
      };
    }
    const budget = Math.min(
      deps.limits.detailsPerStep,
      deps.limits.detailsPerSync - cursor.details,
    );
    if (budget <= 0) return { state: "done", stored: 0 };
    const fetched = await fetchDetails(deps, repo, source, budget);
    if (fetched < budget) return { state: "done", stored: fetched };
    return {
      state: "continue",
      next: { ...cursor, page: cursor.page + 1, details: cursor.details + fetched },
      stored: fetched,
    };
  } catch (raw) {
    const error = toGitHubError(raw);
    if (error instanceof GitHubRateLimitError) {
      return { state: "waiting", until: error.resetAt.toISOString() };
    }
    throw error;
  }
}

/** Records a complete history sync. */
export async function finishHistorySync(
  db: Database,
  repositoryId: number,
  owner: string,
  startedAt: string,
): Promise<void> {
  await db
    .update(repositories)
    .set({ historySyncedAt: new Date(startedAt), historySyncError: null })
    .where(
      and(
        eq(repositories.id, repositoryId),
        eq(repositories.issuesSyncWorkflowRunId, owner),
      ),
    );
}

/** Records why history stopped early; the issue sync still completes. */
export async function failHistorySync(
  db: Database,
  repositoryId: number,
  owner: string,
  message: string,
): Promise<void> {
  await db
    .update(repositories)
    .set({ historySyncError: message.slice(0, 300) })
    .where(
      and(
        eq(repositories.id, repositoryId),
        eq(repositories.issuesSyncWorkflowRunId, owner),
      ),
    );
}
