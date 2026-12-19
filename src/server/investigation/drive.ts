import "server-only";

import type { InvestigationStepOutcome } from "./engine";

/*
 * The order of an investigation's steps, free of workflow and database code
 * so it can be unit-tested. "waiting" sleeps durably and repeats the step;
 * "continue" repeats it at once (more files to chunk).
 */

export type InvestigationRunSteps = {
  start: () => Promise<InvestigationStepOutcome>;
  prepare: () => Promise<InvestigationStepOutcome>;
  gather: () => Promise<InvestigationStepOutcome>;
  analyze: () => Promise<InvestigationStepOutcome>;
  sleepUntil: (isoTime: string) => Promise<void>;
};

export type InvestigationDriveResult =
  "completed" | "superseded" | "cancelled" | "finished";

/** Far above any real run (25 chunking batches for 5,000 files, plus waits). */
export const MAX_INVESTIGATION_ITERATIONS = 200;

export async function driveInvestigation(
  steps: InvestigationRunSteps,
): Promise<InvestigationDriveResult> {
  let iterations = 0;
  for (const step of [steps.start, steps.prepare, steps.gather, steps.analyze]) {
    for (;;) {
      if (++iterations > MAX_INVESTIGATION_ITERATIONS) {
        throw new Error("Investigation exceeded the maximum number of steps");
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
