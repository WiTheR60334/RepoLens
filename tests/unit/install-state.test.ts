import { describe, expect, it } from "vitest";

import {
  createInstallState,
  INSTALL_STATE_TTL_SECONDS,
  installStateCookie,
  InstallStateError,
  verifyInstallState,
} from "@/server/github-app/install-state";

const secret = "s".repeat(40);
const now = new Date("2026-12-18T10:00:00Z");

function issue(overrides: Partial<Parameters<typeof createInstallState>[1]> = {}) {
  return createInstallState(
    secret,
    { purpose: "install", userId: "user-1", ...overrides },
    now,
  );
}

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InstallStateError) return error.reason;
    throw error;
  }
  return "accepted";
}

describe("install state", () => {
  it("round-trips for the same user, purpose and browser", () => {
    const { state, nonce } = issue();
    const payload = verifyInstallState(
      secret,
      state,
      { purpose: "install", userId: "user-1", cookieNonce: nonce },
      now,
    );
    expect(payload).toMatchObject({ purpose: "install", userId: "user-1", nonce });
  });

  it("carries the installation ID on authorize states", () => {
    const { state, nonce } = issue({ purpose: "authorize", installationId: 12345 });
    const payload = verifyInstallState(
      secret,
      state,
      { purpose: "authorize", userId: "user-1", cookieNonce: nonce },
      now,
    );
    expect(payload.installationId).toBe(12345);
  });

  it("uses a fresh random nonce each time", () => {
    expect(issue().nonce).not.toBe(issue().nonce);
  });

  it("rejects a state whose payload was edited", () => {
    const { state, nonce } = issue();
    const [version, body, signature] = state.split(".");
    const payload = JSON.parse(Buffer.from(body!, "base64url").toString());
    payload.userId = "attacker";
    const forged = `${version}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          forged,
          { purpose: "install", userId: "attacker", cookieNonce: nonce },
          now,
        ),
      ),
    ).toBe("bad_signature");
  });

  it("rejects a state signed with another secret", () => {
    const { state, nonce } = createInstallState(
      "x".repeat(40),
      { purpose: "install", userId: "user-1" },
      now,
    );
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "install", userId: "user-1", cookieNonce: nonce },
          now,
        ),
      ),
    ).toBe("bad_signature");
  });

  it("rejects an expired state", () => {
    const { state, nonce } = issue();
    const later = new Date(now.getTime() + INSTALL_STATE_TTL_SECONDS * 1000 + 1);
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "install", userId: "user-1", cookieNonce: nonce },
          later,
        ),
      ),
    ).toBe("expired");
  });

  it("rejects an install state replayed as an authorize state", () => {
    const { state, nonce } = issue();
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "authorize", userId: "user-1", cookieNonce: nonce },
          now,
        ),
      ),
    ).toBe("wrong_purpose");
  });

  it("rejects a state issued to another user", () => {
    const { state, nonce } = issue();
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "install", userId: "user-2", cookieNonce: nonce },
          now,
        ),
      ),
    ).toBe("wrong_user");
  });

  it("rejects a state used from another browser (no or wrong cookie)", () => {
    const { state } = issue();
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "install", userId: "user-1", cookieNonce: undefined },
          now,
        ),
      ),
    ).toBe("nonce_mismatch");
    expect(
      reasonOf(() =>
        verifyInstallState(
          secret,
          state,
          { purpose: "install", userId: "user-1", cookieNonce: issue().nonce },
          now,
        ),
      ),
    ).toBe("nonce_mismatch");
  });

  it.each([null, "", "v1", "v2.a.b", "v1..sig", "v1.body.", "not-a-state"])(
    "rejects malformed state %j",
    (state) => {
      expect(
        reasonOf(() =>
          verifyInstallState(
            secret,
            state,
            { purpose: "install", userId: "user-1", cookieNonce: "n" },
            now,
          ),
        ),
      ).toBe("malformed");
    },
  );

  it("uses a __Host- HttpOnly, Lax cookie over HTTPS", () => {
    const cookie = installStateCookie(true);
    expect(cookie.name.startsWith("__Host-")).toBe(true);
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
  });
});
