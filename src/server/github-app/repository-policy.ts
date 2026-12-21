import "server-only";

import { eq, type SQL } from "drizzle-orm";

import { repositories } from "@/server/db/schema";
import { publicRepositoriesOnlySchema } from "@/server/env";

/**
 * Which repositories RepoLens may connect, index and analyse. Decision D1
 * started as "public only"; private and internal repositories are allowed
 * unless PUBLIC_REPOSITORIES_ONLY=true. Every place that lets a repository
 * in (selection, indexing, issue sync, triage, investigations, comments)
 * asks this module.
 *
 * Who may see a non-public repository is a separate, per-person check with
 * GitHub (repository-access.ts); this module only says whether the
 * deployment accepts the repository at all.
 */
export type RepositoryPolicy = { publicRepositoriesOnly: boolean };

/** The deployment's policy, read from the environment on each call. */
export function getRepositoryPolicy(): RepositoryPolicy {
  const parsed = publicRepositoriesOnlySchema.safeParse(
    process.env.PUBLIC_REPOSITORIES_ONLY?.trim() || undefined,
  );
  // An invalid value fails environment validation at boot; if it is read
  // here anyway, the stricter reading wins.
  return { publicRepositoriesOnly: parsed.success ? parsed.data : true };
}

export function isVisibilityAllowed(
  visibility: string,
  policy: RepositoryPolicy = getRepositoryPolicy(),
): boolean {
  return (
    visibility === "public" ||
    (!policy.publicRepositoriesOnly &&
      (visibility === "private" || visibility === "internal"))
  );
}

/**
 * The same rule as a SQL condition on `repositories`, for queries that pick
 * repositories to work on. Undefined (no condition) when every visibility is
 * allowed, which `and(...)` ignores.
 */
export function allowedVisibilityCondition(
  policy: RepositoryPolicy = getRepositoryPolicy(),
): SQL | undefined {
  return policy.publicRepositoriesOnly
    ? eq(repositories.visibility, "public")
    : undefined;
}

export type RepositoryEligibility =
  { eligible: true } | { eligible: false; reason: "not_public" | "archived" | "removed" };

export function checkRepositoryEligibility(
  repository: { visibility: string; archived: boolean; removedAt: Date | null },
  policy: RepositoryPolicy = getRepositoryPolicy(),
): RepositoryEligibility {
  if (repository.removedAt !== null) return { eligible: false, reason: "removed" };
  if (!isVisibilityAllowed(repository.visibility, policy)) {
    return { eligible: false, reason: "not_public" };
  }
  if (repository.archived) return { eligible: false, reason: "archived" };
  return { eligible: true };
}

export const ELIGIBILITY_MESSAGES: Record<
  Exclude<RepositoryEligibility, { eligible: true }>["reason"],
  string
> = {
  not_public: "This deployment only connects public repositories.",
  archived: "Archived repositories cannot be connected.",
  removed: "The GitHub App no longer has access to this repository.",
};
