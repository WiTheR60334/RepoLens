import { getWorkflowMetadata, sleep } from "workflow";

import { driveTriageRun, type TriageDriveResult } from "@/server/triage/drive";

import {
  classifyTriageRunStep,
  embedTriageRunStep,
  failTriageRunStep,
  matchTriageRunStep,
  startTriageRunStep,
} from "./steps";

/**
 * Durable workflow that triages one issue for one triage run: embed,
 * classify, retrieve and judge duplicate candidates. Provider rate limits
 * and quota resets are waited out with a durable sleep; the run row holds
 * all state, and the workflow run ID is its lease.
 */
export async function triageIssueWorkflow(runId: number): Promise<TriageDriveResult> {
  "use workflow";

  const owner = getWorkflowMetadata().workflowRunId;
  try {
    return await driveTriageRun({
      start: () => startTriageRunStep(runId, owner),
      embed: () => embedTriageRunStep(runId, owner),
      classify: () => classifyTriageRunStep(runId, owner),
      match: () => matchTriageRunStep(runId, owner),
      sleepUntil: (until) => sleep(new Date(until)),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failTriageRunStep(runId, owner, message);
    throw error;
  }
}
