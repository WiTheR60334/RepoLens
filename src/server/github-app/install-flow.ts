import "server-only";

import type { SignedInUser } from "@/server/auth/session";
import type { Database } from "@/server/db/client";
import { GitHubRateLimitError, toGitHubError } from "@/server/github-api/errors";
import type { GitHubAppConfig } from "@/server/github-app/config";
import {
  buildAuthorizeUrl,
  buildInstallUrl,
  connectInstallation,
  InstallationVerificationError,
  type InstallationGateway,
} from "@/server/github-app/connect-installation";
import {
  createInstallState,
  installStateCookie,
  InstallStateError,
  verifyInstallState,
} from "@/server/github-app/install-state";
import { logger } from "@/server/shared/logger";

/*
 * The GitHub App install flow as plain functions: each takes the request's
 * inputs and returns where to redirect and what to do with the state
 * cookie. Route handlers only translate that into a Response.
 *
 *   /api/github/install                 signed-in user clicks "Connect"
 *     -> github.com/apps/<slug>/installations/new?state=S1
 *   /api/github/installation-callback   GitHub's setup URL (S1 checked)
 *     -> github.com/login/oauth/authorize?state=S2  (S2 carries the ID)
 *   /api/github/authorize-callback      user token proves access, stored
 *     -> /repos?github=connected
 */

/** Result codes shown on the repositories page; never contain user input. */
export type InstallNotice =
  | "connected"
  | "requested"
  | "updated"
  | "cancelled"
  | "sign_in_required"
  | "not_configured"
  | "invalid_request"
  | "invalid_state"
  | "start_from_repolens"
  | "account_mismatch"
  | "not_accessible"
  | "verification_failed"
  | "rate_limited";

export type CookieInstruction =
  | {
      set: {
        name: string;
        value: string;
        options: ReturnType<typeof installStateCookie>["options"];
      };
    }
  | { clear: string }
  | null;

export type FlowResult = { redirectTo: string; cookie: CookieInstruction };

export function noticeUrl(notice: InstallNotice): string {
  return `/repos?github=${notice}`;
}

const toRepos = (
  notice: InstallNotice,
  cookie: CookieInstruction = null,
): FlowResult => ({
  redirectTo: noticeUrl(notice),
  cookie,
});

function parseInstallationId(raw: string | null): number | null {
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function startInstall(config: GitHubAppConfig, user: SignedInUser): FlowResult {
  const { state, nonce } = createInstallState(config.stateSecret, {
    purpose: "install",
    userId: user.id,
  });
  const cookie = installStateCookie(config.secureCookies);
  return {
    redirectTo: buildInstallUrl(config, state),
    cookie: { set: { name: cookie.name, value: nonce, options: cookie.options } },
  };
}

/** GitHub's setup URL, hit after the App is installed or its access changed. */
export function handleSetupCallback(input: {
  config: GitHubAppConfig;
  user: SignedInUser | null;
  params: URLSearchParams;
  cookieNonce: string | undefined;
}): FlowResult {
  const { config, user, params } = input;
  const cookieName = installStateCookie(config.secureCookies).name;
  const setupAction = params.get("setup_action");
  const state = params.get("state");

  // An organization member asked an owner to approve the install. There
  // is no installation yet; the installation webhook arrives on approval.
  if (setupAction === "request") return toRepos("requested", { clear: cookieName });
  if (user === null) return toRepos("sign_in_required");

  if (state === null) {
    // Access changed from GitHub's settings page, or the App was installed
    // from github.com rather than from RepoLens. Webhooks keep the stored
    // repository list current; linking an account needs the RepoLens flow.
    return toRepos(setupAction === "update" ? "updated" : "start_from_repolens");
  }

  const installationId = parseInstallationId(params.get("installation_id"));
  if (
    installationId === null ||
    (setupAction !== "install" && setupAction !== "update")
  ) {
    return toRepos("invalid_request", { clear: cookieName });
  }

  try {
    verifyInstallState(config.stateSecret, state, {
      purpose: "install",
      userId: user.id,
      cookieNonce: input.cookieNonce,
    });
  } catch (error) {
    if (!(error instanceof InstallStateError)) throw error;
    logger.warn("github.install.invalid_state", {
      step: "setup",
      reason: error.reason,
      userId: user.id,
    });
    return toRepos("invalid_state", { clear: cookieName });
  }

  // installation_id can be forged, so it is not stored yet. Ask the user to
  // authorize the App; the resulting user token proves (or disproves) that
  // they can access this installation.
  const next = createInstallState(config.stateSecret, {
    purpose: "authorize",
    userId: user.id,
    installationId,
  });
  const cookie = installStateCookie(config.secureCookies);
  return {
    redirectTo: buildAuthorizeUrl(config, next.state),
    cookie: { set: { name: cookie.name, value: next.nonce, options: cookie.options } },
  };
}

/** The App's user-authorization callback: verify, then store. */
export async function handleAuthorizeCallback(input: {
  config: GitHubAppConfig;
  user: SignedInUser | null;
  params: URLSearchParams;
  cookieNonce: string | undefined;
  db: Database;
  gateway: InstallationGateway;
}): Promise<FlowResult> {
  const { config, user, params } = input;
  const clear: CookieInstruction = {
    clear: installStateCookie(config.secureCookies).name,
  };

  if (params.get("error") !== null) return toRepos("cancelled", clear);
  if (user === null) return toRepos("sign_in_required", clear);

  let installationId: number | undefined;
  try {
    ({ installationId } = verifyInstallState(config.stateSecret, params.get("state"), {
      purpose: "authorize",
      userId: user.id,
      cookieNonce: input.cookieNonce,
    }));
  } catch (error) {
    if (!(error instanceof InstallStateError)) throw error;
    logger.warn("github.install.invalid_state", {
      step: "authorize",
      reason: error.reason,
      userId: user.id,
    });
    return toRepos("invalid_state", clear);
  }

  const code = params.get("code");
  if (installationId === undefined || code === null || code.length > 200) {
    return toRepos("invalid_request", clear);
  }

  try {
    const result = await connectInstallation({
      db: input.db,
      gateway: input.gateway,
      userId: user.id,
      githubUserId: user.githubUserId,
      githubInstallationId: installationId,
      code,
    });
    logger.info("github.install.connected", {
      userId: user.id,
      githubInstallationId: result.githubInstallationId,
      repositoryCount: result.repositoryCount,
      nonPublicCount: result.nonPublicCount,
    });
    return toRepos("connected", clear);
  } catch (raw) {
    if (raw instanceof InstallationVerificationError) {
      logger.warn("github.install.verification_failed", {
        userId: user.id,
        githubInstallationId: installationId,
        reason: raw.reason,
      });
      const notice: InstallNotice =
        raw.reason === "github_account_mismatch"
          ? "account_mismatch"
          : raw.reason === "installation_not_accessible"
            ? "not_accessible"
            : "verification_failed";
      return toRepos(notice, clear);
    }
    const error = toGitHubError(raw);
    logger.error("github.install.failed", {
      userId: user.id,
      githubInstallationId: installationId,
      error,
    });
    return toRepos(
      error instanceof GitHubRateLimitError ? "rate_limited" : "verification_failed",
      clear,
    );
  }
}
