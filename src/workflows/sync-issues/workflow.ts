import { getWorkflowMetadata, sleep } from "workflow";

import {
  failIssueSyncStep,
  finishIssueSyncStep,
  startIssueSyncStep,
  syncIssuesPageStep,
} from "./steps";

/** Upper bound on pages and waits in one sync; far above the issue cap. */
const MAX_SYNC_STEPS = 1_000;

/**
 * Durable workflow that mirrors a repository's issues, one page per step.
 * GitHub rate limits are waited out with a durable sleep.
 */
export async function syncRepositoryIssuesWorkflow(
  repositoryId: number,
): Promise<"completed" | "stopped"> {
  "use workflow";

  const owner = getWorkflowMetadata().workflowRunId;
  try {
    const start = await startIssueSyncStep(repositoryId, owner);
    if (start.state === "stopped") return "stopped";
    let cursor = { since: start.since, page: 1 };
    for (let step = 0; step < MAX_SYNC_STEPS; step++) {
      const outcome = await syncIssuesPageStep(repositoryId, owner, cursor);
      if (outcome.state === "stopped") return "stopped";
      if (outcome.state === "waiting") {
        await sleep(new Date(outcome.until));
        continue;
      }
      if (outcome.state === "done") {
        await finishIssueSyncStep(repositoryId, owner, start.startedAt);
        return "completed";
      }
      cursor = outcome.next;
    }
    throw new Error("Issue sync exceeded the maximum number of steps");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failIssueSyncStep(repositoryId, owner, message);
    throw error;
  }
}
