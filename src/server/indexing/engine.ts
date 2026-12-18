import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";

import type { Database, Executor } from "@/server/db/client";
import {
  githubInstallations,
  indexRunFiles,
  indexRuns,
  repositories,
  repositoryFiles,
  type GitHubInstallationRow,
  type IndexRunRow,
  type RepositoryRow,
} from "@/server/db/schema";
import {
  GitHubApiError,
  GitHubRateLimitError,
  toGitHubError,
} from "@/server/github-api/errors";
import { checkRepositoryEligibility } from "@/server/github-app/repository-policy";
import { planIndexChanges } from "@/server/indexing/diff";
import { EXTRACTOR_VERSION, extractContent } from "@/server/indexing/extract";
import {
  classifyPath,
  policySnapshot,
  type IndexingPolicy,
} from "@/server/indexing/policy";
import { purgeRepositoryIndex, requestIndexRun } from "@/server/indexing/runs";
import type { RepositorySource } from "@/server/indexing/source";
import { TreeTooLargeError, walkTree } from "@/server/indexing/tree";
import type { Logger } from "@/server/shared/logger";

/*
 * The indexing engine: one function per durable step. Each function is
 * idempotent and keeps all of its progress in Postgres, so a step that is
 * retried, or a run that is resumed by a new workflow after a crash, picks
 * up exactly where the last committed write left off.
 *
 * Every write checks, under a row lock, that the run is still active and
 * still owned by the calling workflow run ("owner"). A superseded or
 * cancelled driver stops without touching anything.
 */

export type IndexingDeps = {
  db: Database;
  policy: IndexingPolicy;
  logger: Logger;
  openSource: (input: {
    repository: RepositoryRow;
    installation: GitHubInstallationRow;
  }) => Promise<RepositorySource>;
  /** Starts a workflow for a queued run (used for follow-up runs). */
  dispatch: (indexRunId: number) => Promise<void>;
};

export type StepOutcome =
  | { state: "continue" }
  | { state: "rate_limited"; until: string }
  | { state: "stopped"; reason: StopReason }
  | { state: "done" };

export type StopReason = "superseded" | "cancelled" | "finished";

/** The run cannot succeed; retrying will not help. */
export class IndexingFatalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "IndexingFatalError";
    this.code = code;
  }
}

class RunStoppedError extends Error {
  readonly reason: StopReason;
  constructor(reason: StopReason) {
    super(`Index run stopped: ${reason}`);
    this.name = "RunStoppedError";
    this.reason = reason;
  }
}

/** A run's driver that has not written for this long may be replaced. */
const LEASE_STALE_MS = 10 * 60 * 1000;
/** Transient failures per file before it is marked failed. */
export const MAX_FILE_ATTEMPTS = 3;
const INSERT_CHUNK = 500;
/** Added to a rate-limit reset so the run resumes just after it. */
const RATE_LIMIT_SLACK_MS = 5_000;

type LockedRun = {
  run: IndexRunRow;
  repository: RepositoryRow;
  installation: GitHubInstallationRow | null;
};

async function lockRun(tx: Executor, runId: number): Promise<LockedRun> {
  const [row] = await tx
    .select({
      run: indexRuns,
      repository: repositories,
      installation: githubInstallations,
    })
    .from(indexRuns)
    .innerJoin(repositories, eq(indexRuns.repositoryId, repositories.id))
    .leftJoin(
      githubInstallations,
      eq(repositories.installationId, githubInstallations.id),
    )
    .where(eq(indexRuns.id, runId))
    .for("update", { of: indexRuns });
  if (!row) throw new RunStoppedError("finished");
  return row;
}

function assertOwned(run: IndexRunRow, owner: string) {
  if (run.status === "cancelled") throw new RunStoppedError("cancelled");
  if (run.status !== "running" && run.status !== "queued")
    throw new RunStoppedError("finished");
  if (run.workflowRunId !== owner) throw new RunStoppedError("superseded");
}

/** Runs `fn` with the run locked and ownership verified. */
async function withOwnedRun<T>(
  db: Database,
  runId: number,
  owner: string,
  fn: (tx: Executor, locked: LockedRun) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const locked = await lockRun(tx, runId);
    assertOwned(locked.run, owner);
    const result = await fn(tx, locked);
    await tx
      .update(indexRuns)
      .set({ heartbeatAt: new Date(), updatedAt: new Date() })
      .where(eq(indexRuns.id, runId));
    return result;
  });
}

