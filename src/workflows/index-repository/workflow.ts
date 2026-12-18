import { getWorkflowMetadata, sleep } from "workflow";

import { driveIndexRun, type DriveResult } from "@/server/indexing/drive";

import {
  failIndexRunStep,
  fetchIndexBatchStep,
  finalizeIndexRunStep,
  planIndexRunStep,
  startIndexRunStep,
} from "./steps";

/**
 * Durable workflow that indexes one repository for one index run.
 *
 * The workflow holds no state of its own: every step reads and writes the
 * index_runs row, and the workflow run ID is the lease that says which
 * driver may write. Rate limits are waited out with a durable sleep (no
 * compute while waiting), transient failures are retried by the runtime,
 * and permanent failures mark the run failed.
 */
export async function indexRepositoryWorkflow(indexRunId: number): Promise<DriveResult> {
  "use workflow";

  const owner = getWorkflowMetadata().workflowRunId;
  try {
    return await driveIndexRun({
      start: () => startIndexRunStep(indexRunId, owner),
      plan: () => planIndexRunStep(indexRunId, owner),
      fetchBatch: () => fetchIndexBatchStep(indexRunId, owner),
      finalize: () => finalizeIndexRunStep(indexRunId, owner),
      sleepUntil: (until) => sleep(new Date(until)),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failIndexRunStep(indexRunId, owner, message);
    // Rethrow so the workflow run itself is recorded as failed.
    throw error;
  }
}
