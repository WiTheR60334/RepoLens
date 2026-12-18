import { afterEach, describe, expect, it, vi } from "vitest";

import { databaseHealthSchema } from "@/lib/schemas/health";
import { checkDatabase } from "@/server/health/check-database";

function fakeClock(...readings: number[]) {
  let index = 0;
  return () => readings[Math.min(index++, readings.length - 1)] ?? 0;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("checkDatabase", () => {
  it("reports up with the measured latency when the probe resolves", async () => {
    const result = await checkDatabase(async () => {}, { clock: fakeClock(100, 112.4) });
    expect(result).toEqual({ status: "up", latencyMs: 12 });
    expect(databaseHealthSchema.parse(result)).toEqual(result);
  });

  it("reports down/unreachable and logs the error when the probe rejects", async () => {
    const warn = vi.fn();
    const failure = new Error("connect ECONNREFUSED 10.0.0.5:5432");
    const result = await checkDatabase(() => Promise.reject(failure), {
      clock: fakeClock(0, 4),
      logger: { warn },
    });
    expect(result).toEqual({ status: "down", latencyMs: 4, reason: "unreachable" });
    expect(warn).toHaveBeenCalledWith("health.database.down", {
      reason: "unreachable",
      error: failure,
    });
    // The public result carries no driver message or hostname.
    expect(JSON.stringify(result)).not.toContain("10.0.0.5");
  });

  it("reports down/timeout when the probe hangs past the timeout", async () => {
    vi.useFakeTimers();
    const pending = checkDatabase(() => new Promise<void>(() => {}), {
      timeoutMs: 50,
      clock: fakeClock(0, 50),
    });
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toEqual({
      status: "down",
      latencyMs: 50,
      reason: "timeout",
    });
  });

  it("clears its timer after a fast probe", async () => {
    vi.useFakeTimers();
    await checkDatabase(async () => {}, { timeoutMs: 1_000 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