function summarize(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error";
  return text.slice(0, 500);
}

function rateLimitedUntil(error: GitHubRateLimitError): Date {
  return new Date(
    Math.max(error.resetAt.getTime(), Date.now() + error.retryAfterSeconds * 1000) +
      RATE_LIMIT_SLACK_MS,
  );
}

async function recordRateLimit(db: Database, runId: number, owner: string, until: Date) {
  await withOwnedRun(db, runId, owner, async (tx) => {
    await tx
      .update(indexRuns)
      .set({ rateLimitedUntil: until })
      .where(eq(indexRuns.id, runId));
  });
}

/** Turns stop signals and rate limits into step outcomes; rethrows the rest. */
async function guard(
  deps: IndexingDeps,
  runId: number,
  owner: string,
  fn: () => Promise<StepOutcome>,
): Promise<StepOutcome> {
  try {
    return await fn();
  } catch (raw) {
    if (raw instanceof RunStoppedError) {
      deps.logger.info("indexing.run_stopped", { runId, owner, reason: raw.reason });
      return { state: "stopped", reason: raw.reason };
    }
    const error = toGitHubError(raw);
    if (error instanceof GitHubRateLimitError) {
      const until = rateLimitedUntil(error);
      deps.logger.warn("indexing.rate_limited", {
        runId,
        kind: error.kind,
        until: until.toISOString(),
      });
      try {
        await recordRateLimit(deps.db, runId, owner, until);
      } catch (stopped) {
        if (stopped instanceof RunStoppedError)
          return { state: "stopped", reason: stopped.reason };
        throw stopped;
      }
      return { state: "rate_limited", until: until.toISOString() };
    }
    if (error instanceof TreeTooLargeError) {
      throw new IndexingFatalError("tree_too_large", error.message);
    }
    if (
      error instanceof GitHubApiError &&
      (error.status === 404 || error.status === 403)
    ) {
      // The installation no longer reaches the repository (removed, renamed
      // out of reach, suspended) or the repository is gone.
      throw new IndexingFatalError("repository_unreachable", error.message);
    }
    throw error;
  }
}

function sourceFor(deps: IndexingDeps, locked: LockedRun): Promise<RepositorySource> {
  if (locked.installation === null || locked.installation.deletedAt !== null) {
    throw new IndexingFatalError(
      "installation_missing",
      "The GitHub App installation is gone",
    );
  }
  if (locked.installation.suspendedAt !== null) {
    throw new IndexingFatalError(
      "installation_suspended",
      "The GitHub App installation is suspended",
    );
  }
  return deps.openSource({
    repository: locked.repository,
    installation: locked.installation,
  });
}

/**
 * Step 1: claim the run, re-read the repository from GitHub, enforce
 * decision D1 again, and pin the commit and tree the run will index.
 */
