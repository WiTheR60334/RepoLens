import { describe, expect, it } from "vitest";

import { describeDatabaseHealth } from "@/lib/health-display";

describe("describeDatabaseHealth", () => {
  it("describes a healthy database", () => {
    expect(describeDatabaseHealth({ status: "up", latencyMs: 14 })).toEqual({
      label: "Connected",
      detail: "Responded in 14 ms",
      tone: "positive",
    });
  });

  it("explains a timeout, including Neon cold starts", () => {
    const display = describeDatabaseHealth({
      status: "down",
      latencyMs: 3000,
      reason: "timeout",
    });
    expect(display.tone).toBe("negative");
    expect(display.detail).toMatch(/3000 ms/);
    expect(display.detail).toMatch(/wake/);
  });

  it("points to configuration when unreachable", () => {
    const display = describeDatabaseHealth({
      status: "down",
      latencyMs: 2,
      reason: "unreachable",
    });
    expect(display.label).toBe("Unavailable");
    expect(display.detail).toMatch(/DATABASE_URL/);
  });
});
