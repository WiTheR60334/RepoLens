import { getWorkflowMetadata, sleep } from "workflow";

import {
  failHistorySyncStep,
  failIssueSyncStep,
  finishHistorySyncStep,
  finishIssueSyncStep,
  startIssueSyncStep,
  syncHistoryPageStep,
  syncIssuesPageStep,
} from "./steps";

/** The first history step: issue events, page 1. */
const FIRST_HISTORY_CURSOR = { phase: "events", page: 1, details: 0 } as const;

/** Upper bound on pages and waits in one sync; far above the issue cap. */
const MAX_SYNC_STEPS = 1_000;

/**
 * Durable workflow that mirrors a repository's issues, one page per step,
 * then its history (issue events, pull requests and the details of linked
 * commits and pull requests). GitHub rate limits are waited out with a
 * durable sleep. A history failure is recorded on the repository but does
 * not undo the issue sync.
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
        const history = await syncHistory(repositoryId, owner, start.startedAt);
        if (history === "stopped") return "stopped";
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

async function syncHistory(
  repositoryId: number,
  owner: string,
  startedAt: string,
): Promise<"completed" | "stopped" | "failed"> {
  try {
    let cursor: { phase: "events" | "pulls" | "details"; page: number; details: number } =
      { ...FIRST_HISTORY_CURSOR };
    for (let step = 0; step < MAX_SYNC_STEPS; step++) {
      const outcome = await syncHistoryPageStep(repositoryId, owner, cursor);
      if (outcome.state === "stopped") return "stopped";
      if (outcome.state === "waiting") {
        await sleep(new Date(outcome.until));
        continue;
      }
      if (outcome.state === "done") {
        await finishHistorySyncStep(repositoryId, owner, startedAt);
        return "completed";
      }
      cursor = outcome.next;
    }
    throw new Error("History sync exceeded the maximum number of steps");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failHistorySyncStep(repositoryId, owner, message);
    return "failed";
  }
}
