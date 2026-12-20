import "server-only";

import { createAppAuth } from "@octokit/auth-app";
import { request } from "@octokit/request";

import { createGitHubClient, type GitHubClient } from "@/server/github-api/client";
import {
  READ_ONLY_TOKEN_PERMISSIONS,
  type GitHubAppConfig,
} from "@/server/github-app/config";

type AppAuth = ReturnType<typeof createAppAuth>;

const globalForApp = globalThis as typeof globalThis & {
  __repolensAppAuth?: { key: string; auth: AppAuth };
};

/**
 * One auth instance per server instance. @octokit/auth-app signs the App JWT
 * (valid 10 minutes) and caches installation tokens (valid 1 hour) in memory
 * until shortly before they expire. Tokens are never written to the
 * database or logs.
 */
function getAppAuth(config: GitHubAppConfig): AppAuth {
  const key = `${config.appId}:${config.clientId}:${config.apiBaseUrl}`;
  const cached = globalForApp.__repolensAppAuth;
  if (cached?.key === key) return cached.auth;
  const auth = createAppAuth({
    appId: config.appId,
    privateKey: config.privateKey,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    request: request.defaults({ baseUrl: config.apiBaseUrl }),
  });
  globalForApp.__repolensAppAuth = { key, auth };
  return auth;
}

/** Client authenticated as the App itself (JWT), for /app endpoints. */
export function createAppClient(config: GitHubAppConfig): GitHubClient {
  return createGitHubClient({
    baseUrl: config.apiBaseUrl,
    authStrategy: createAppAuth,
    authOptions: {
      appId: config.appId,
      privateKey: config.privateKey,
      request: request.defaults({ baseUrl: config.apiBaseUrl }),
    },
  });
}

export type InstallationTokenScope = {
  /** Limit the token to these repositories (GitHub repository IDs). */
  repositoryIds?: readonly number[];
  /**
   * Permissions to request; defaults to READ_ONLY_TOKEN_PERMISSIONS. Only
   * the approved-comment token (config.ts) includes a write permission.
   */
  permissions?: Readonly<Record<string, "read" | "write">>;
};

/**
 * Client authenticated as one installation, with a token narrowed to the
 * requested permissions (read-only by default) and, when given, to specific
 * repositories.
 */
export async function createInstallationClient(
  config: GitHubAppConfig,
  githubInstallationId: number,
  scope: InstallationTokenScope = {},
): Promise<GitHubClient> {
  const { token } = await getAppAuth(config)({
    type: "installation",
    installationId: githubInstallationId,
    permissions: { ...(scope.permissions ?? READ_ONLY_TOKEN_PERMISSIONS) },
    ...(scope.repositoryIds ? { repositoryIds: [...scope.repositoryIds] } : {}),
  });
  return createGitHubClient({ auth: token, baseUrl: config.apiBaseUrl });
}
