import { describe, expect, it } from "vitest";

import { driveTriageRun } from "@/server/triage/drive";
import type { TriageStepOutcome } from "@/server/triage/engine";

function scripted(outcomes: Record<string, TriageStepOutcome[]>) {
  const calls: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
    return outcomes[name]?.shift() ?? ({ state: "done" } as const);
  };
  const sleeps: string[] = [];
  return {
    calls,
    sleeps,
    steps: {
      start: step("start"),
      embed: step("embed"),
      classify: step("classify"),
      match: step("match"),
      sleepUntil: async (until: string) => {
        sleeps.push(until);
      },
    },
  };
}

describe("driveTriageRun", () => {
  it("runs the steps in order", async () => {
    const s = scripted({});
    await expect(driveTriageRun(s.steps)).resolves.toBe("completed");
    expect(s.calls).toEqual(["start", "embed", "classify", "match"]);
  });

  it("repeats embedding while there is more to embed", async () => {
    const s = scripted({ embed: [{ state: "continue" }, { state: "continue" }] });
    await driveTriageRun(s.steps);
    expect(s.calls).toEqual(["start", "embed", "embed", "embed", "classify", "match"]);
  });

  it("sleeps until the provider's reset and retries the same step", async () => {
    const until = "2026-12-18T13:00:00.000Z";
    const s = scripted({
      classify: [{ state: "waiting", until, reason: "rate_limited" }],
    });
    await driveTriageRun(s.steps);
    expect(s.sleeps).toEqual([until]);
    expect(s.calls).toEqual(["start", "embed", "classify", "classify", "match"]);
  });

  it("stops when the run is cancelled or taken over", async () => {
    const s = scripted({ embed: [{ state: "stopped", reason: "superseded" }] });
    await expect(driveTriageRun(s.steps)).resolves.toBe("superseded");
    expect(s.calls).toEqual(["start", "embed"]);
  });

  it("fails loudly instead of looping forever", async () => {
    const s = scripted({
      embed: Array.from({ length: 600 }, () => ({ state: "continue" }) as const),
    });
    await expect(driveTriageRun(s.steps)).rejects.toThrow(/maximum number of steps/);
  });
});
