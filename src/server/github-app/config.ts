import "server-only";

import { getServerEnv, type ServerEnv } from "@/server/env";

export type GitHubAppConfig = {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  webhookSecret: string;
  /** Public origin, used to build the App's user-authorization callback URL. */
  baseUrl: string;
  /** Signs install state; derived per purpose from BETTER_AUTH_SECRET. */
  stateSecret: string;
  /** True when the app is served over HTTPS; cookies are then Secure. */
  secureCookies: boolean;
  /** GitHub REST API origin (GITHUB_API_URL), normally https://api.github.com. */
  apiBaseUrl: string;
};

export const DEFAULT_GITHUB_API_URL = "https://api.github.com";

/** GitHub App settings, or null when the App is not configured. */
export function getGitHubAppConfig(
  env: ServerEnv = getServerEnv(),
): GitHubAppConfig | null {
  if (
    env.GITHUB_APP_ID === undefined ||
    env.GITHUB_APP_SLUG === undefined ||
    env.GITHUB_APP_CLIENT_ID === undefined ||
    env.GITHUB_APP_CLIENT_SECRET === undefined ||
    env.GITHUB_APP_PRIVATE_KEY === undefined ||
    env.GITHUB_APP_WEBHOOK_SECRET === undefined ||
    env.BETTER_AUTH_SECRET === undefined ||
    env.BETTER_AUTH_URL === undefined
  ) {
    return null;
  }
  return {
    appId: env.GITHUB_APP_ID,
    slug: env.GITHUB_APP_SLUG,
    clientId: env.GITHUB_APP_CLIENT_ID,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
    webhookSecret: env.GITHUB_APP_WEBHOOK_SECRET,
    baseUrl: env.BETTER_AUTH_URL,
    stateSecret: env.BETTER_AUTH_SECRET,
    secureCookies: env.BETTER_AUTH_URL.startsWith("https://"),
    apiBaseUrl: env.GITHUB_API_URL ?? DEFAULT_GITHUB_API_URL,
  };
}

/**
 * The repository permissions RepoLens needs to read, and the only ones it
 * asks for when it mints an installation token for reading. The App
 * registration additionally grants Issues: write, used only by
 * COMMENT_TOKEN_PERMISSIONS below.
 */
export const READ_ONLY_TOKEN_PERMISSIONS = {
  metadata: "read",
  contents: "read",
  issues: "read",
} as const;

/**
 * Investigations (Stage 5) also read pull requests and their changed files.
 * Still read-only; the App registration already grants Pull requests: read.
 */
export const INVESTIGATION_TOKEN_PERMISSIONS = {
  ...READ_ONLY_TOKEN_PERMISSIONS,
  pull_requests: "read",
} as const;

/**
 * Stage 7: posting a comment that a person approved. The only token with a
 * write permission; it is minted per approval, narrowed to the one
 * repository, and used for a single comment (plus a read of the issue's
 * comments to check whether an earlier attempt already posted it). A unit
 * test keeps "write" out of every other server file.
 */
export const COMMENT_TOKEN_PERMISSIONS = {
  metadata: "read",
  issues: "write",
} as const;
