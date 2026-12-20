import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as schema from "@/server/db/schema";
import {
  auditLog,
  githubInstallations,
  repositories,
  repositoryUserAccess,
  userInstallations,
  users,
  webhookDeliveries,
} from "@/server/db/schema";
import {
  connectInstallation,
  InstallationVerificationError,
  type InstallationGateway,
} from "@/server/github-app/connect-installation";
import {
  findRepositoryForUser,
  listRepositoriesForUser,
  type InstallationSnapshot,
  type RepositorySnapshot,
} from "@/server/github-app/installations";
import {
  ACCESS_REFRESH_AFTER_MS,
  ACCESS_VALID_FOR_MS,
  refreshRepositoryAccess,
  type RepositoryPermissionChecker,
} from "@/server/github-app/repository-access";
import {
  RepositorySelectionError,
  setRepositorySelection,
  type FetchRepository,
} from "@/server/github-app/selection";
import { createDeliveryStore } from "@/server/github-app/webhooks/delivery-store";
import { HANDLERS, type WebhookHandler } from "@/server/github-app/webhooks/handlers";
import { receiveWebhook } from "@/server/github-app/webhooks/receive";

import { silentLogger, WEBHOOK_SECRET, webhookRequest } from "../helpers/webhook-request";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set.");

const pool = new Pool({ connectionString: url, max: 6 });
const db = drizzle({ client: pool, schema });

beforeAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });
});

