import "server-only";

import type { TriageStepOutcome } from "@/server/triage/engine";

/*
 * The order of a triage run's steps, free of workflow and database code so
 * it can be unit-tested. "waiting" outcomes sleep durably and repeat the
 * same step; "continue" repeats it at once (more issues to embed).
 */

export type TriageRunSteps = {
  start: () => Promise<TriageStepOutcome>;
  embed: () => Promise<TriageStepOutcome>;
  classify: () => Promise<TriageStepOutcome>;
  match: () => Promise<TriageStepOutcome>;
  sleepUntil: (isoTime: string) => Promise<void>;
};

export type TriageDriveResult = "completed" | "superseded" | "cancelled" | "finished";

/** Far above any real run (50 embed batches plus waits); fails loudly on a bug. */
export const MAX_TRIAGE_ITERATIONS = 500;

export async function driveTriageRun(steps: TriageRunSteps): Promise<TriageDriveResult> {
  let iterations = 0;
  for (const step of [steps.start, steps.embed, steps.classify, steps.match]) {
    for (;;) {
      if (++iterations > MAX_TRIAGE_ITERATIONS) {
        throw new Error("Triage run exceeded the maximum number of steps");
      }
      const outcome = await step();
      if (outcome.state === "stopped") return outcome.reason;
      if (outcome.state === "waiting") {
        await steps.sleepUntil(outcome.until);
        continue;
      }
      if (outcome.state === "continue") continue;
      break;
    }
  }
  return "completed";
}
