import "server-only";

import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { cache } from "react";

import { getAuth } from "@/server/auth/auth";
import { getDb } from "@/server/db/client";
import { accounts } from "@/server/db/schema";
import { getGitHubAppConfig } from "@/server/github-app/config";
import {
  createRepositoryPermissionChecker,
  refreshRepositoryAccess,
} from "@/server/github-app/repository-access";
import { logger } from "@/server/shared/logger";

export type SignedInUser = {
  id: string;
  name: string;
  image: string | null;
  /** Numeric GitHub user ID from the linked GitHub account. */
  githubUserId: number;
  /** Better Auth's row ID for the linked GitHub account. */
  githubAccountRowId: string;
};

/** The signed-in user for this request, or null. Reads request headers. */
export async function getSignedInUser(): Promise<SignedInUser | null> {
  const auth = getAuth();
  if (auth === null) return null;

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;

  const [account] = await getDb()
    .select({ id: accounts.id, accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.userId, session.user.id), eq(accounts.providerId, "github")))
    .limit(1);
  const githubUserId = Number(account?.accountId);
  if (account === undefined || !Number.isSafeInteger(githubUserId)) {
    logger.warn("auth.session.github_account_missing", { userId: session.user.id });
    return null;
  }

  await refreshAccessOncePerRequest(session.user.id, githubUserId);

  return {
    id: session.user.id,
    name: session.user.name,
    image: session.user.image ?? null,
    githubUserId,
    githubAccountRowId: account.id,
  };
}

/**
 * Re-asks GitHub about the user's access to private repositories whose last
 * answer is getting old, before anything reads them (repository-access.ts).
 * Every page and action that shows repository data finds the user through
 * getSignedInUser, so this is the one place it has to happen. React's cache
 * runs it once per server request however often the user is looked up.
 * Failures are logged and never block the request: an answer that cannot
 * be renewed expires, and the private repository is hidden.
 */
const refreshAccessOncePerRequest = cache(
  async (userId: string, githubUserId: number): Promise<void> => {
    const config = getGitHubAppConfig();
    if (config === null) return;
    try {
      await refreshRepositoryAccess(
        { db: getDb(), checker: createRepositoryPermissionChecker(config) },
        { id: userId, githubUserId },
      );
    } catch (error) {
      logger.warn("github.repository_access.refresh_failed", { userId, error });
    }
  },
);

/**
 * The signed-in user's GitHub OAuth token (decision D3), decrypted by Better
 * Auth. Used only for read-only public demo requests; never logged, never
 * sent to the browser.
 */
export async function getUserGitHubToken(user: SignedInUser): Promise<string | null> {
  const auth = getAuth();
  if (auth === null) return null;
  try {
    const result = await auth.api.getAccessToken({
      body: { accountId: user.githubAccountRowId, userId: user.id },
    });
    return result.accessToken ?? null;
  } catch (error) {
    logger.warn("auth.github_token.unavailable", { userId: user.id, error });
    return null;
  }
}
