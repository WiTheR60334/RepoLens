import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";

import { getAuthConfig, type AuthConfig } from "@/server/auth/config";
import { getDb } from "@/server/db/client";
import * as schema from "@/server/db/schema";

function createAuth(config: AuthConfig) {
  return betterAuth({
    appName: "RepoLens",
    baseURL: config.baseUrl,
    secret: config.secret,
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      usePlural: true,
      schema: {
        users: schema.users,
        sessions: schema.sessions,
        accounts: schema.accounts,
        verifications: schema.verifications,
      },
    }),
    // GitHub is the only way in (decision D2). The OAuth App asks only for
    // read:user and user:email: no repository scopes, so the token can read
    // public data for the demo (decision D3) and nothing private.
    socialProviders: {
      github: {
        clientId: config.githubClientId,
        clientSecret: config.githubClientSecret,
      },
    },
    emailAndPassword: { enabled: false },
    account: {
      // Stored GitHub tokens are encrypted with BETTER_AUTH_SECRET.
      encryptOAuthTokens: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      useSecureCookies: config.secureCookies,
      database: { generateId: () => crypto.randomUUID() },
    },
    telemetry: { enabled: false },
    // Lets Server Actions that call auth.api set cookies through next/headers.
    plugins: [nextCookies()],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as typeof globalThis & { __repolensAuth?: Auth };

/** The Better Auth instance, or null when GitHub sign-in is not configured. */
export function getAuth(): Auth | null {
  if (globalForAuth.__repolensAuth) return globalForAuth.__repolensAuth;
  const config = getAuthConfig();
  if (config === null) return null;
  globalForAuth.__repolensAuth = createAuth(config);
  return globalForAuth.__repolensAuth;
}
