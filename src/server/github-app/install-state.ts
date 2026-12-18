import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Signed, expiring state for the GitHub App install flow.
 *
 * The flow has two GitHub round trips (install, then user authorization),
 * and each carries its own state. A state is bound to:
 * - the RepoLens user who started the flow,
 * - a random nonce that is also stored in an HttpOnly cookie, so the state
 *   only works in the browser that started the flow,
 * - a purpose, so an install state cannot be replayed as an authorize state,
 * - for the authorize step, the installation ID being verified.
 *
 * Format: `v1.<base64url JSON>.<base64url HMAC-SHA256>`.
 */

export type InstallStatePurpose = "install" | "authorize";

export type InstallStatePayload = {
  purpose: InstallStatePurpose;
  userId: string;
  nonce: string;
  /** Expiry, seconds since the epoch. */
  expiresAt: number;
  /** Set on authorize states: the installation being verified. */
  installationId?: number;
};

export const INSTALL_STATE_TTL_SECONDS = 15 * 60;

export type InstallStateFailure =
  | "malformed"
  | "bad_signature"
  | "expired"
  | "wrong_purpose"
  | "wrong_user"
  | "nonce_mismatch";

export class InstallStateError extends Error {
  readonly reason: InstallStateFailure;
  constructor(reason: InstallStateFailure) {
    super(`Invalid install state: ${reason}`);
    this.name = "InstallStateError";
    this.reason = reason;
  }
}

function stateKey(secret: string): Buffer {
  // Domain separation: the same root secret also signs Better Auth
  // sessions, so derive a key used for nothing else.
  return createHmac("sha256", secret).update("repolens/github-install-state/v1").digest();
}

function sign(secret: string, body: string): string {
  return createHmac("sha256", stateKey(secret)).update(body).digest("base64url");
}

export function createNonce(): string {
  return randomBytes(32).toString("base64url");
}

export function createInstallState(
  secret: string,
  input: Omit<InstallStatePayload, "expiresAt" | "nonce"> & { nonce?: string },
  now: Date = new Date(),
): { state: string; nonce: string } {
  const nonce = input.nonce ?? createNonce();
  const payload: InstallStatePayload = {
    purpose: input.purpose,
    userId: input.userId,
    nonce,
    expiresAt: Math.floor(now.getTime() / 1000) + INSTALL_STATE_TTL_SECONDS,
    ...(input.installationId !== undefined
      ? { installationId: input.installationId }
      : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { state: `v1.${body}.${sign(secret, body)}`, nonce };
}

function isPayload(value: unknown): value is InstallStatePayload {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.purpose === "install" || v.purpose === "authorize") &&
    typeof v.userId === "string" &&
    typeof v.nonce === "string" &&
    typeof v.expiresAt === "number" &&
    (v.installationId === undefined ||
      (typeof v.installationId === "number" && Number.isSafeInteger(v.installationId)))
  );
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks a state from GitHub's redirect. Throws InstallStateError with the
 * first failed check; the signature is checked before anything in the
 * payload is trusted.
 */
export function verifyInstallState(
  secret: string,
  state: string | null | undefined,
  expected: {
    purpose: InstallStatePurpose;
    userId: string;
    /** Nonce from the HttpOnly cookie, or undefined if the cookie is gone. */
    cookieNonce: string | undefined;
  },
  now: Date = new Date(),
): InstallStatePayload {
  const parts = (state ?? "").split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    throw new InstallStateError("malformed");
  }
  const [, body, signature] = parts as [string, string, string];
  if (!safeEqual(signature, sign(secret, body))) {
    throw new InstallStateError("bad_signature");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new InstallStateError("malformed");
  }
  if (!isPayload(payload)) throw new InstallStateError("malformed");

  if (payload.expiresAt * 1000 <= now.getTime()) throw new InstallStateError("expired");
  if (payload.purpose !== expected.purpose) throw new InstallStateError("wrong_purpose");
  if (!safeEqual(payload.userId, expected.userId))
    throw new InstallStateError("wrong_user");
  if (
    expected.cookieNonce === undefined ||
    !safeEqual(payload.nonce, expected.cookieNonce)
  ) {
    throw new InstallStateError("nonce_mismatch");
  }
  return payload;
}

/** HttpOnly cookie holding the flow's nonce. */
export function installStateCookie(secure: boolean) {
  return {
    // __Host- pins the cookie to this exact origin over HTTPS.
    name: secure ? "__Host-repolens-gh-install" : "repolens-gh-install",
    options: {
      httpOnly: true,
      secure,
      // Lax: sent on GitHub's top-level redirect back to us, not on
      // cross-site subrequests.
      sameSite: "lax" as const,
      path: "/",
      maxAge: INSTALL_STATE_TTL_SECONDS,
    },
  };
}