beforeEach(async () => {
  await pool.query(
    "TRUNCATE webhook_deliveries, user_installations, repositories, github_installations, sessions, accounts, users RESTART IDENTITY CASCADE",
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await pool.end();
});

/** A checker that answers from a table of GitHub permissions by repository ID. */
function fakeChecker(
  permissions: Record<number, "admin" | "write" | "read" | "none">,
  login: string | null = "octocat",
) {
  const checker = {
    loginOf: vi.fn(async () => login),
    permissionOf: vi.fn(
      async (input: { githubRepoId: number }) =>
        permissions[input.githubRepoId] ?? "none",
    ),
  } satisfies RepositoryPermissionChecker;
  return checker;
}

const githubUserId = 500;

function receive(
  request: ReturnType<typeof webhookRequest>,
  handlers: Record<keyof typeof HANDLERS, WebhookHandler> = HANDLERS,
) {
  return receiveWebhook(request, {
    secret: WEBHOOK_SECRET,
    store: createDeliveryStore(db),
    handlers,
    logger: silentLogger().logger,
  });
}

const installationObject = (overrides: Record<string, unknown> = {}) => ({
  id: 9001,
  account: { id: 77, login: "octo-org", type: "Organization" },
  target_type: "Organization",
  repository_selection: "selected",
  permissions: { metadata: "read", contents: "read", issues: "write" },
  events: ["issues", "push"],
  suspended_at: null,
  ...overrides,
});

const repoEntry = (id: number, name: string, isPrivate = false) => ({
  id,
  node_id: `R_${id}`,
  name,
  full_name: `octo-org/${name}`,
  private: isPrivate,
});

const fullRepo = (id: number, name: string, overrides: Record<string, unknown> = {}) => ({
  ...repoEntry(id, name),
  visibility: "public",
  html_url: `https://github.com/octo-org/${name}`,
  default_branch: "main",
  archived: false,
  owner: { login: "octo-org" },
  ...overrides,
});

const installationCreated = {
  action: "created",
  installation: installationObject(),
  repositories: [
    repoEntry(1, "api"),
    repoEntry(2, "web"),
    repoEntry(3, "secret-sauce", true),
  ],
};

async function createUser(id = "user-1") {
  await db.insert(users).values({ id, name: id, email: `${id}@example.test` });
  return id;
}

async function repoRows() {
  return db.select().from(repositories).orderBy(repositories.githubRepoId);
}

describe("webhooks: installation events", () => {
  it("stores the installation and its repositories, marking private ones", async () => {
    const response = await receive(webhookRequest("installation", installationCreated));
    expect(response.body).toMatchObject({
      result: "processed",
      outcome: "installation.created",
    });

    const [installation] = await db.select().from(githubInstallations);
    expect(installation).toMatchObject({
      githubInstallationId: 9001,
      accountLogin: "octo-org",
      accountType: "Organization",
      repositorySelection: "selected",
      deletedAt: null,
    });
    const repos = await repoRows();
    expect(repos.map((repo) => [repo.fullName, repo.visibility])).toEqual([
      ["octo-org/api", "public"],
      ["octo-org/web", "public"],
      ["octo-org/secret-sauce", "private"],
    ]);
  });

  it("adds and removes repositories from installation_repositories events", async () => {
    await receive(webhookRequest("installation", installationCreated));
    await receive(
      webhookRequest("installation_repositories", {
        action: "added",
        installation: installationObject(),
        repository_selection: "selected",
        repositories_added: [repoEntry(4, "docs")],
        repositories_removed: [],
      }),
    );
    await receive(
      webhookRequest("installation_repositories", {
        action: "removed",
        installation: installationObject(),
        repository_selection: "selected",
        repositories_added: [],
        repositories_removed: [repoEntry(2, "web")],
      }),
    );
    const repos = await repoRows();
    expect(repos.map((repo) => [repo.name, repo.removedAt === null])).toEqual([
      ["api", true],
      ["web", false],
      ["secret-sauce", true],
      ["docs", true],
    ]);
  });

  it("creates the installation if installation_repositories arrives first", async () => {
    await receive(
      webhookRequest("installation_repositories", {
        action: "added",
        installation: installationObject(),
        repository_selection: "selected",
        repositories_added: [repoEntry(1, "api")],
        repositories_removed: [],
      }),
    );
    expect(await db.select().from(githubInstallations)).toHaveLength(1);
    expect(await repoRows()).toHaveLength(1);
  });

  it("on uninstall keeps the row, and marks repositories removed and unselected", async () => {
    await receive(webhookRequest("installation", installationCreated));
    await db
      .update(repositories)
      .set({ selectedAt: new Date() })
      .where(eq(repositories.githubRepoId, 1));

    const response = await receive(
      webhookRequest("installation", {
        action: "deleted",
        installation: installationObject(),
      }),
    );
    expect(response.body.outcome).toBe("installation.deleted");
    const [installation] = await db.select().from(githubInstallations);
    expect(installation?.deletedAt).toBeInstanceOf(Date);
    for (const repo of await repoRows()) {
      expect(repo.removedAt).toBeInstanceOf(Date);
      expect(repo.selectedAt).toBeNull();
    }
    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "github.installation.deleted"));
    expect(audit).toHaveLength(1);
  });

  it("records suspension and unsuspension", async () => {
    await receive(webhookRequest("installation", installationCreated));
    await receive(
      webhookRequest("installation", {
        action: "suspend",
        installation: installationObject({ suspended_at: "2026-12-18T09:00:00Z" }),
      }),
    );
    let [row] = await db.select().from(githubInstallations);
    expect(row?.suspendedAt?.toISOString()).toBe("2026-12-18T09:00:00.000Z");
    await receive(
      webhookRequest("installation", {
        action: "unsuspend",
        installation: installationObject(),
      }),
    );
    [row] = await db.select().from(githubInstallations);
    expect(row?.suspendedAt).toBeNull();
  });
});

