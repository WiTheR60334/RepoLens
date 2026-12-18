"use server";

import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";

import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { GitHubRateLimitError, toGitHubError } from "@/server/github-api/errors";
import { getGitHubAppConfig } from "@/server/github-app/config";
import {
  createRepositoryFetcher,
  RepositorySelectionError,
  setRepositorySelection,
} from "@/server/github-app/selection";
import { dispatchIndexRun } from "@/server/indexing/dispatch";
import { requestManualIndexRun } from "@/server/indexing/requests";
import { logger } from "@/server/shared/logger";
import { dispatchIssueSync } from "@/server/triage/dispatch";

const formSchema = z.object({
  repositoryId: z.coerce.number().int().positive(),
  selected: z.enum(["true", "false"]).transform((value) => value === "true"),
});

/** Track or stop tracking a repository. Outcome is shown via ?selection=. */
export async function setRepositoryTracking(formData: FormData) {
  const config = getGitHubAppConfig();
  const user = await getSignedInUser();
  if (config === null || user === null) redirect("/repos");

  const input = formSchema.safeParse({
    repositoryId: formData.get("repositoryId"),
    selected: formData.get("selected"),
  });
  if (!input.success) redirect("/repos?selection=invalid");

  let outcome: string;
  try {
    const { indexRunId } = await setRepositorySelection({
      db: getDb(),
      userId: user.id,
      repositoryId: input.data.repositoryId,
      selected: input.data.selected,
      fetchRepository: createRepositoryFetcher(config),
    });
    if (indexRunId !== null) await dispatchIndexRun(getDb(), indexRunId);
    // Mirror the repository's issues so new issues have history to match.
    if (input.data.selected) await dispatchIssueSync(getDb(), input.data.repositoryId);
    outcome = input.data.selected ? "selected" : "deselected";
  } catch (raw) {
    if (raw instanceof RepositorySelectionError) {
      outcome = raw.reason;
    } else {
      const error = toGitHubError(raw);
      logger.error("repository.selection_failed", { userId: user.id, error });
      outcome = error instanceof GitHubRateLimitError ? "rate_limited" : "failed";
    }
  }
  redirect(`/repos?selection=${outcome}`);
}

const indexFormSchema = z.object({
  repositoryId: z.coerce.number().int().positive(),
});

/** "Index now" / "Retry" for a tracked repository. Outcome is shown via ?index=. */
export async function requestRepositoryIndex(formData: FormData) {
  const config = getGitHubAppConfig();
  const user = await getSignedInUser();
  if (config === null || user === null) redirect("/repos");

  const input = indexFormSchema.safeParse({ repositoryId: formData.get("repositoryId") });
  if (!input.success) redirect("/repos?index=invalid");

  let outcome: string;
  try {
    const db = getDb();
    const result = await requestManualIndexRun(db, user.id, input.data.repositoryId);
    // Also re-dispatches an active run whose workflow has gone quiet.
    if (result.indexRunId !== null) await dispatchIndexRun(db, result.indexRunId);
    outcome = result.outcome;
  } catch (error) {
    logger.error("repository.index_request_failed", { userId: user.id, error });
    outcome = "failed";
  }
  redirect(`/repos?index=${outcome}`);
}