export async function startIndexRun(
  deps: IndexingDeps,
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  return guard(deps, runId, owner, async () => {
    const locked = await deps.db.transaction(async (tx) => {
      const current = await lockRun(tx, runId);
      const { run } = current;
      if (run.status === "cancelled") throw new RunStoppedError("cancelled");
      if (run.status !== "queued" && run.status !== "running")
        throw new RunStoppedError("finished");
      const lastSeen = Math.max(
        run.heartbeatAt?.getTime() ?? 0,
        run.rateLimitedUntil?.getTime() ?? 0,
      );
      const claimable =
        run.workflowRunId === null ||
        run.workflowRunId === owner ||
        Date.now() - lastSeen > LEASE_STALE_MS;
      if (!claimable) throw new RunStoppedError("superseded");
      if (current.repository.selectedAt === null) {
        await tx
          .update(indexRuns)
          .set({ status: "cancelled", errorCode: "not_tracked", finishedAt: new Date() })
          .where(eq(indexRuns.id, runId));
        throw new RunStoppedError("cancelled");
      }
      const now = new Date();
      const [claimed] = await tx
        .update(indexRuns)
        .set({
          status: "running",
          workflowRunId: owner,
          phase: run.phase === "pending" ? "resolving" : run.phase,
          startedAt: run.startedAt ?? now,
          heartbeatAt: now,
          rateLimitedUntil: null,
          updatedAt: now,
        })
        .where(eq(indexRuns.id, runId))
        .returning();
      return { ...current, run: claimed! };
    });

    if (locked.run.phase !== "resolving") return { state: "continue" };

    const source = await sourceFor(deps, locked);
    const metadata = await source.getRepository();
    const eligibility = checkRepositoryEligibility({
      visibility: metadata.visibility,
      archived: metadata.archived,
      removedAt: locked.repository.removedAt,
    });
    if (!eligibility.eligible) {
      await deps.db.transaction(async (tx) => {
        await tx
          .update(repositories)
          .set({
            visibility: metadata.visibility,
            archived: metadata.archived,
            ...(eligibility.reason === "not_public"
              ? { selectedAt: null, selectedByUserId: null }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(repositories.id, locked.repository.id));
        // D1: nothing indexed from a repository that is no longer public is kept.
        if (eligibility.reason === "not_public") {
          await tx
            .update(indexRuns)
            .set({ status: "failed", errorCode: "not_public", finishedAt: new Date() })
            .where(eq(indexRuns.id, runId));
          await purgeRepositoryIndex(tx, [locked.repository.id], "not_public");
        }
      });
      throw new IndexingFatalError(
        eligibility.reason,
        `Repository is not eligible: ${eligibility.reason}`,
      );
    }
    if (metadata.defaultBranch === null) {
      throw new IndexingFatalError(
        "no_default_branch",
        "Repository has no default branch",
      );
    }
    const head = await source.getBranchHead(metadata.defaultBranch);
    const stats = source.stats();

    await withOwnedRun(deps.db, runId, owner, async (tx, current) => {
      await tx
        .update(repositories)
        .set({
          ownerLogin: metadata.ownerLogin,
          name: metadata.name,
          fullName: metadata.fullName,
          htmlUrl: metadata.htmlUrl,
          visibility: metadata.visibility,
          archived: metadata.archived,
          defaultBranch: metadata.defaultBranch,
          description: metadata.description,
          primaryLanguage: metadata.primaryLanguage,
          sizeKb: metadata.sizeKb,
          topics: metadata.topics,
          githubPushedAt: metadata.pushedAt,
          updatedAt: new Date(),
        })
        .where(eq(repositories.id, current.repository.id));
      await tx
        .update(indexRuns)
        .set({
          defaultBranch: metadata.defaultBranch,
          baseCommitSha: current.repository.indexedCommitSha,
          incremental: current.repository.indexedCommitSha !== null,
          observedShaAtStart: current.repository.latestObservedSha,
          // An empty repository has no branch head: index nothing.
          targetCommitSha: head?.commitSha ?? null,
          targetTreeSha: head?.treeSha ?? null,
          policy: policySnapshot(deps.policy),
          phase: head === null ? "finalizing" : "planning",
          githubRequests: sql`${indexRuns.githubRequests} + ${stats.requests}`,
        })
        .where(eq(indexRuns.id, runId));
    });
    return { state: "continue" };
  });
}

/**
 * Step 2: list the pinned tree, filter it, compare it with the stored index
 * and write the work list. Runs once per index run: a retry after the
 * commit sees the new phase and does nothing.
 */
export async function planIndexRun(
  deps: IndexingDeps,
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  return guard(deps, runId, owner, async () => {
    const locked = await withOwnedRun(deps.db, runId, owner, (_tx, current) =>
      Promise.resolve(current),
    );
    if (locked.run.phase !== "planning") return { state: "continue" };
    const treeSha = locked.run.targetTreeSha;
    const commitSha = locked.run.targetCommitSha;
    if (treeSha === null || commitSha === null) {
      throw new IndexingFatalError("no_target", "Run has no target tree");
    }

    const source = await sourceFor(deps, locked);
    const tree = await walkTree(source, treeSha, (name) =>
      deps.policy.excludeDirectories.has(name),
    );
    const stored = await deps.db
      .select({
        path: repositoryFiles.path,
        blobSha: repositoryFiles.blobSha,
        extractorVersion: repositoryFiles.extractorVersion,
      })
      .from(repositoryFiles)
      .where(eq(repositoryFiles.repositoryId, locked.repository.id));
    const plan = planIndexChanges({
      tree: tree.files,
      stored,
      policy: deps.policy,
      extractorVersion: EXTRACTOR_VERSION,
    });
    const storedByPath = new Map(stored.map((file) => [file.path, file]));
    const work = [
      ...plan.added.map((file) => ({ ...file, change: "added" as const })),
      ...plan.modified.map((file) => ({ ...file, change: "modified" as const })),
      ...plan.deleted.map((path) => ({
        path,
        blobSha: storedByPath.get(path)?.blobSha ?? "",
        sizeBytes: 0,
        change: "deleted" as const,
      })),
    ];
    const toFetch = plan.added.length + plan.modified.length;

    await withOwnedRun(deps.db, runId, owner, async (tx) => {
      for (let i = 0; i < work.length; i += INSERT_CHUNK) {
        await tx
          .insert(indexRunFiles)
          .values(
            work.slice(i, i + INSERT_CHUNK).map((item) => ({
              indexRunId: runId,
              path: item.path,
              blobSha: item.blobSha,
              sizeBytes: item.sizeBytes,
              change: item.change,
            })),
          )
          .onConflictDoNothing();
      }
      await tx
        .update(indexRuns)
        .set({
          phase: toFetch > 0 ? "fetching" : "finalizing",
          filesInTree: tree.files.length,
          filesExcluded: plan.excluded,
          filesOverLimit: plan.overLimit,
          filesAdded: plan.added.length,
          filesModified: plan.modified.length,
          filesDeleted: plan.deleted.length,
          filesUnchanged: plan.unchanged,
          filesToFetch: toFetch,
          treeTruncated: tree.truncated,
          githubRequests: sql`${indexRuns.githubRequests} + ${source.stats().requests}`,
          rateLimitedUntil: null,
        })
        .where(eq(indexRuns.id, runId));
    });
    deps.logger.info("indexing.planned", {
      runId,
      repositoryId: locked.repository.id,
      commitSha,
      filesInTree: tree.files.length,
      added: plan.added.length,
      modified: plan.modified.length,
      deleted: plan.deleted.length,
      unchanged: plan.unchanged,
      excluded: plan.excluded,
      overLimit: plan.overLimit,
    });
    return { state: "continue" };
  });
}

type FileResult =
  | {
      path: string;
      kind: "indexed";
      blobSha: string;
      sizeBytes: number;
      text: string;
      sha256: string;
      lineCount: number;
      fetchedBytes: number;
    }
  | {
      path: string;
      kind: "skipped";
      blobSha: string;
      sizeBytes: number;
      reason: string;
      fetchedBytes: number;
    }
  | { path: string; kind: "failed"; permanent: boolean; error: string };

/** Runs `worker` over `items` with at most `limit` in flight; stops starting new ones once `stop()` is true. */
async function pool<T>(
  items: readonly T[],
  limit: number,
  stop: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !stop()) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

/**
 * Step 3 (repeated): download and extract the next batch of pending files.
 * Results are committed together at the end of the batch; a crash mid-batch
 * loses at most one batch of downloads, never index consistency. Content
 * already stored under the same blob SHA (renamed or duplicated files) is
 * copied instead of downloaded.
 */
export async function fetchIndexBatch(
  deps: IndexingDeps,
  runId: number,
  owner: string,
): Promise<StepOutcome & { remaining?: number }> {
  return guard(deps, runId, owner, async () => {
    const locked = await withOwnedRun(deps.db, runId, owner, (_tx, current) =>
      Promise.resolve(current),
    );
    if (locked.run.phase !== "fetching") return { state: "done", remaining: 0 };
    const commitSha = locked.run.targetCommitSha!;
    const repositoryId = locked.repository.id;

    const batch = await deps.db
      .select()
      .from(indexRunFiles)
      .where(
        and(
          eq(indexRunFiles.indexRunId, runId),
          eq(indexRunFiles.status, "pending"),
          ne(indexRunFiles.change, "deleted"),
        ),
      )
      .orderBy(indexRunFiles.path)
      .limit(deps.policy.batchSize);

    if (batch.length === 0) {
      await withOwnedRun(deps.db, runId, owner, async (tx) => {
        await tx
          .update(indexRuns)
          .set({ phase: "finalizing" })
          .where(eq(indexRuns.id, runId));
      });
      return { state: "done", remaining: 0 };
    }

    // Reuse content already indexed under the same blob (renames, copies).
    const reusable = await deps.db
      .select({
        blobSha: repositoryFiles.blobSha,
        status: repositoryFiles.status,
        skipReason: repositoryFiles.skipReason,
        content: repositoryFiles.content,
        contentSha256: repositoryFiles.contentSha256,
        lineCount: repositoryFiles.lineCount,
      })
      .from(repositoryFiles)
      .where(
        and(
          eq(repositoryFiles.repositoryId, repositoryId),
          eq(repositoryFiles.extractorVersion, EXTRACTOR_VERSION),
          inArray(
            repositoryFiles.blobSha,
            batch.map((item) => item.blobSha),
          ),
        ),
      );
    const reuseByBlob = new Map(reusable.map((row) => [row.blobSha, row]));

    const results: FileResult[] = [];
    let rateLimit: GitHubRateLimitError | null = null;
    let reserveHit: Date | null = null;
    let source: RepositorySource | null = null;
    const toDownload = batch.filter((item) => {
      const reused = reuseByBlob.get(item.blobSha);
      if (reused === undefined) return true;
      results.push(
        reused.status === "indexed" && reused.content !== null
          ? {
              path: item.path,
              kind: "indexed",
              blobSha: item.blobSha,
              sizeBytes: item.sizeBytes,
              text: reused.content,
              sha256: reused.contentSha256!,
              lineCount: reused.lineCount ?? 0,
              fetchedBytes: 0,
            }
          : {
              path: item.path,
              kind: "skipped",
              blobSha: item.blobSha,
              sizeBytes: item.sizeBytes,
              reason: reused.skipReason ?? "skipped",
              fetchedBytes: 0,
            },
      );
      return false;
    });

    if (toDownload.length > 0) source = await sourceFor(deps, locked);
    const activeSource = source;
    await pool(
      toDownload,
      deps.policy.fetchConcurrency,
      () => rateLimit !== null || reserveHit !== null,
      async (item) => {
        const budget = activeSource!.stats().rateLimit;
        if (budget !== null && budget.remaining <= deps.policy.rateLimitReserve) {
          reserveHit = budget.resetAt;
          return;
        }
        try {
          const bytes = await activeSource!.getBlob(item.blobSha);
          const extracted = extractContent(bytes);
          results.push(
            extracted.kind === "indexed"
              ? {
                  path: item.path,
                  kind: "indexed",
                  blobSha: item.blobSha,
                  sizeBytes: bytes.byteLength,
                  text: extracted.text,
                  sha256: extracted.sha256,
                  lineCount: extracted.lineCount,
                  fetchedBytes: bytes.byteLength,
                }
              : {
                  path: item.path,
                  kind: "skipped",
                  blobSha: item.blobSha,
                  sizeBytes: bytes.byteLength,
                  reason: extracted.reason,
                  fetchedBytes: bytes.byteLength,
                },
          );
        } catch (raw) {
          const error = toGitHubError(raw);
          if (error instanceof GitHubRateLimitError) {
            rateLimit = error;
            return;
          }
          const permanent =
            error instanceof GitHubApiError &&
            [403, 404, 409, 410, 422].includes(error.status);
          results.push({
            path: item.path,
            kind: "failed",
            permanent,
            error: summarize(error),
          });
        }
      },
    );

    const succeeded = results.filter((result) => result.kind !== "failed").length;
    const transientFailures = results.filter(
      (result) => result.kind === "failed" && !result.permanent,
    ).length;
    if (
      succeeded === 0 &&
      transientFailures > 1 &&
      transientFailures === results.length
    ) {
      // Nothing worked: probably a GitHub outage. Let the step retry with
      // backoff instead of burning every file's attempts.
      throw new Error(`All ${transientFailures} downloads in the batch failed`);
    }

    const pauseUntil =
      rateLimit !== null
        ? rateLimitedUntil(rateLimit)
        : reserveHit !== null
          ? new Date((reserveHit as Date).getTime() + RATE_LIMIT_SLACK_MS)
          : null;

    const remaining = await withOwnedRun(deps.db, runId, owner, async (tx) => {
      const policyFor = (path: string, sizeBytes: number) => {
        const classified = classifyPath(path, Math.max(sizeBytes, 1), {
          ...deps.policy,
          maxFileBytes: Number.MAX_SAFE_INTEGER,
        });
        return classified.included
          ? { language: classified.language, category: classified.category }
          : { language: null, category: "source" as const };
      };
      const rows = results.flatMap((result) => {
        if (result.kind === "failed") return [];
        const { language, category } = policyFor(result.path, result.sizeBytes);
        return [
          {
            repositoryId,
            path: result.path,
            blobSha: result.blobSha,
            sizeBytes: result.sizeBytes,
            language,
            category,
            extractorVersion: EXTRACTOR_VERSION,
            commitSha,
            indexRunId: runId,
            ...(result.kind === "indexed"
              ? {
                  status: "indexed" as const,
                  content: result.text,
                  contentSha256: result.sha256,
                  lineCount: result.lineCount,
                  skipReason: null,
                }
              : {
                  status: "skipped" as const,
                  content: null,
                  contentSha256: null,
                  lineCount: null,
                  skipReason: result.reason,
                }),
          },
        ];
      });
      if (rows.length > 0) {
        await tx
          .insert(repositoryFiles)
          .values(rows)
          .onConflictDoUpdate({
            target: [repositoryFiles.repositoryId, repositoryFiles.path],
            set: {
              blobSha: sql`excluded.blob_sha`,
              sizeBytes: sql`excluded.size_bytes`,
              language: sql`excluded.language`,
              category: sql`excluded.category`,
              extractorVersion: sql`excluded.extractor_version`,
              commitSha: sql`excluded.commit_sha`,
              indexRunId: sql`excluded.index_run_id`,
              status: sql`excluded.status`,
              content: sql`excluded.content`,
              contentSha256: sql`excluded.content_sha256`,
              lineCount: sql`excluded.line_count`,
              skipReason: sql`excluded.skip_reason`,
              updatedAt: new Date(),
            },
          });
        await tx
          .update(indexRunFiles)
          .set({
            status: "done",
            attempts: sql`${indexRunFiles.attempts} + 1`,
            lastError: null,
          })
          .where(
            and(
              eq(indexRunFiles.indexRunId, runId),
              inArray(
                indexRunFiles.path,
                rows.map((row) => row.path),
              ),
            ),
          );
      }
      let failedNow = 0;
      for (const result of results) {
        if (result.kind !== "failed") continue;
        const [updated] = await tx
          .update(indexRunFiles)
          .set({
            attempts: sql`${indexRunFiles.attempts} + 1`,
            lastError: result.error,
            status: result.permanent
              ? "failed"
              : sql`case when ${indexRunFiles.attempts} + 1 >= ${MAX_FILE_ATTEMPTS} then 'failed' else 'pending' end`,
          })
          .where(
            and(eq(indexRunFiles.indexRunId, runId), eq(indexRunFiles.path, result.path)),
          )
          .returning({ status: indexRunFiles.status });
        if (updated?.status === "failed") failedNow++;
      }
      const indexed = results.filter((result) => result.kind === "indexed").length;
      const skipped = results.filter((result) => result.kind === "skipped").length;
      const fetchedBytes = results.reduce(
        (sum, result) => sum + (result.kind === "failed" ? 0 : result.fetchedBytes),
        0,
      );
      await tx
        .update(indexRuns)
        .set({
          filesIndexed: sql`${indexRuns.filesIndexed} + ${indexed}`,
          filesSkipped: sql`${indexRuns.filesSkipped} + ${skipped}`,
          filesFailed: sql`${indexRuns.filesFailed} + ${failedNow}`,
          bytesFetched: sql`${indexRuns.bytesFetched} + ${fetchedBytes}`,
          githubRequests: sql`${indexRuns.githubRequests} + ${source?.stats().requests ?? 0}`,
          rateLimitedUntil: pauseUntil,
        })
        .where(eq(indexRuns.id, runId));
      const [left] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(indexRunFiles)
        .where(
          and(
            eq(indexRunFiles.indexRunId, runId),
            eq(indexRunFiles.status, "pending"),
            ne(indexRunFiles.change, "deleted"),
          ),
        );
      const pending = left?.count ?? 0;
      if (pending === 0) {
        await tx
          .update(indexRuns)
          .set({ phase: "finalizing" })
          .where(eq(indexRuns.id, runId));
      }
      return pending;
    });

    if (pauseUntil !== null) {
      deps.logger.warn("indexing.paused_for_rate_limit", {
        runId,
        until: pauseUntil.toISOString(),
        remaining,
      });
      return { state: "rate_limited", until: pauseUntil.toISOString(), remaining };
    }
    return remaining === 0
      ? { state: "done", remaining }
      : { state: "continue", remaining };
  });
}

/**
 * Step 4: apply deletions, move the repository's indexed commit forward and
 * mark the run completed, all in one transaction. Queues a follow-up run
 * when a push arrived while this one was running.
 */
export async function finalizeIndexRun(
  deps: IndexingDeps,
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  return guard(deps, runId, owner, async () => {
    const followUp = await withOwnedRun(
      deps.db,
      runId,
      owner,
      async (tx, { run, repository }) => {
        if (run.phase !== "finalizing") {
          throw new IndexingFatalError(
            "bad_phase",
            `Cannot finalize a run in phase ${run.phase}`,
          );
        }
        const deletions = await tx
          .select({ path: indexRunFiles.path })
          .from(indexRunFiles)
          .where(
            and(eq(indexRunFiles.indexRunId, runId), eq(indexRunFiles.change, "deleted")),
          );
        for (let i = 0; i < deletions.length; i += INSERT_CHUNK) {
          await tx.delete(repositoryFiles).where(
            and(
              eq(repositoryFiles.repositoryId, repository.id),
              inArray(
                repositoryFiles.path,
                deletions.slice(i, i + INSERT_CHUNK).map((row) => row.path),
              ),
            ),
          );
        }
        // Keep failed work rows of this run for diagnosis; drop the rest, and
        // anything left over from earlier runs of this repository.
        await tx
          .delete(indexRunFiles)
          .where(
            and(eq(indexRunFiles.indexRunId, runId), ne(indexRunFiles.status, "failed")),
          );
        await tx.execute(sql`
        delete from ${indexRunFiles} where index_run_id in (
          select id from ${indexRuns} where repository_id = ${repository.id} and id <> ${runId}
        )`);

        // A push seen after this run pinned its commit needs another run. If
        // there was none, the head the run resolved is the newest known, so
        // it becomes the observed head too (keeps a late, out-of-order push
        // webhook from looking like unindexed work forever).
        const pushedDuringRun =
          repository.latestObservedSha !== null &&
          repository.latestObservedSha !== run.observedShaAtStart &&
          repository.latestObservedSha !== run.targetCommitSha;
        const now = new Date();
        await tx
          .update(repositories)
          .set({
            indexedCommitSha: run.targetCommitSha,
            indexedTreeSha: run.targetTreeSha,
            indexedAt: now,
            ...(pushedDuringRun || run.targetCommitSha === null
              ? {}
              : { latestObservedSha: run.targetCommitSha }),
            updatedAt: now,
          })
          .where(eq(repositories.id, repository.id));
        await tx
          .update(indexRuns)
          .set({
            status: "completed",
            phase: "done",
            finishedAt: now,
            rateLimitedUntil: null,
          })
          .where(eq(indexRuns.id, runId));

        if (!pushedDuringRun || repository.selectedAt === null) return null;
        const next = await requestIndexRun(tx, {
          repositoryId: repository.id,
          trigger: "push",
          requestedSha: repository.latestObservedSha,
        });
        return next.created ? next.run.id : null;
      },
    );

    deps.logger.info("indexing.completed", { runId, followUpRunId: followUp });
    if (followUp !== null) {
      try {
        await deps.dispatch(followUp);
      } catch (error) {
        // The queued row stays; the daily catch-up dispatches it.
        deps.logger.error("indexing.follow_up_dispatch_failed", {
          runId,
          followUp,
          error,
        });
      }
    }
    return { state: "done" };
  });
}

/** Records a run's failure, unless another driver owns it or it already ended. */
export async function failIndexRun(
  deps: IndexingDeps,
  runId: number,
  owner: string,
  failure: { code: string; message: string },
): Promise<void> {
  await deps.db
    .update(indexRuns)
    .set({
      status: "failed",
      errorCode: failure.code.slice(0, 100),
      errorMessage: failure.message.slice(0, 500),
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(indexRuns.id, runId),
        inArray(indexRuns.status, ["queued", "running"]),
        sql`(${indexRuns.workflowRunId} = ${owner} or ${indexRuns.workflowRunId} is null)`,
      ),
    );
  deps.logger.warn("indexing.failed", { runId, owner, code: failure.code });
}
