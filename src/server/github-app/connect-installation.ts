import "server-only";

import { deleteToken, exchangeWebFlowCode } from "@octokit/oauth-methods";

import type { Database } from "@/server/db/client";
import { auditLog } from "@/server/db/schema";
import { createGitHubClient } from "@/server/github-api/client";
import { toGitHubError } from "@/server/github-api/errors";
import { toGitHubId } from "@/server/github-api/ids";
import { createAppClient, createInstallationClient } from "@/server/github-app/clients";
import type { GitHubAppConfig } from "@/server/github-app/config";
import {
  linkUserToInstallation,
  replaceInstallationRepositories,
  repositorySnapshotFromGitHub,
  upsertInstallation,
  type InstallationSnapshot,
  type RepositorySnapshot,
} from "@/server/github-app/installations";
import { logger } from "@/server/shared/logger";

/** Where GitHub sends the user after they authorize the App. */
export function authorizeCallbackUrl(config: GitHubAppConfig): string {
  return `${config.baseUrl}/api/github/authorize-callback`;
}

export function buildInstallUrl(config: GitHubAppConfig, state: string): string {
  const url = new URL(`https://github.com/apps/${config.slug}/installations/new`);
  url.searchParams.set("state", state);
  return url.toString();
}

/**
 * GitHub App user authorization. No scopes: a GitHub App's user token is
 * limited by the App's own permissions, and RepoLens uses it for one call.
 */
export function buildAuthorizeUrl(config: GitHubAppConfig, state: string): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", authorizeCallbackUrl(config));
  url.searchParams.set("state", state);
  url.searchParams.set("allow_signup", "false");
  return url.toString();
}

/** Link to change which repositories an installation can reach. */
export function manageInstallationUrl(installation: {
  githubInstallationId: number;
  accountLogin: string;
  accountType: string;
}): string {
  return installation.accountType === "Organization"
    ? `https://github.com/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${installation.githubInstallationId}`
    : `https://github.com/settings/installations/${installation.githubInstallationId}`;
}

/** Everything the connect step needs from GitHub, so tests can fake it. */
export interface InstallationGateway {
  /** Exchanges the authorization code for a short-lived user token. */
  exchangeCode(code: string): Promise<string>;
  getUserId(userToken: string): Promise<number>;
  /** Installation IDs of this App that the token's user can access. */
  listUserInstallationIds(userToken: string): Promise<number[]>;
  revokeUserToken(userToken: string): Promise<void>;
  getInstallation(githubInstallationId: number): Promise<InstallationSnapshot>;
  listInstallationRepositories(
    githubInstallationId: number,
  ): Promise<RepositorySnapshot[]>;
}

export type VerificationFailure =
  "code_exchange_failed" | "github_account_mismatch" | "installation_not_accessible";

export class InstallationVerificationError extends Error {
  readonly reason: VerificationFailure;
  constructor(reason: VerificationFailure) {
    super(`Installation could not be verified: ${reason}`);
    this.name = "InstallationVerificationError";
    this.reason = reason;
  }
}

export type ConnectedInstallation = {
  githubInstallationId: number;
  accountLogin: string;
  repositoryCount: number;
  nonPublicCount: number;
};

/**
 * Verifies and records an installation for a signed-in user.
 *
 * The installation_id in GitHub's redirect can be forged, so it is not
 * trusted. GitHub's guidance is to ask GitHub, with a user token, whether
 * that user can access the installation. The user token comes from the
 * App's user authorization, is used for two read calls, then revoked; it is
 * never stored.
 */
