import { describe, expect, it } from "vitest";

import {
  degradedNote,
  describeLastSync,
  describeRun,
  triageNotice,
} from "@/lib/triage-display";

describe("describeRun", () => {
  it.each([
    [null, "Not triaged", false],
    [
      { status: "queued", phase: "pending", waitingUntil: null, errorCode: null },
      "Queued",
      true,
    ],
    [
      { status: "running", phase: "matching", waitingUntil: null, errorCode: null },
      "Looking for duplicates",
      true,
    ],
    [
      { status: "completed", phase: "done", waitingUntil: null, errorCode: null },
      "Triaged",
      false,
    ],
    [
      { status: "failed", phase: "embedding", waitingUntil: null, errorCode: "auth" },
      "Failed: the Gemini API key was refused",
      false,
    ],
    [
      { status: "failed", phase: "embedding", waitingUntil: null, errorCode: "weird" },
      "Failed: an unexpected error",
      false,
    ],
  ] as const)("%j → %s", (run, label, active) => {
    expect(describeRun(run)).toMatchObject({ label, active });
  });

  it("says what the run waits for and until when", () => {
    expect(
      describeRun({
        status: "running",
        phase: "classifying",
        waitingUntil: new Date("2026-12-18T14:05:00Z"),
        waitReason: "quota_exhausted",
        errorCode: null,
      }).label,
    ).toBe("Waiting: Gemini daily quota used up until 14:05 UTC");
  });
});

describe("notes and notices", () => {
  it("explains degraded runs", () => {
    expect(degradedNote("classification_invalid_output")).toMatch(
      /Classification was unavailable/,
    );
    expect(degradedNote("judgement_blocked")).toMatch(/not been judged/);
    expect(degradedNote(null)).toBeNull();
  });

  it("shows only known notice codes", () => {
    expect(triageNotice("confirmed")?.message).toMatch(/nothing was changed on GitHub/);
    expect(triageNotice("<script>")).toBeNull();
    expect(triageNotice(["queued"])).toBeNull();
  });
});

describe("describeLastSync", () => {
  it("shows a running sync", () => {
    expect(describeLastSync(true, null)).toEqual({ value: "Running…", hint: null });
  });

  it("explains that webhook-delivered issues are not a sync", () => {
    const never = describeLastSync(false, null);
    expect(never.value).toBe("Not yet");
    expect(never.hint).toMatch(/webhook/);
  });

  it("shows the time of the last completed sync in UTC", () => {
    expect(describeLastSync(false, new Date("2026-12-18T09:37:10.230Z"))).toEqual({
      value: "2026-12-18 09:37 UTC",
      hint: null,
    });
  });
});

describe("review notices", () => {
  it("has its own notice for a repeated decision", () => {
    expect(triageNotice("review_unchanged")?.message).toMatch(/already recorded/);
    expect(triageNotice("unchanged")?.message).toMatch(/last triage/);
  });
});