describe("webhooks: duplicate delivery", () => {
  it("applies a redelivered event once and reports the duplicate", async () => {
    const deliveryId = crypto.randomUUID();
    const first = await receive(
      webhookRequest("installation", installationCreated, { deliveryId }),
    );
    // Something changes between deliveries; a replay must not undo it.
    await db
      .update(repositories)
      .set({ selectedAt: new Date() })
      .where(eq(repositories.githubRepoId, 1));
    const second = await receive(
      webhookRequest("installation", installationCreated, { deliveryId }),
    );

    expect(first.body.result).toBe("processed");
    expect(second.body).toEqual({ ok: true, result: "duplicate", outcome: "processed" });
    const [delivery] = await db.select().from(webhookDeliveries);
    expect(delivery).toMatchObject({ deliveryId, status: "processed", attempts: 1 });
    const [api] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 1));
    expect(api?.selectedAt).toBeInstanceOf(Date);
  });

  it("runs the handler exactly once for concurrent copies of one delivery", async () => {
    const deliveryId = crypto.randomUUID();
    const counted = vi.fn<WebhookHandler>((tx, payload) =>
      HANDLERS.installation(tx, payload),
    );
    const handlers = { ...HANDLERS, installation: counted };
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        receive(
          webhookRequest("installation", installationCreated, { deliveryId }),
          handlers,
        ),
      ),
    );
    expect(counted).toHaveBeenCalledTimes(1);
    expect(responses.filter((r) => r.body.result === "processed")).toHaveLength(1);
    expect(responses.filter((r) => r.body.result === "duplicate")).toHaveLength(4);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(1);
  });

  it("rolls back a failed handler's writes and lets a redelivery finish the job", async () => {
    const deliveryId = crypto.randomUUID();
    let attempt = 0;
    const flaky: WebhookHandler = async (tx, payload) => {
      attempt += 1;
      const result = await HANDLERS.installation(tx, payload);
      if (attempt === 1) throw new Error("connection reset");
      return result;
    };
    const handlers = { ...HANDLERS, installation: flaky };

    const failed = await receive(
      webhookRequest("installation", installationCreated, { deliveryId }),
      handlers,
    );
    expect(failed.status).toBe(500);
    // The handler's writes were in the same transaction, so nothing is half-done.
    expect(await db.select().from(githubInstallations)).toHaveLength(0);
    let [delivery] = await db.select().from(webhookDeliveries);
    expect(delivery).toMatchObject({
      status: "failed",
      lastError: "Error: connection reset",
    });

    const retried = await receive(
      webhookRequest("installation", installationCreated, { deliveryId }),
      handlers,
    );
    expect(retried.body.result).toBe("processed");
    [delivery] = await db.select().from(webhookDeliveries);
    expect(delivery).toMatchObject({ status: "processed", attempts: 2, lastError: null });
    expect(await repoRows()).toHaveLength(3);
  });

  it("lets a redelivery take over a delivery abandoned mid-processing", async () => {
    const deliveryId = crypto.randomUUID();
    await db.insert(webhookDeliveries).values({
      deliveryId,
      eventName: "installation",
      payloadSha256: "x",
      status: "processing",
      updatedAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    const response = await receive(
      webhookRequest("installation", installationCreated, { deliveryId }),
    );
    expect(response.body.result).toBe("processed");
  });
});

