import { describe, expect, it } from "vitest";

import {
  signWebhookBody,
  verifyWebhookSignature,
} from "@/server/github-app/webhooks/signature";

// Test vector from GitHub's "Validating webhook deliveries" documentation.
const DOC_SECRET = "It's a Secret to Everybody";
const DOC_BODY = "Hello, World!";
const DOC_SIGNATURE =
  "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

const secret = "test-webhook-secret-0123456789";
const body = JSON.stringify({ action: "opened", issue: { id: 1, number: 1 } });

describe("verifyWebhookSignature", () => {
  it("matches GitHub's documented test vector", () => {
    expect(signWebhookBody(DOC_SECRET, DOC_BODY)).toBe(DOC_SIGNATURE);
    expect(verifyWebhookSignature(DOC_SECRET, DOC_BODY, DOC_SIGNATURE)).toBe(true);
  });

  it("accepts a correct signature over the raw bytes", () => {
    const bytes = new TextEncoder().encode(body);
    expect(verifyWebhookSignature(secret, bytes, signWebhookBody(secret, body))).toBe(
      true,
    );
  });

  it("accepts upper-case hex", () => {
    const signature = signWebhookBody(secret, body);
    expect(
      verifyWebhookSignature(secret, body, `sha256=${signature.slice(7).toUpperCase()}`),
    ).toBe(true);
  });

  it("rejects a body changed after signing, even by whitespace", () => {
    const signature = signWebhookBody(secret, body);
    expect(verifyWebhookSignature(secret, `${body} `, signature)).toBe(false);
    expect(
      verifyWebhookSignature(
        secret,
        JSON.stringify(JSON.parse(body), null, 2),
        signature,
      ),
    ).toBe(false);
  });

  it("rejects a signature made with another secret", () => {
    expect(
      verifyWebhookSignature(
        secret,
        body,
        signWebhookBody("another-secret-0123456789", body),
      ),
    ).toBe(false);
  });

  it.each([
    ["missing header", null],
    ["empty header", ""],
    ["SHA-1 header format", "sha1=0123456789abcdef0123456789abcdef01234567"],
    ["no prefix", "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"],
    ["truncated digest", "sha256=757107ea0eb2509fc2"],
    ["non-hex digest", `sha256=${"z".repeat(64)}`],
    ["digest with trailing data", `${DOC_SIGNATURE}00`],
  ])("rejects %s", (_label, header) => {
    expect(verifyWebhookSignature(DOC_SECRET, DOC_BODY, header)).toBe(false);
  });

  it("rejects everything when the secret is empty", () => {
    expect(verifyWebhookSignature("", body, signWebhookBody("", body))).toBe(false);
  });
});
