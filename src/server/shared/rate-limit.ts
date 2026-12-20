import "server-only";

/*
 * A small fixed-window rate limiter kept in memory. It protects shared,
 * scarce resources (the anonymous GitHub quota of the server's IP address)
 * from one client using all of it.
 *
 * Memory is per server instance. On Vercel, Fluid compute reuses an instance
 * across many requests, so this stops casual abuse; a determined attacker
 * spread across instances is the job of a Vercel Firewall rate-limit rule
 * (see docs/deployment.md). The map is bounded so it cannot grow without
 * limit under a flood of distinct keys.
 */

export type RateLimitDecision =
  { allowed: true; remaining: number } | { allowed: false; retryAt: Date };

export type FixedWindowLimiter = {
  /** Counts one hit for the key and says whether it is within the limit. */
  hit(key: string, now?: Date): RateLimitDecision;
  clear(): void;
};

export function createFixedWindowLimiter(options: {
  limit: number;
  windowMs: number;
  /** Most keys remembered; the oldest window is dropped beyond it. */
  maxKeys?: number;
}): FixedWindowLimiter {
  const { limit, windowMs } = options;
  const maxKeys = options.maxKeys ?? 10_000;
  const windows = new Map<string, { startedAt: number; count: number }>();

  return {
    hit(key, now = new Date()) {
      const at = now.getTime();
      let window = windows.get(key);
      if (window === undefined || at - window.startedAt >= windowMs) {
        if (window !== undefined) windows.delete(key);
        if (windows.size >= maxKeys) {
          const oldest = windows.keys().next().value;
          if (oldest !== undefined) windows.delete(oldest);
        }
        window = { startedAt: at, count: 0 };
        // Re-inserted so Map order stays oldest-window first.
        windows.set(key, window);
      }
      if (window.count >= limit) {
        return { allowed: false, retryAt: new Date(window.startedAt + windowMs) };
      }
      window.count += 1;
      return { allowed: true, remaining: limit - window.count };
    },
    clear() {
      windows.clear();
    },
  };
}

/**
 * The client's IP address from proxy headers. On Vercel both headers are set
 * by the platform and cannot be supplied by the client. Elsewhere they can be
 * forged, so the result is only good enough for abuse limits, never for
 * authorization.
 */
export function clientIpFrom(headers: Headers): string | null {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded ? forwarded.slice(0, 64) : null;
}
