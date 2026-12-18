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
import { logger } from "@/server/shared/logger";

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
    await setRepositorySelection({
      db: getDb(),
      userId: user.id,
      repositoryId: input.data.repositoryId,
      selected: input.data.selected,
      fetchRepository: createRepositoryFetcher(config),
    });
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