describe("webhooks: push and issues", () => {
  beforeEach(async () => {
    await receive(webhookRequest("installation", installationCreated));
  });

  it("records the new head of the default branch", async () => {
    const push = (ref: string, after: string) =>
      webhookRequest("push", {
        ref,
        after,
        deleted: false,
        repository: fullRepo(1, "api"),
        installation: { id: 9001 },
      });
    expect((await receive(push("refs/heads/feature", "a".repeat(40)))).body.outcome).toBe(
      "push.not_default_branch",
    );
    expect((await receive(push("refs/heads/main", "b".repeat(40)))).body.outcome).toBe(
      "push.default_branch",
    );
    const [api] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 1));
    expect(api).toMatchObject({
      latestObservedSha: "b".repeat(40),
      defaultBranch: "main",
    });
  });

  it("stores issues and queues triage only for tracked repositories", async () => {
    const issue = () =>
      webhookRequest("issues", {
        action: "opened",
        issue: {
          id: 500,
          number: 5,
          title: "Crash on start",
          body: "The service crashes on start with a null pointer error.",
          state: "open",
          state_reason: null,
          labels: [],
          user: { login: "reporter" },
          html_url: "https://github.com/octo-org/api/issues/5",
          comments: 0,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          closed_at: null,
        },
        repository: fullRepo(1, "api"),
        installation: { id: 9001 },
      });
    expect((await receive(issue())).body.outcome).toBe("issues.repository_not_selected");
    await db
      .update(repositories)
      .set({ selectedAt: new Date() })
      .where(eq(repositories.githubRepoId, 1));
    expect((await receive(issue())).body.outcome).toBe("issues.opened.triage_queued");
  });

  it("keeps tracking a repository that became private, without keeping its payload", async () => {
    await db
      .update(repositories)
      .set({ selectedAt: new Date() })
      .where(eq(repositories.githubRepoId, 1));
    const deliveryId = crypto.randomUUID();
    const response = await receive(
      webhookRequest(
        "push",
        {
          ref: "refs/heads/main",
          after: "e".repeat(40),
          repository: fullRepo(1, "api", { private: true, visibility: "private" }),
          installation: { id: 9001 },
        },
        { deliveryId },
      ),
    );
    expect(response.body).toMatchObject({
      result: "processed",
      outcome: "push.index_queued",
    });
    const [api] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 1));
    expect(api).toMatchObject({ visibility: "private" });
    expect(api?.selectedAt).toBeInstanceOf(Date);
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.deliveryId, deliveryId));
    expect(delivery?.payload).toBeNull();
  });

  it("with PUBLIC_REPOSITORIES_ONLY, untracks a repository whose events show it became private", async () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "true");
    await db
      .update(repositories)
      .set({ selectedAt: new Date() })
      .where(eq(repositories.githubRepoId, 1));
    const deliveryId = crypto.randomUUID();
    const response = await receive(
      webhookRequest(
        "issues",
        {
          action: "opened",
          issue: { id: 501, number: 6 },
          repository: fullRepo(1, "api", { private: true, visibility: "private" }),
          installation: { id: 9001 },
        },
        { deliveryId },
      ),
    );
    expect(response.body).toMatchObject({
      result: "skipped",
      outcome: "issues.repository_not_public",
    });
    const [api] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 1));
    expect(api).toMatchObject({ visibility: "private", selectedAt: null });
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.deliveryId, deliveryId));
    expect(delivery?.payload).toBeNull();
  });

  it("skips events for repositories it has never seen", async () => {
    const response = await receive(
      webhookRequest("push", {
        ref: "refs/heads/main",
        after: "c".repeat(40),
        repository: fullRepo(999, "unknown"),
        installation: { id: 9001 },
      }),
    );
    expect(response.body.outcome).toBe("push.repository_unknown");
  });
});

describe("database rules", () => {
  it("stores access answers only with GitHub's permission levels", async () => {
    await receive(webhookRequest("installation", installationCreated));
    const userId = await createUser();
    const [secret] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 3));
    await expect(
      db.insert(repositoryUserAccess).values({
        userId,
        repositoryId: secret!.id,
        permission: "owner" as "admin",
        checkedAt: new Date(),
      }),
    ).rejects.toThrow();
  });
});

const installationSnapshot: InstallationSnapshot = {
  githubInstallationId: 9001,
  accountId: 77,
  accountLogin: "octo-org",
  accountType: "Organization",
  repositorySelection: "selected",
  permissions: { metadata: "read", contents: "read", issues: "write" },
  events: ["issues", "push"],
  suspendedAt: null,
};

const repoSnapshot = (
  id: number,
  name: string,
  visibility: "public" | "private" = "public",
): RepositorySnapshot => ({
  githubRepoId: id,
  ownerLogin: "octo-org",
  name,
  fullName: `octo-org/${name}`,
  visibility,
  htmlUrl: `https://github.com/octo-org/${name}`,
  defaultBranch: "main",
  archived: false,
});

function fakeGateway(overrides: Partial<InstallationGateway> = {}): InstallationGateway {
  return {
    exchangeCode: vi.fn(async () => "ghu_token"),
    getUserId: vi.fn(async () => 500),
    listUserInstallationIds: vi.fn(async () => [9001]),
    revokeUserToken: vi.fn(async () => {}),
    getInstallation: vi.fn(async () => installationSnapshot),
    listInstallationRepositories: vi.fn(async () => [
      repoSnapshot(1, "api"),
      repoSnapshot(3, "secret-sauce", "private"),
    ]),
    ...overrides,
  };
}

