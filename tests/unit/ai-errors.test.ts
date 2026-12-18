import { describe, expect, it } from "vitest";

import {
  AiProviderError,
  classifyHttpError,
  nextPacificMidnight,
  parseGoogleDuration,
  toAiProviderError,
} from "@/server/ai/errors";

const now = new Date("2026-12-18T12:00:00Z");

const body = (details: unknown[], message = "Resource has been exhausted") =>
  JSON.stringify({
    error: { code: 429, status: "RESOURCE_EXHAUSTED", message, details },
  });

describe("parseGoogleDuration", () => {
  it.each([
    ["30s", 30_000],
    ["2970.9s", 2_970_900],
    ["1m30s", 90_000],
    ["1h", 3_600_000],
    ["", null],
    ["soon", null],
    [undefined, null],
  ])("%s → %s", (value, expected) => {
    expect(parseGoogleDuration(value)).toBe(expected);
  });
});

describe("classifyHttpError", () => {
  it("treats a per-minute 429 with RetryInfo as a short rate limit", () => {
    const error = classifyHttpError(
      429,
      body([
        {
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [
            { quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" },
          ],
        },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "17s" },
      ]),
      now,
    );
    expect(error.kind).toBe("rate_limited");
    expect(error.retryAt).toEqual(new Date(now.getTime() + 17_000));
    expect(error.retryable && error.waitable).toBe(true);
  });

  it("treats a per-day quota violation as exhausted quota", () => {
    const error = classifyHttpError(
      429,
      body([
        {
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }],
        },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "40s" },
      ]),
      now,
    );
    expect(error.kind).toBe("quota_exhausted");
    expect(error.retryAt).toEqual(new Date(now.getTime() + 40_000));
  });

  it("uses quotaResetDelay from ErrorInfo for a long reset", () => {
    const error = classifyHttpError(
      429,
      body([
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason: "QUOTA_EXHAUSTED",
          metadata: { quotaResetDelay: "49m30s" },
        },
      ]),
      now,
    );
    expect(error.kind).toBe("quota_exhausted");
    expect(error.retryAt).toEqual(new Date(now.getTime() + 2_970_000));
  });

  it("falls back to Pacific midnight for a daily quota without a delay", () => {
    const error = classifyHttpError(
      429,
      body([{ violations: [{ quotaId: "EmbedContentRequestsPerDay" }] }]),
      now,
    );
    expect(error.kind).toBe("quota_exhausted");
    expect(error.retryAt).toEqual(nextPacificMidnight(now));
  });

  it("treats model capacity as a provider problem, not the account's quota", () => {
    const error = classifyHttpError(
      429,
      body([{ reason: "MODEL_CAPACITY_EXHAUSTED" }]),
      now,
    );
    expect(error.kind).toBe("unavailable");
  });

  it("defaults a bare 429 to a one-minute rate limit", () => {
    const error = classifyHttpError(429, "plain text", now);
    expect(error.kind).toBe("rate_limited");
    expect(error.retryAt).toEqual(new Date(now.getTime() + 60_000));
  });

  it.each([
    [500, "unavailable", true],
    [503, "unavailable", true],
    [408, "timeout", true],
    [401, "auth", false],
    [403, "auth", false],
    [404, "model_not_found", false],
    [400, "invalid_request", false],
  ])("HTTP %s → %s", (status, kind, retryable) => {
    const error = classifyHttpError(
      status,
      JSON.stringify({ error: { message: "x" } }),
      now,
    );
    expect(error.kind).toBe(kind);
    expect(error.retryable).toBe(retryable);
  });

  it("recognises an invalid API key reported as 400", () => {
    const error = classifyHttpError(
      400,
      JSON.stringify({
        error: { message: "API key not valid. Please pass a valid API key." },
      }),
      now,
    );
    expect(error.kind).toBe("auth");
  });

  it("never copies the request or response body beyond the provider's short message", () => {
    const error = classifyHttpError(
      400,
      JSON.stringify({
        error: { message: "bad", details: [{ prompt: "secret prompt" }] },
      }),
      now,
    );
    expect(error.message).not.toContain("secret prompt");
  });
});

describe("nextPacificMidnight", () => {
  it("is the next 00:00 in Los Angeles (plus a minute)", () => {
    // 12:00 UTC on 18 Dec is 04:00 PST; next midnight is 19 Dec 08:00 UTC.
    expect(nextPacificMidnight(now).toISOString()).toBe("2026-12-19T08:01:00.000Z");
  });
});

describe("toAiProviderError", () => {
  it("maps SDK errors with a status", () => {
    const sdkError = Object.assign(new Error(body([], "quota")), { status: 429 });
    expect(toAiProviderError(sdkError, now).kind).toBe("rate_limited");
  });

  it("maps aborts and network failures", () => {
    expect(
      toAiProviderError(Object.assign(new Error("x"), { name: "AbortError" })).kind,
    ).toBe("timeout");
    expect(toAiProviderError(new TypeError("fetch failed")).kind).toBe("unavailable");
  });

  it("passes AiProviderError through", () => {
    const error = new AiProviderError("blocked", "no");
    expect(toAiProviderError(error)).toBe(error);
  });
});
