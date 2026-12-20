import { FatalError } from "workflow";

import {
  failHistorySync,
  finishHistorySync,
  syncHistoryPage,
  type HistoryCursor,
  type HistoryStepOutcome,
} from "@/server/history/sync";
import { TriageFatalError } from "@/server/triage/engine";
import { getHistorySyncDeps, getIssueSyncDeps } from "@/server/triage/runtime";
import {
  failIssueSync,
  finishIssueSync,
  startIssueSync,
  syncIssuesPage,
  type SyncStepOutcome,
} from "@/server/triage/sync";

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

export async function startIssueSyncStep(repositoryId: number, owner: string) {
  "use step";
  return asStep(() => startIssueSync(getIssueSyncDeps(), repositoryId, owner));
}

export async function syncIssuesPageStep(
  repositoryId: number,
  owner: string,
  cursor: { since: string | null; page: number },
): Promise<SyncStepOutcome> {
  "use step";
  return asStep(() => syncIssuesPage(getIssueSyncDeps(), repositoryId, owner, cursor));
}
syncIssuesPageStep.maxRetries = 5;

export async function finishIssueSyncStep(
  repositoryId: number,
  owner: string,
  startedAt: string,
): Promise<void> {
  "use step";
  await finishIssueSync(getIssueSyncDeps(), repositoryId, owner, startedAt);
}

export async function failIssueSyncStep(
  repositoryId: number,
  owner: string,
  message: string,
): Promise<void> {
  "use step";
  await failIssueSync(getIssueSyncDeps(), repositoryId, owner, message);
}

export async function syncHistoryPageStep(
  repositoryId: number,
  owner: string,
  cursor: HistoryCursor,
): Promise<HistoryStepOutcome> {
  "use step";
  return asStep(() => syncHistoryPage(getHistorySyncDeps(), repositoryId, owner, cursor));
}
syncHistoryPageStep.maxRetries = 5;

export async function finishHistorySyncStep(
  repositoryId: number,
  owner: string,
  startedAt: string,
): Promise<void> {
  "use step";
  await finishHistorySync(getHistorySyncDeps().db, repositoryId, owner, startedAt);
}

export async function failHistorySyncStep(
  repositoryId: number,
  owner: string,
  message: string,
): Promise<void> {
  "use step";
  await failHistorySync(getHistorySyncDeps().db, repositoryId, owner, message);
}
