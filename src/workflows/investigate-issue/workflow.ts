import { getWorkflowMetadata, sleep } from "workflow";

import {
  driveInvestigation,
  type InvestigationDriveResult,
} from "@/server/investigation/drive";

import {
  analyzeInvestigationRunStep,
  failInvestigationRunStep,
  gatherInvestigationRunStep,
  prepareInvestigationRunStep,
  startInvestigationRunStep,
} from "./steps";

/**
 * Durable workflow that investigates one issue: prepare code chunks and the
 * issue embedding, gather evidence, then ask the model and validate its
 * citations. Rate limits and quota resets are waited out with a durable
 * sleep; the investigation row holds all state, and the workflow run ID is
 * its lease.
 */
export async function investigateIssueWorkflow(
  id: number,
): Promise<InvestigationDriveResult> {
  "use workflow";

  const owner = getWorkflowMetadata().workflowRunId;
  try {
    return await driveInvestigation({
      start: () => startInvestigationRunStep(id, owner),
      prepare: () => prepareInvestigationRunStep(id, owner),
      gather: () => gatherInvestigationRunStep(id, owner),
      analyze: () => analyzeInvestigationRunStep(id, owner),
      sleepUntil: (until) => sleep(new Date(until)),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failInvestigationRunStep(id, owner, message);
    throw error;
  }
}
