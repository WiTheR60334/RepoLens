import { describe, expect, it, vi } from "vitest";

import type { SignedInUser } from "@/server/auth/session";
import type { Database } from "@/server/db/client";
import type { GitHubAppConfig } from "@/server/github-app/config";
import type { InstallationGateway } from "@/server/github-app/connect-installation";
import {
  handleAuthorizeCallback,
  handleSetupCallback,
  startInstall,
} from "@/server/github-app/install-flow";
import { createInstallState } from "@/server/github-app/install-state";

const config: GitHubAppConfig = {
  appId: "1",
  slug: "repolens-test",
  clientId: "Iv1.client",
  clientSecret: "client-secret",
  privateKey: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
  webhookSecret: "w".repeat(32),
  baseUrl: "https://repolens.test",
  stateSecret: "s".repeat(40),
  secureCookies: true,
  apiBaseUrl: "https://api.github.com",
};

const user: SignedInUser = {
  id: "user-1",
  name: "Octo",
  image: null,
  githubUserId: 500,
  githubAccountRowId: "acc-1",
};

const params = (values: Record<string, string>) => new URLSearchParams(values);

/** A database that fails the test if anything tries to write. */
const untouchableDb = {
  transaction: () => {
    throw new Error("database must not be touched");
  },
} as unknown as Database;

function gateway(overrides: Partial<InstallationGateway> = {}) {
  const fake: InstallationGateway = {
    exchangeCode: vi.fn(async () => "ghu_user_token"),
    getUserId: vi.fn(async () => 500),
    listUserInstallationIds: vi.fn(async () => [777]),
    revokeUserToken: vi.fn(async () => {}),
    getInstallation: vi.fn(async () => {
      throw new Error("not expected");
    }),
    listInstallationRepositories: vi.fn(async () => []),
    ...overrides,
  };
  return fake;
}

describe("startInstall", () => {
  it("redirects to the App's install page with a signed state and sets the nonce cookie", () => {
    const result = startInstall(config, user);
    const url = new URL(result.redirectTo);
    expect(url.origin + url.pathname).toBe(
      "https://github.com/apps/repolens-test/installations/new",
    );
    expect(url.searchParams.get("state")).toMatch(/^v1\./);
    expect(result.cookie && "set" in result.cookie && result.cookie.set.name).toBe(
      "__Host-repolens-gh-install",
    );
  });
});

describe("handleSetupCallback", () => {
  function begin() {
    const result = startInstall(config, user);
    const state = new URL(result.redirectTo).searchParams.get("state")!;
    const nonce = result.cookie && "set" in result.cookie ? result.cookie.set.value : "";
    return { state, nonce };
  }

  it("sends a valid install on to GitHub user authorization, carrying the installation ID", () => {
    const { state, nonce } = begin();
    const result = handleSetupCallback({
      config,
      user,
      params: params({ installation_id: "777", setup_action: "install", state }),
      cookieNonce: nonce,
    });
    const url = new URL(result.redirectTo);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("Iv1.client");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://repolens.test/api/github/authorize-callback",
    );
    // A new state, not the install one.
    expect(url.searchParams.get("state")).not.toBe(state);
  });

  it("refuses a state from another browser", () => {
    const { state } = begin();
    const result = handleSetupCallback({
      config,
      user,
      params: params({ installation_id: "777", setup_action: "install", state }),
      cookieNonce: "someone-elses-nonce",
    });
    expect(result.redirectTo).toBe("/repos?github=invalid_state");
  });

  it("refuses a state issued to another user", () => {
    const { state, nonce } = begin();
    const result = handleSetupCallback({
      config,
      user: { ...user, id: "user-2" },
      params: params({ installation_id: "777", setup_action: "install", state }),
      cookieNonce: nonce,
    });
    expect(result.redirectTo).toBe("/repos?github=invalid_state");
  });

  it("does not trust an install that arrives without state", () => {
    const result = handleSetupCallback({
      config,
      user,
      params: params({ installation_id: "777", setup_action: "install" }),
      cookieNonce: undefined,
    });
    expect(result.redirectTo).toBe("/repos?github=start_from_repolens");
  });

  it("acknowledges access changes made on GitHub without linking anything", () => {
    const result = handleSetupCallback({
      config,
      user,
      params: params({ installation_id: "777", setup_action: "update" }),
      cookieNonce: undefined,
    });
    expect(result.redirectTo).toBe("/repos?github=updated");
  });

  it("handles install requests awaiting an organization owner", () => {
    const result = handleSetupCallback({
      config,
      user,
      params: params({ setup_action: "request" }),
      cookieNonce: undefined,
    });
    expect(result.redirectTo).toBe("/repos?github=requested");
  });

  it.each(["abc", "-1", "0", "1e5", "99999999999999999999"])(
    "rejects installation_id %s",
    (installationId) => {
      const { state, nonce } = begin();
      const result = handleSetupCallback({
        config,
        user,
        params: params({
          installation_id: installationId,
          setup_action: "install",
          state,
        }),
        cookieNonce: nonce,
      });
      expect(result.redirectTo).toBe("/repos?github=invalid_request");
    },
  );

  it("requires a signed-in user", () => {
    const result = handleSetupCallback({
      config,
      user: null,
      params: params({
        installation_id: "777",
        setup_action: "install",
        state: "v1.a.b",
      }),
      cookieNonce: undefined,
    });
    expect(result.redirectTo).toBe("/repos?github=sign_in_required");
  });
});

