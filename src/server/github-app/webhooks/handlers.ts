import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";
import type { z } from "zod";

import type { Executor } from "@/server/db/client";
import { auditLog, repositories } from "@/server/db/schema";
import { toGitHubId } from "@/server/github-api/ids";
import { installationSnapshotFromGitHub } from "@/server/github-app/connect-installation";
import {
  findInstallation,
  markInstallationDeleted,
  markRepositoriesRemoved,
  replaceInstallationRepositories,
  repositorySnapshotFromGitHub,
  upsertInstallation,
  upsertRepositories,
} from "@/server/github-app/installations";
import {
  installationEventSchema,
  installationRepositoriesEventSchema,
  issuesEventSchema,
  pushEventSchema,
  type webhookRepositorySchema,
} from "@/server/github-app/webhooks/payloads";
import type { HandlerResult } from "@/server/github-app/webhooks/delivery-store";
import { purgeRepositoryIndex, requestIndexRun } from "@/server/indexing/runs";

/*
 * Webhook event handlers. Each runs inside the delivery's transaction and
 * only writes to the database: no GitHub calls, no AI, nothing slow, so the
 * endpoint answers well inside GitHub's 10-second window. Every write is an
 * upsert or a guarded update, so re-running a handler is harmless.
 */

export const SUPPORTED_EVENTS = [
  "installation",
  "installation_repositories",
  "issues",
  "push",
] as const;
export type SupportedEvent = (typeof SUPPORTED_EVENTS)[number];

export function isSupportedEvent(name: string): name is SupportedEvent {
  return (SUPPORTED_EVENTS as readonly string[]).includes(name);
}

export type WebhookHandler = (tx: Executor, payload: unknown) => Promise<HandlerResult>;

const skipped = (outcome: string): HandlerResult => ({ status: "skipped", outcome });
const processed = (outcome: string): HandlerResult => ({ status: "processed", outcome });

async function handleInstallation(tx: Executor, raw: unknown): Promise<HandlerResult> {
  const event = installationEventSchema.parse(raw);
  const githubInstallationId = toGitHubId(event.installation.id);
  const outcome = `installation.${event.action}`;

  switch (event.action) {
    case "created": {
      const row = await upsertInstallation(
        tx,
        installationSnapshotFromGitHub(event.installation),
      );
      await replaceInstallationRepositories(
        tx,
        row.id,
        (event.repositories ?? []).map(repositorySnapshotFromGitHub),
      );
      return processed(outcome);
    }
    case "new_permissions_accepted":
    case "unsuspend":
    case "suspend": {
      const snapshot = installationSnapshotFromGitHub(event.installation);
      if (event.action === "suspend" && snapshot.suspendedAt === null) {
        snapshot.suspendedAt = new Date();
      }
      if (event.action === "unsuspend") snapshot.suspendedAt = null;
      await upsertInstallation(tx, snapshot);
      return processed(outcome);
    }
    case "deleted": {
      const row = await markInstallationDeleted(tx, githubInstallationId);
      if (row === null) return skipped("installation.unknown");
      await tx.insert(auditLog).values({
        actor: "github",
        action: "github.installation.deleted",
        targetType: "github_installation",
        targetId: String(githubInstallationId),
        metadata: { accountLogin: row.accountLogin },
      });
      return processed(outcome);
    }
    default:
      return skipped(`${outcome}.ignored`);
  }
}

async function handleInstallationRepositories(
  tx: Executor,
  raw: unknown,
): Promise<HandlerResult> {
  const event = installationRepositoriesEventSchema.parse(raw);
  // The event carries the whole installation, so an installation we missed
  // (or that arrived out of order) is created here.
  const snapshot = installationSnapshotFromGitHub(event.installation);
  snapshot.repositorySelection = event.repository_selection;
  const row = await upsertInstallation(tx, snapshot);

  await upsertRepositories(
    tx,
    row.id,
    event.repositories_added.map(repositorySnapshotFromGitHub),
  );
  await markRepositoriesRemoved(
    tx,
    row.id,
    event.repositories_removed.map((repo) => toGitHubId(repo.id)),
  );
  return processed(`installation_repositories.${event.action}`);
}

