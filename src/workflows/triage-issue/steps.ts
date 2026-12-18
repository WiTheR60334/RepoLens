import { FatalError } from "workflow";

import {
  classifyTriageStep,
  embedTriageStep,
  failTriageRun,
  matchTriageStep,
  startTriageRun,
  TriageFatalError,
  type TriageStepOutcome,
} from "@/server/triage/engine";
import { getTriageDeps } from "@/server/triage/runtime";

/*
 * Durable steps of the triage-issue workflow: thin wrappers around the
 * idempotent engine functions. Permanent problems become FatalError so the
 * runtime does not retry them.
 */

async function asStep<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TriageFatalError) {
      throw new FatalError(`${error.code}: ${error.message}`);
    }
    throw error;
  }
}

export async function startTriageRunStep(
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  "use step";
  return asStep(() => startTriageRun(getTriageDeps(), runId, owner));
}

export async function embedTriageRunStep(
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  "use step";
  return asStep(() => embedTriageStep(getTriageDeps(), runId, owner));
}
embedTriageRunStep.maxRetries = 5;

export async function classifyTriageRunStep(
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  "use step";
  return asStep(() => classifyTriageStep(getTriageDeps(), runId, owner));
}
classifyTriageRunStep.maxRetries = 5;

export async function matchTriageRunStep(
  runId: number,
  owner: string,
): Promise<TriageStepOutcome> {
  "use step";
  return asStep(() => matchTriageStep(getTriageDeps(), runId, owner));
}
matchTriageRunStep.maxRetries = 5;

export async function failTriageRunStep(
  runId: number,
  owner: string,
  message: string,
): Promise<void> {
  "use step";
  const code = /^([a-z_]+): /.exec(message)?.[1] ?? "unexpected";
  await failTriageRun(getTriageDeps(), runId, owner, {
    code,
    message: message.replace(/^[a-z_]+: /, ""),
  });
}
