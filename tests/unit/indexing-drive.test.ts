import { describe, expect, it, vi } from "vitest";

import { driveIndexRun, type IndexRunSteps } from "@/server/indexing/drive";
import type { StepOutcome } from "@/server/indexing/engine";

function steps(overrides: Partial<IndexRunSteps> = {}) {
  const calls: string[] = [];
  const outcome = (name: string, value: StepOutcome = { state: "continue" }) =>
    vi.fn(async () => {
      calls.push(name);
      return value;
    });
  let batches = 0;
  const base: IndexRunSteps = {
    start: outcome("start"),
    plan: outcome("plan"),
    fetchBatch: vi.fn(async () => {
      calls.push("fetch");
      batches++;
      return batches < 3
        ? { state: "continue" as const, remaining: 1 }
        : { state: "done" as const };
    }),
    finalize: outcome("finalize", { state: "done" }),
    sleepUntil: vi.fn(async (until: string) => {
      calls.push(`sleep ${until}`);
    }),
    ...overrides,
  };
  return { steps: base, calls };
}

describe("driveIndexRun", () => {
  it("runs start, plan, batches until done, then finalize", async () => {
    const { steps: s, calls } = steps();
    expect(await driveIndexRun(s)).toBe("completed");
    expect(calls).toEqual(["start", "plan", "fetch", "fetch", "fetch", "finalize"]);
  });

  it("sleeps until a rate limit resets, then repeats the same step", async () => {
    let first = true;
    const { steps: s, calls } = steps({
      plan: async () => {
        calls.push("plan");
        if (first) {
          first = false;
          return { state: "rate_limited", until: "2026-12-18T07:00:00.000Z" };
        }
        return { state: "continue" };
      },
    });
    expect(await driveIndexRun(s)).toBe("completed");
    expect(calls.slice(0, 4)).toEqual([
      "start",
      "plan",
      "sleep 2026-12-18T07:00:00.000Z",
      "plan",
    ]);
  });

  it("stops quietly when the run is superseded or cancelled", async () => {
    const { steps: s, calls } = steps({
      start: async () => ({ state: "stopped", reason: "superseded" }),
    });
    expect(await driveIndexRun(s)).toBe("superseded");
    expect(calls).toEqual([]);
    const { steps: t } = steps({
      fetchBatch: async () => ({ state: "stopped", reason: "cancelled" }),
    });
    expect(await driveIndexRun(t)).toBe("cancelled");
  });

  it("lets step errors propagate so the workflow can mark the run failed", async () => {
    const { steps: s } = steps({
      plan: async () => {
        throw new Error("boom");
      },
    });
    await expect(driveIndexRun(s)).rejects.toThrow("boom");
  });
});