describe("installation callback handling", () => {
  it("stores a verified installation, links the user and writes an audit entry", async () => {
    const userId = await createUser();
    const gateway = fakeGateway();
    const result = await connectInstallation({
      db,
      gateway,
      userId,
      githubUserId: 500,
      githubInstallationId: 9001,
      code: "code",
    });
    expect(result).toEqual({
      githubInstallationId: 9001,
      accountLogin: "octo-org",
      repositoryCount: 2,
      nonPublicCount: 1,
    });
    expect(gateway.revokeUserToken).toHaveBeenCalledWith("ghu_token");
    expect(await db.select().from(userInstallations)).toHaveLength(1);
    // The private repository appears once GitHub confirms this user can read it.
    let listed = await listRepositoriesForUser(db, userId);
    expect(listed.map((repo) => repo.fullName)).toEqual(["octo-org/api"]);
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "read" }) },
      { id: userId, githubUserId },
    );
    listed = await listRepositoriesForUser(db, userId);
    expect(listed.map((repo) => repo.fullName)).toEqual([
      "octo-org/api",
      "octo-org/secret-sauce",
    ]);
    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "github.installation.connected"));
    expect(audit).toHaveLength(1);
  });

  it("is idempotent when the callback is completed twice", async () => {
    const userId = await createUser();
    const input = {
      db,
      userId,
      githubUserId: 500,
      githubInstallationId: 9001,
      code: "code",
    };
    await connectInstallation({ ...input, gateway: fakeGateway() });
    await connectInstallation({ ...input, gateway: fakeGateway() });
    expect(await db.select().from(githubInstallations)).toHaveLength(1);
    expect(await db.select().from(userInstallations)).toHaveLength(1);
    expect(await repoRows()).toHaveLength(2);
  });

  it("matches what webhooks already stored and marks repositories GitHub no longer lists", async () => {
    await receive(webhookRequest("installation", installationCreated));
    const userId = await createUser();
    await connectInstallation({
      db,
      gateway: fakeGateway(),
      userId,
      githubUserId: 500,
      githubInstallationId: 9001,
      code: "code",
    });
    const repos = await repoRows();
    expect(repos.map((repo) => [repo.name, repo.removedAt === null])).toEqual([
      ["api", true],
      ["web", false],
      ["secret-sauce", true],
    ]);
  });

  it("stores nothing when the user cannot access the installation", async () => {
    const userId = await createUser();
    await expect(
      connectInstallation({
        db,
        gateway: fakeGateway({ listUserInstallationIds: vi.fn(async () => [1234]) }),
        userId,
        githubUserId: 500,
        githubInstallationId: 9001,
        code: "code",
      }),
    ).rejects.toBeInstanceOf(InstallationVerificationError);
    expect(await db.select().from(githubInstallations)).toHaveLength(0);
    expect(await db.select().from(userInstallations)).toHaveLength(0);
  });

  it("does not show another user's installation", async () => {
    const owner = await createUser("user-1");
    const other = await createUser("user-2");
    await connectInstallation({
      db,
      gateway: fakeGateway(),
      userId: owner,
      githubUserId: 500,
      githubInstallationId: 9001,
      code: "code",
    });
    expect(await listRepositoriesForUser(db, other)).toEqual([]);
  });
});

