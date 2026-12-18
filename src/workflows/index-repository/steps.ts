import { FatalError } from "workflow";

import {
  failIndexRun,
  fetchIndexBatch,
  finalizeIndexRun,
  IndexingFatalError,
  planIndexRun,
  startIndexRun,
  type StepOutcome,
} from "@/server/indexing/engine";
import { getIndexingDeps } from "@/server/indexing/runtime";

/*
 * Durable steps of the index-repository workflow. Each is a thin wrapper
 * around an idempotent engine function; the workflow runtime persists its
 * result and retries it on failure (default: 3 retries). Permanent problems
 * become FatalError so they are not retried.
 */

async function asStep<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof IndexingFatalError) {
      throw new FatalError(`${error.code}: ${error.message}`);
    }
    throw error;
  }
}

export async function startIndexRunStep(
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  "use step";
  return asStep(() => startIndexRun(getIndexingDeps(), runId, owner));
}

export async function planIndexRunStep(
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  "use step";
  return asStep(() => planIndexRun(getIndexingDeps(), runId, owner));
}
planIndexRunStep.maxRetries = 5;

export async function fetchIndexBatchStep(
  runId: number,
  owner: string,
): Promise<StepOutcome & { remaining?: number }> {
  "use step";
  return asStep(() => fetchIndexBatch(getIndexingDeps(), runId, owner));
}
fetchIndexBatchStep.maxRetries = 5;

export async function finalizeIndexRunStep(
  runId: number,
  owner: string,
): Promise<StepOutcome> {
  "use step";
  return asStep(() => finalizeIndexRun(getIndexingDeps(), runId, owner));
}

export async function failIndexRunStep(
  runId: number,
  owner: string,
  message: string,
): Promise<void> {
  "use step";
  const code = /^([a-z_]+): /.exec(message)?.[1] ?? "unexpected";
  await failIndexRun(getIndexingDeps(), runId, owner, {
    code,
    message: message.replace(/^[a-z_]+: /, ""),
  });
}