describe("handleAuthorizeCallback", () => {
  function authorizeParams(installationId = 777) {
    const { state, nonce } = createInstallState(config.stateSecret, {
      purpose: "authorize",
      userId: user.id,
      installationId,
    });
    return { params: params({ code: "oauth-code", state }), nonce };
  }

  it("refuses an installation the user cannot access, revokes the token and stores nothing", async () => {
    const { params: p, nonce } = authorizeParams(999);
    const fake = gateway();
    const result = await handleAuthorizeCallback({
      config,
      user,
      params: p,
      cookieNonce: nonce,
      db: untouchableDb,
      gateway: fake,
    });
    expect(result.redirectTo).toBe("/repos?github=not_accessible");
    expect(fake.revokeUserToken).toHaveBeenCalledWith("ghu_user_token");
    expect(fake.getInstallation).not.toHaveBeenCalled();
    expect(result.cookie).toEqual({ clear: "__Host-repolens-gh-install" });
  });

  it("refuses when a different GitHub account authorized than the one signed in", async () => {
    const { params: p, nonce } = authorizeParams();
    const fake = gateway({ getUserId: vi.fn(async () => 501) });
    const result = await handleAuthorizeCallback({
      config,
      user,
      params: p,
      cookieNonce: nonce,
      db: untouchableDb,
      gateway: fake,
    });
    expect(result.redirectTo).toBe("/repos?github=account_mismatch");
    expect(fake.listUserInstallationIds).not.toHaveBeenCalled();
    expect(fake.revokeUserToken).toHaveBeenCalled();
  });

  it("reports a failed code exchange", async () => {
    const { params: p, nonce } = authorizeParams();
    const result = await handleAuthorizeCallback({
      config,
      user,
      params: p,
      cookieNonce: nonce,
      db: untouchableDb,
      gateway: gateway({
        exchangeCode: vi.fn(async () => {
          throw new Error("bad_verification_code");
        }),
      }),
    });
    expect(result.redirectTo).toBe("/repos?github=verification_failed");
  });

  it("rejects an install state presented at the authorize step", async () => {
    const { state, nonce } = createInstallState(config.stateSecret, {
      purpose: "install",
      userId: user.id,
    });
    const fake = gateway();
    const result = await handleAuthorizeCallback({
      config,
      user,
      params: params({ code: "oauth-code", state }),
      cookieNonce: nonce,
      db: untouchableDb,
      gateway: fake,
    });
    expect(result.redirectTo).toBe("/repos?github=invalid_state");
    expect(fake.exchangeCode).not.toHaveBeenCalled();
  });

  it("treats a denied authorization as cancelled", async () => {
    const result = await handleAuthorizeCallback({
      config,
      user,
      params: params({ error: "access_denied" }),
      cookieNonce: undefined,
      db: untouchableDb,
      gateway: gateway(),
    });
    expect(result.redirectTo).toBe("/repos?github=cancelled");
  });
});