describe("repository selection", () => {
  async function connected() {
    const userId = await createUser();
    await connectInstallation({
      db,
      gateway: fakeGateway(),
      userId,
      githubUserId: 500,
      githubInstallationId: 9001,
      code: "code",
    });
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "write" }) },
      { id: userId, githubUserId },
    );
    const repos = await listRepositoriesForUser(db, userId);
    const byName = (name: string) => repos.find((repo) => repo.name === name)!;
    return { userId, api: byName("api"), secret: byName("secret-sauce") };
  }

  const liveFetcher =
    (snapshot: RepositorySnapshot): FetchRepository =>
    async () =>
      snapshot;

  it("tracks a public repository after re-reading it from GitHub, then untracks it", async () => {
    const { userId, api } = await connected();
    const fetchRepository = vi.fn(liveFetcher(repoSnapshot(1, "api")));
    await setRepositorySelection({
      db,
      userId,
      repositoryId: api.id,
      selected: true,
      fetchRepository,
    });
    expect(fetchRepository).toHaveBeenCalledWith(9001, 1);
    let [row] = await db.select().from(repositories).where(eq(repositories.id, api.id));
    expect(row).toMatchObject({ selectedByUserId: userId });
    expect(row?.selectedAt).toBeInstanceOf(Date);

    await setRepositorySelection({
      db,
      userId,
      repositoryId: api.id,
      selected: false,
      fetchRepository,
    });
    [row] = await db.select().from(repositories).where(eq(repositories.id, api.id));
    expect(row?.selectedAt).toBeNull();
    const actions = (await db.select({ action: auditLog.action }).from(auditLog)).map(
      (entry) => entry.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(["repository.selected", "repository.deselected"]),
    );
  });

  it("tracks a private repository the user can read on GitHub", async () => {
    const { userId, secret } = await connected();
    await setRepositorySelection({
      db,
      userId,
      repositoryId: secret.id,
      selected: true,
      fetchRepository: liveFetcher(repoSnapshot(3, "secret-sauce", "private")),
    });
    const [row] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, secret.id));
    expect(row).toMatchObject({ visibility: "private", selectedByUserId: userId });
  });

  it("refuses a private repository the user cannot read on GitHub", async () => {
    const userId = await createUser();
    await connectInstallation({
      db,
      gateway: fakeGateway(),
      userId,
      githubUserId,
      githubInstallationId: 9001,
      code: "code",
    });
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "none" }) },
      { id: userId, githubUserId },
    );
    const [secret] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 3));
    await expect(
      setRepositorySelection({
        db,
        userId,
        repositoryId: secret!.id,
        selected: true,
        fetchRepository: liveFetcher(repoSnapshot(3, "secret-sauce", "private")),
      }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("with PUBLIC_REPOSITORIES_ONLY, refuses a private repository", async () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "true");
    const { userId, secret } = await connected();
    await expect(
      setRepositorySelection({
        db,
        userId,
        repositoryId: secret.id,
        selected: true,
        fetchRepository: liveFetcher(repoSnapshot(3, "secret-sauce", "private")),
      }),
    ).rejects.toMatchObject({ reason: "not_public" });
  });

  it("with PUBLIC_REPOSITORIES_ONLY, refuses a repository that went private since it was stored", async () => {
    vi.stubEnv("PUBLIC_REPOSITORIES_ONLY", "true");
    const { userId, api } = await connected();
    await expect(
      setRepositorySelection({
        db,
        userId,
        repositoryId: api.id,
        selected: true,
        fetchRepository: liveFetcher(repoSnapshot(1, "api", "private")),
      }),
    ).rejects.toBeInstanceOf(RepositorySelectionError);
    const [row] = await db.select().from(repositories).where(eq(repositories.id, api.id));
    expect(row).toMatchObject({ visibility: "private", selectedAt: null });
  });

  it("refuses a repository the user has not connected", async () => {
    const { api } = await connected();
    const stranger = await createUser("user-2");
    await expect(
      setRepositorySelection({
        db,
        userId: stranger,
        repositoryId: api.id,
        selected: true,
        fetchRepository: liveFetcher(repoSnapshot(1, "api")),
      }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("refuses while the installation is suspended", async () => {
    const { userId, api } = await connected();
    await db.update(githubInstallations).set({ suspendedAt: sql`now()` });
    await expect(
      setRepositorySelection({
        db,
        userId,
        repositoryId: api.id,
        selected: true,
        fetchRepository: liveFetcher(repoSnapshot(1, "api")),
      }),
    ).rejects.toMatchObject({ reason: "installation_suspended" });
  });
});

describe("private repository access", () => {
  async function linkedUser(id = "user-1") {
    const userId = await createUser(id);
    await connectInstallation({
      db,
      gateway: fakeGateway(),
      userId,
      githubUserId,
      githubInstallationId: 9001,
      code: "code",
    });
    const [secret] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.githubRepoId, 3));
    return { userId, secretId: secret!.id };
  }

  const visibleNames = async (userId: string, now?: Date) =>
    (await listRepositoriesForUser(db, userId, undefined, now)).map((repo) => repo.name);

  it("asks GitHub about non-public repositories only, with the user's current login", async () => {
    const { userId } = await linkedUser();
    const checker = fakeChecker({ 3: "read" });
    const result = await refreshRepositoryAccess(
      { db, checker },
      { id: userId, githubUserId },
    );
    expect(result).toEqual({ checked: 1, failed: 0 });
    expect(checker.loginOf).toHaveBeenCalledWith(9001, githubUserId);
    expect(checker.permissionOf).toHaveBeenCalledTimes(1);
    expect(checker.permissionOf).toHaveBeenCalledWith({
      githubInstallationId: 9001,
      githubRepoId: 3,
      fullName: "octo-org/secret-sauce",
      login: "octocat",
    });
  });

  it("hides a private repository GitHub says the user cannot read", async () => {
    const { userId, secretId } = await linkedUser();
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "none" }) },
      { id: userId, githubUserId },
    );
    expect(await visibleNames(userId)).toEqual(["api"]);
    expect(await findRepositoryForUser(db, userId, secretId)).toBeNull();
  });

  it("treats a GitHub account that no longer exists as no access", async () => {
    const { userId } = await linkedUser();
    const checker = fakeChecker({ 3: "admin" }, null);
    await refreshRepositoryAccess({ db, checker }, { id: userId, githubUserId });
    expect(checker.permissionOf).not.toHaveBeenCalled();
    expect(await visibleNames(userId)).toEqual(["api"]);
  });

  it("does not ask again until the answer is old, then picks up a revocation", async () => {
    const { userId, secretId } = await linkedUser();
    const start = new Date();
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "read" }), now: () => start },
      { id: userId, githubUserId },
    );
    const soon = new Date(start.getTime() + ACCESS_REFRESH_AFTER_MS / 2);
    const quiet = fakeChecker({ 3: "none" });
    await refreshRepositoryAccess(
      { db, checker: quiet, now: () => soon },
      { id: userId, githubUserId },
    );
    expect(quiet.permissionOf).not.toHaveBeenCalled();
    expect(await visibleNames(userId, soon)).toContain("secret-sauce");

    const later = new Date(start.getTime() + ACCESS_REFRESH_AFTER_MS + 1000);
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "none" }), now: () => later },
      { id: userId, githubUserId },
    );
    expect(await visibleNames(userId, later)).toEqual(["api"]);
    expect(await findRepositoryForUser(db, userId, secretId)).toBeNull();
  });

  it("hides the repository once an answer expires and GitHub cannot be asked", async () => {
    const { userId } = await linkedUser();
    const start = new Date(Date.now() - ACCESS_VALID_FOR_MS - 60_000);
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "read" }), now: () => start },
      { id: userId, githubUserId },
    );
    const failing = {
      loginOf: vi.fn(async () => "octocat"),
      permissionOf: vi.fn(async () => {
        throw new Error("GitHub is down");
      }),
    } satisfies RepositoryPermissionChecker;
    const result = await refreshRepositoryAccess(
      { db, checker: failing, log: silentLogger().logger },
      { id: userId, githubUserId },
    );
    expect(result).toEqual({ checked: 0, failed: 1 });
    expect(await visibleNames(userId)).toEqual(["api"]);
  });

  it("keeps one user's access answer from granting another user", async () => {
    const { userId } = await linkedUser("user-1");
    const other = await createUser("user-2");
    await db.insert(userInstallations).select(
      db
        .select({
          userId: sql<string>`${other}`.as("user_id"),
          installationId: userInstallations.installationId,
          verifiedAt: userInstallations.verifiedAt,
        })
        .from(userInstallations)
        .where(eq(userInstallations.userId, userId)),
    );
    await refreshRepositoryAccess(
      { db, checker: fakeChecker({ 3: "admin" }) },
      { id: userId, githubUserId },
    );
    expect(await visibleNames(userId)).toContain("secret-sauce");
    expect(await visibleNames(other)).toEqual(["api"]);
  });
});
