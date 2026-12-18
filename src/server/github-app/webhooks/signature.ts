import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "sha256=";
const HEX_SHA256 = /^[0-9a-f]{64}$/;

/**
 * Checks GitHub's X-Hub-Signature-256 header: "sha256=" followed by the hex
 * HMAC-SHA256 of the exact raw request body, keyed with the webhook secret.
 * The body must be the bytes GitHub sent, before any JSON parsing. The
 * comparison runs in constant time.
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: Uint8Array | string,
  signatureHeader: string | null | undefined,
): boolean {
  if (!secret || !signatureHeader || !signatureHeader.startsWith(PREFIX)) return false;
  const received = signatureHeader.slice(PREFIX.length).toLowerCase();
  if (!HEX_SHA256.test(received)) return false;

  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(received, "hex"), expected);
}

/** Signs a body the way GitHub does. Used by tests and local tooling. */
export function signWebhookBody(secret: string, rawBody: Uint8Array | string): string {
  return PREFIX + createHmac("sha256", secret).update(rawBody).digest("hex");
}
