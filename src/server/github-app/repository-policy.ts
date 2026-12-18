import "server-only";

/**
 * Decision D1: v1 connects public repositories only. Every place that lets a
 * repository in (selection, and later indexing) asks this one function, and
 * the database repeats the rule as a CHECK constraint.
 */
export type RepositoryEligibility =
  { eligible: true } | { eligible: false; reason: "not_public" | "archived" | "removed" };

export function checkRepositoryEligibility(
  repository: { visibility: string; archived: boolean; removedAt: Date | null },
  policy: { publicRepositoriesOnly: true } = { publicRepositoriesOnly: true },
): RepositoryEligibility {
  if (repository.removedAt !== null) return { eligible: false, reason: "removed" };
  if (policy.publicRepositoriesOnly && repository.visibility !== "public") {
    return { eligible: false, reason: "not_public" };
  }
  if (repository.archived) return { eligible: false, reason: "archived" };
  return { eligible: true };
}

export const ELIGIBILITY_MESSAGES: Record<
  Exclude<RepositoryEligibility, { eligible: true }>["reason"],
  string
> = {
  not_public: "Only public repositories can be connected in this version.",
  archived: "Archived repositories cannot be connected.",
  removed: "The GitHub App no longer has access to this repository.",
};
