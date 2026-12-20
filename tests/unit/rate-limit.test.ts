import { describe, expect, it } from "vitest";

import { clientIpFrom, createFixedWindowLimiter } from "@/server/shared/rate-limit";

describe("createFixedWindowLimiter", () => {
  const start = new Date("2026-12-20T12:00:00Z");
  const at = (ms: number) => new Date(start.getTime() + ms);

  it("allows up to the limit per key and window, then says when to retry", () => {
    const limiter = createFixedWindowLimiter({ limit: 2, windowMs: 60_000 });
    expect(limiter.hit("a", at(0))).toEqual({ allowed: true, remaining: 1 });
    expect(limiter.hit("a", at(1_000))).toEqual({ allowed: true, remaining: 0 });
    expect(limiter.hit("a", at(2_000))).toEqual({ allowed: false, retryAt: at(60_000) });
    // Another key has its own window.
    expect(limiter.hit("b", at(2_000))).toEqual({ allowed: true, remaining: 1 });
  });

  it("starts a new window once the old one has passed", () => {
    const limiter = createFixedWindowLimiter({ limit: 1, windowMs: 60_000 });
    limiter.hit("a", at(0));
    expect(limiter.hit("a", at(59_999)).allowed).toBe(false);
    expect(limiter.hit("a", at(60_000))).toEqual({ allowed: true, remaining: 0 });
  });

  it("forgets the oldest key beyond maxKeys instead of growing", () => {
    const limiter = createFixedWindowLimiter({ limit: 1, windowMs: 60_000, maxKeys: 2 });
    limiter.hit("a", at(0));
    limiter.hit("b", at(0));
    limiter.hit("c", at(0));
    // "a" was dropped, so it starts afresh.
    expect(limiter.hit("a", at(1)).allowed).toBe(true);
    expect(limiter.hit("c", at(1)).allowed).toBe(false);
  });
});

describe("clientIpFrom", () => {
  it("prefers x-real-ip, then the first x-forwarded-for address", () => {
    expect(clientIpFrom(new Headers({ "x-real-ip": "203.0.113.5" }))).toBe("203.0.113.5");
    expect(
      clientIpFrom(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" })),
    ).toBe("198.51.100.7");
    expect(clientIpFrom(new Headers())).toBeNull();
  });
});
