import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  boolean,
} from "drizzle-orm/pg-core";

import { users } from "./auth";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/**
 * One row per GitHub App installation, created or updated from installation
 * webhooks and from the verified install callback. Holds no credentials:
 * installation tokens are minted on demand and kept in memory only.
 */
export const githubInstallations = pgTable(
  "github_installations",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    githubInstallationId: bigint("github_installation_id", { mode: "number" })
      .notNull()
      .unique(),
    accountId: bigint("account_id", { mode: "number" }).notNull(),
    accountLogin: text("account_login").notNull(),
    /** "User" or "Organization". */
    accountType: text("account_type").notNull(),
    /** "all" or "selected", as chosen on GitHub. */
    repositorySelection: text("repository_selection").notNull(),
    permissions: jsonb("permissions")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    events: jsonb("events").$type<string[]>().notNull().default([]),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    /** Set when the App is uninstalled; the row is kept for the audit trail. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    check(
      "github_installations_repository_selection_check",
      sql`${table.repositorySelection} in ('all', 'selected')`,
    ),
  ],
);

/**
 * Which RepoLens users may manage an installation. A row is written only
 * after GitHub confirms, with a user token, that the user can access the
 * installation.
 */
export const userInstallations = pgTable(
  "user_installations",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => githubInstallations.id, { onDelete: "cascade" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.installationId] }),
    index("user_installations_installation_idx").on(table.installationId),
  ],
);

/**
 * Repositories an installation can reach. `selectedAt` marks the ones a user
 * chose to track in RepoLens. Which visibilities may be selected is a policy
 * setting (decision D1, src/server/github-app/repository-policy.ts); who may
 * see a non-public one is checked per person (`repository_user_access`).
 */
export const repositories = pgTable(
  "repositories",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    githubRepoId: bigint("github_repo_id", { mode: "number" }).notNull().unique(),
    /** How RepoLens reaches the repository. Only "github_app" is stored today. */
    mode: text("mode").notNull().default("github_app"),
    installationId: bigint("installation_id", { mode: "number" }).references(
      () => githubInstallations.id,
      { onDelete: "set null" },
    ),
    ownerLogin: text("owner_login").notNull(),
    name: text("name").notNull(),
    fullName: text("full_name").notNull(),
    /** "public", "private" or "internal". */
    visibility: text("visibility").notNull(),
    /** Unknown until fetched from the API; webhooks do not always include it. */
    defaultBranch: text("default_branch"),
    archived: boolean("archived").notNull().default(false),
    htmlUrl: text("html_url").notNull(),
    /** Latest default-branch head seen in a push webhook. */
    latestObservedSha: text("latest_observed_sha"),
    /** Head of the last completed index run. */
    indexedCommitSha: text("indexed_commit_sha"),
    /** Root tree of `indexed_commit_sha`; equal trees mean nothing to re-index. */
    indexedTreeSha: text("indexed_tree_sha"),
    indexedAt: timestamp("indexed_at", { withTimezone: true }),
    /** Metadata refreshed from GitHub at the start of every index run. */
    description: text("description"),
    primaryLanguage: text("primary_language"),
    /** GitHub's size estimate in KB (whole history, not the default branch). */
    sizeKb: integer("size_kb"),
    topics: jsonb("topics").$type<string[]>(),
    githubPushedAt: timestamp("github_pushed_at", { withTimezone: true }),
    /**
     * Issue sync (Stage 4). `issues_synced_at` is when the last complete sync
     * started; the next sync asks GitHub only for issues updated since then.
     * The workflow run ID is the lease of a sync in progress.
     */
    issuesSyncedAt: timestamp("issues_synced_at", { withTimezone: true }),
    issuesSyncWorkflowRunId: text("issues_sync_workflow_run_id"),
    issuesSyncStartedAt: timestamp("issues_sync_started_at", { withTimezone: true }),
    issuesSyncHeartbeatAt: timestamp("issues_sync_heartbeat_at", { withTimezone: true }),
    issuesSyncError: text("issues_sync_error"),
    /**
     * History sync: issue events (reopens, closing and referencing commits)
     * and pull requests, read after the issues by the same sync and lease.
     * When the last complete history sync started.
     */
    historySyncedAt: timestamp("history_synced_at", { withTimezone: true }),
    /** Why the last history sync stopped early; issues were still synced. */
    historySyncError: text("history_sync_error"),
    selectedAt: timestamp("selected_at", { withTimezone: true }),
    selectedByUserId: text("selected_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Set when the installation loses access (repo removed or App uninstalled). */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("repositories_installation_idx").on(table.installationId),
    check("repositories_mode_check", sql`${table.mode} in ('github_app')`),
    check(
      "repositories_visibility_check",
      sql`${table.visibility} in ('public', 'private', 'internal')`,
    ),
  ],
);

export const REPOSITORY_PERMISSIONS = ["admin", "write", "read", "none"] as const;
export type RepositoryPermission = (typeof REPOSITORY_PERMISSIONS)[number];

/**
 * What GitHub last said about one person's access to one non-public
 * repository. Linking an installation is not enough to see a private
 * repository: GitHub is asked again, with an installation token, at most
 * every few minutes while the person uses RepoLens, and a row older than
 * the validity window counts as no access. Public repositories need no row.
 */
export const repositoryUserAccess = pgTable(
  "repository_user_access",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    permission: text("permission").$type<RepositoryPermission>().notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.repositoryId] }),
    index("repository_user_access_repository_idx").on(table.repositoryId),
    check(
      "repository_user_access_permission_check",
      sql`${table.permission} in ('admin', 'write', 'read', 'none')`,
    ),
  ],
);

export const WEBHOOK_DELIVERY_STATUSES = [
  "processing",
  "processed",
  "skipped",
  "failed",
] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/**
 * Inbox of signature-verified GitHub webhook deliveries, keyed by GitHub's
 * delivery GUID so a redelivery is recognised and not processed twice.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    deliveryId: text("delivery_id").primaryKey(),
    eventName: text("event_name").notNull(),
    action: text("action"),
    githubInstallationId: bigint("github_installation_id", { mode: "number" }),
    githubRepoId: bigint("github_repo_id", { mode: "number" }),
    /** SHA-256 of the raw body, to spot a reused delivery ID with other content. */
    payloadSha256: text("payload_sha256").notNull(),
    /** Null when the payload was not kept (private repository, D1). */
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    status: text("status").$type<WebhookDeliveryStatus>().notNull(),
    attempts: integer("attempts").notNull().default(1),
    /** Short machine-readable result, e.g. "installation.created". */
    outcome: text("outcome"),
    /** Error name and message of the last failed attempt; no stack traces. */
    lastError: text("last_error"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("webhook_deliveries_status_idx").on(table.status, table.receivedAt),
    index("webhook_deliveries_installation_idx").on(table.githubInstallationId),
    check(
      "webhook_deliveries_status_check",
      sql`${table.status} in ('processing', 'processed', 'skipped', 'failed')`,
    ),
  ],
);

export type GitHubInstallationRow = typeof githubInstallations.$inferSelect;
export type RepositoryRow = typeof repositories.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
