import "server-only";

import { getServerEnv, type ServerEnv } from "@/server/env";

export type AuthConfig = {
  secret: string;
  baseUrl: string;
  githubClientId: string;
  githubClientSecret: string;
  /** True when the app is served over HTTPS; cookies are then Secure. */
  secureCookies: boolean;
};

/** GitHub sign-in settings, or null when sign-in is not configured. */
export function getAuthConfig(env: ServerEnv = getServerEnv()): AuthConfig | null {
  if (
    env.BETTER_AUTH_SECRET === undefined ||
    env.BETTER_AUTH_URL === undefined ||
    env.GITHUB_OAUTH_CLIENT_ID === undefined ||
    env.GITHUB_OAUTH_CLIENT_SECRET === undefined
  ) {
    return null;
  }
  return {
    secret: env.BETTER_AUTH_SECRET,
    baseUrl: env.BETTER_AUTH_URL,
    githubClientId: env.GITHUB_OAUTH_CLIENT_ID,
    githubClientSecret: env.GITHUB_OAUTH_CLIENT_SECRET,
    secureCookies: env.BETTER_AUTH_URL.startsWith("https://"),
  };
}