/**
 * Updates a stored repository from an event's repository object. Returns the
 * row only if the repository is known and still reachable through this
 * installation. A repository that is no longer public loses its selection.
 */
async function refreshKnownRepository(
  tx: Executor,
  githubInstallationId: number,
  repo: z.infer<typeof webhookRepositorySchema>,
) {
  const installation = await findInstallation(tx, githubInstallationId);
  if (installation === null || installation.deletedAt !== null) return null;
  const snapshot = repositorySnapshotFromGitHub(repo);
  const isPublic = snapshot.visibility === "public";
  const [row] = await tx
    .update(repositories)
    .set({
      fullName: snapshot.fullName,
      name: snapshot.name,
      ownerLogin: snapshot.ownerLogin,
      visibility: snapshot.visibility,
      htmlUrl: snapshot.htmlUrl,
      ...(snapshot.defaultBranch !== undefined
        ? { defaultBranch: snapshot.defaultBranch }
        : {}),
      ...(snapshot.archived !== undefined ? { archived: snapshot.archived } : {}),
      ...(isPublic ? {} : { selectedAt: null, selectedByUserId: null }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(repositories.githubRepoId, snapshot.githubRepoId),
        eq(repositories.installationId, installation.id),
        isNull(repositories.removedAt),
      ),
    )
    .returning();
  // D1: nothing indexed from a repository that is no longer public is kept.
  if (row && !isPublic) await purgeRepositoryIndex(tx, [row.id], "not_public");
  return row ?? null;
}

async function handlePush(tx: Executor, raw: unknown): Promise<HandlerResult> {
  const event = pushEventSchema.parse(raw);
  const row = await refreshKnownRepository(
    tx,
    toGitHubId(event.installation.id),
    event.repository,
  );
  if (row === null) return skipped("push.repository_unknown");
  if (row.visibility !== "public") return skipped("push.repository_not_public");

  const defaultBranch = event.repository.default_branch ?? row.defaultBranch;
  if (
    event.deleted ||
    defaultBranch === null ||
    event.ref !== `refs/heads/${defaultBranch}`
  ) {
    return skipped("push.not_default_branch");
  }
  await tx
    .update(repositories)
    .set({ latestObservedSha: event.after, updatedAt: sql`now()` })
    .where(eq(repositories.id, row.id));
  if (row.selectedAt === null) return processed("push.default_branch");
  // Queue an incremental index run (or join the one already active, which
  // queues a follow-up when it sees the new head). Dispatched after commit.
  const { run, created } = await requestIndexRun(tx, {
    repositoryId: row.id,
    trigger: "push",
    requestedSha: event.after,
  });
  return {
    status: "processed",
    outcome: created ? "push.index_queued" : "push.index_already_active",
    indexRunIds: [run.id],
  };
}

/** Issue actions RepoLens will analyse from Stage 3 on. */
const ISSUE_ACTIONS = new Set(["opened", "edited", "reopened", "closed"]);

async function handleIssues(tx: Executor, raw: unknown): Promise<HandlerResult> {
  const event = issuesEventSchema.parse(raw);
  const row = await refreshKnownRepository(
    tx,
    toGitHubId(event.installation.id),
    event.repository,
  );
  if (row === null) return skipped("issues.repository_unknown");
  if (row.visibility !== "public") return skipped("issues.repository_not_public");
  if (row.selectedAt === null) return skipped("issues.repository_not_selected");
  if (!ISSUE_ACTIONS.has(event.action)) return skipped(`issues.${event.action}.ignored`);
  // The verified delivery is stored with its payload. Stage 3 turns it into
  // durable workflow work; nothing else happens to it yet.
  return processed(`issues.${event.action}.recorded`);
}

export const HANDLERS: Record<SupportedEvent, WebhookHandler> = {
  installation: handleInstallation,
  installation_repositories: handleInstallationRepositories,
  issues: handleIssues,
  push: handlePush,
};
