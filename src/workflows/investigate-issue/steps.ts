import { FatalError } from "workflow";

import {
  analyzeInvestigationStep,
  failInvestigation,
  gatherInvestigationStep,
  InvestigationFatalError,
  prepareInvestigationStep,
  startInvestigation,
  type InvestigationStepOutcome,
} from "@/server/investigation/engine";
import { getInvestigationDeps } from "@/server/investigation/runtime";

/*
 * Durable steps of the investigate-issue workflow: thin wrappers around the
 * idempotent engine functions. Permanent problems become FatalError so the
 * runtime does not retry them.
 */

async function asStep<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof InvestigationFatalError) {
      throw new FatalError(`${error.code}: ${error.message}`);
    }
    throw error;
  }
}

export async function startInvestigationRunStep(
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  "use step";
  return asStep(() => startInvestigation(getInvestigationDeps(), id, owner));
}

export async function prepareInvestigationRunStep(
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  "use step";
  return asStep(() => prepareInvestigationStep(getInvestigationDeps(), id, owner));
}
prepareInvestigationRunStep.maxRetries = 5;

export async function gatherInvestigationRunStep(
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  "use step";
  return asStep(() => gatherInvestigationStep(getInvestigationDeps(), id, owner));
}
gatherInvestigationRunStep.maxRetries = 5;

export async function analyzeInvestigationRunStep(
  id: number,
  owner: string,
): Promise<InvestigationStepOutcome> {
  "use step";
  return asStep(() => analyzeInvestigationStep(getInvestigationDeps(), id, owner));
}
analyzeInvestigationRunStep.maxRetries = 5;

export async function failInvestigationRunStep(
  id: number,
  owner: string,
  message: string,
): Promise<void> {
  "use step";
  const code = /^([a-z_]+): /.exec(message)?.[1] ?? "unexpected";
  await failInvestigation(getInvestigationDeps(), id, owner, {
    code,
    message: message.replace(/^[a-z_]+: /, ""),
  });
}
