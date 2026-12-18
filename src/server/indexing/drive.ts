import "server-only";

import type { StepOutcome } from "@/server/indexing/engine";

/*
 * The order of an index run's steps, free of any workflow or database code
 * so it can be unit-tested. The durable workflow passes its steps in; tests
 * pass plain functions.
 */

export type IndexRunSteps = {
  start: () => Promise<StepOutcome>;
  plan: () => Promise<StepOutcome>;
  fetchBatch: () => Promise<StepOutcome & { remaining?: number }>;
  finalize: () => Promise<StepOutcome>;
  /** Waits without holding compute (the workflow's durable sleep). */
  sleepUntil: (isoTime: string) => Promise<void>;
};

export type DriveResult = "completed" | "superseded" | "cancelled" | "finished";

/** Upper bound on loop iterations, far above any real run, to fail loudly on a bug. */
export const MAX_DRIVE_ITERATIONS = 5_000;

export async function driveIndexRun(steps: IndexRunSteps): Promise<DriveResult> {
  let iterations = 0;
  const repeat = async (step: () => Promise<StepOutcome>): Promise<StepOutcome> => {
    for (;;) {
      if (++iterations > MAX_DRIVE_ITERATIONS) {
        throw new Error("Index run exceeded the maximum number of steps");
      }
      const outcome = await step();
      if (outcome.state !== "rate_limited") return outcome;
      await steps.sleepUntil(outcome.until);
    }
  };

  for (const step of [steps.start, steps.plan]) {
    const outcome = await repeat(step);
    if (outcome.state === "stopped") return outcome.reason;
  }
  for (;;) {
    const outcome = await repeat(steps.fetchBatch);
    if (outcome.state === "stopped") return outcome.reason;
    if (outcome.state === "done") break;
  }
  const outcome = await repeat(steps.finalize);
  if (outcome.state === "stopped") return outcome.reason;
  return "completed";
}