export async function connectInstallation(input: {
  db: Database;
  gateway: InstallationGateway;
  userId: string;
  /** GitHub user ID of the RepoLens account that started the flow. */
  githubUserId: number;
  githubInstallationId: number;
  code: string;
}): Promise<ConnectedInstallation> {
  const { db, gateway } = input;

  let userToken: string;
  try {
    userToken = await gateway.exchangeCode(input.code);
  } catch (error) {
    logger.warn("github.install.code_exchange_failed", { error: toGitHubError(error) });
    throw new InstallationVerificationError("code_exchange_failed");
  }

  try {
    // The GitHub account that authorized must be the one signed in to
    // RepoLens, or a second browser session could link someone else's App.
    const tokenUserId = await gateway.getUserId(userToken);
    if (tokenUserId !== input.githubUserId) {
      throw new InstallationVerificationError("github_account_mismatch");
    }
    const accessible = await gateway.listUserInstallationIds(userToken);
    if (!accessible.includes(input.githubInstallationId)) {
      throw new InstallationVerificationError("installation_not_accessible");
    }
  } finally {
    await gateway.revokeUserToken(userToken).catch((error: unknown) => {
      logger.warn("github.install.user_token_revoke_failed", {
        error: toGitHubError(error),
      });
    });
  }

  const installation = await gateway.getInstallation(input.githubInstallationId);
  const repos = await gateway.listInstallationRepositories(input.githubInstallationId);

  await db.transaction(async (tx) => {
    const row = await upsertInstallation(tx, installation);
    await replaceInstallationRepositories(tx, row.id, repos);
    await linkUserToInstallation(tx, input.userId, row.id);
    await tx.insert(auditLog).values({
      actor: `user:${input.userId}`,
      action: "github.installation.connected",
      targetType: "github_installation",
      targetId: String(input.githubInstallationId),
      metadata: {
        accountLogin: installation.accountLogin,
        repositoryCount: repos.length,
      },
    });
  });

  return {
    githubInstallationId: input.githubInstallationId,
    accountLogin: installation.accountLogin,
    repositoryCount: repos.length,
    nonPublicCount: repos.filter((repo) => repo.visibility !== "public").length,
  };
}

type InstallationResponse = {
  id: number | bigint;
  account: { id: number | bigint; login?: string; slug?: string; type?: string } | null;
  target_type?: string;
  repository_selection: "all" | "selected";
  permissions: Record<string, string | undefined>;
  events: string[];
  suspended_at: string | null;
};

export function installationSnapshotFromGitHub(
  installation: InstallationResponse,
): InstallationSnapshot {
  const account = installation.account;
  if (!account) throw new Error("installation has no account");
  return {
    githubInstallationId: toGitHubId(installation.id),
    accountId: toGitHubId(account.id),
    // Enterprise accounts have a slug instead of a login.
    accountLogin: account.login ?? account.slug ?? String(toGitHubId(account.id)),
    accountType: account.type ?? installation.target_type ?? "User",
    repositorySelection: installation.repository_selection,
    permissions: Object.fromEntries(
      Object.entries(installation.permissions).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    events: installation.events,
    suspendedAt: installation.suspended_at ? new Date(installation.suspended_at) : null,
  };
}

/** The real gateway, talking to github.com. */
export function createInstallationGateway(config: GitHubAppConfig): InstallationGateway {
  return {
    async exchangeCode(code) {
      const { authentication } = await exchangeWebFlowCode({
        clientType: "github-app",
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        code,
        redirectUrl: authorizeCallbackUrl(config),
      });
      return authentication.token;
    },
    async getUserId(userToken) {
      const { data } = await createGitHubClient({
        auth: userToken,
        baseUrl: config.apiBaseUrl,
      }).rest.users.getAuthenticated();
      return toGitHubId(data.id);
    },
    async listUserInstallationIds(userToken) {
      const client = createGitHubClient({ auth: userToken, baseUrl: config.apiBaseUrl });
      const installations = await client.paginate(
        client.rest.apps.listInstallationsForAuthenticatedUser,
        { per_page: 100 },
      );
      return installations.map((installation) => toGitHubId(installation.id));
    },
    async revokeUserToken(userToken) {
      await deleteToken({
        clientType: "github-app",
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        token: userToken,
      });
    },
    async getInstallation(githubInstallationId) {
      const { data } = await createAppClient(config).rest.apps.getInstallation({
        installation_id: githubInstallationId,
      });
      return installationSnapshotFromGitHub(data as InstallationResponse);
    },
    async listInstallationRepositories(githubInstallationId) {
      const client = await createInstallationClient(config, githubInstallationId);
      const repos = await client.paginate(
        client.rest.apps.listReposAccessibleToInstallation,
        {
          per_page: 100,
        },
      );
      return repos.map(repositorySnapshotFromGitHub);
    },
  };
}
