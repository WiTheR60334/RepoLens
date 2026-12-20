/**
 * Which repositories the Insights dashboard covers. The page passes the
 * repositories the signed-in user manages and the `?repo=` query value;
 * only tracked repositories count, and an ID the user cannot see is an
 * explicit "not available" rather than a silent fallback to all.
 */

export type ScopeRepository = {
  id: number;
  fullName: string;
  /** Null when the repository is not tracked in RepoLens. */
  selectedAt: Date | null;
};

export type InsightsScope =
  | {
      kind: "all";
      repositoryIds: number[];
      repositories: { id: number; fullName: string }[];
    }
  | {
      kind: "repository";
      repositoryIds: [number];
      repository: { id: number; fullName: string };
      repositories: { id: number; fullName: string }[];
    }
  | { kind: "unavailable"; repositories: { id: number; fullName: string }[] };

/** Reads one `?repo=` value; "all", empty or missing mean every repository. */
export function parseRepositoryParam(
  raw: string | string[] | undefined,
): number | "all" | "invalid" {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === "" || value === "all") return "all";
  if (!/^\d{1,15}$/.test(value)) return "invalid";
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : "invalid";
}

export function resolveInsightsScope(
  repositories: readonly ScopeRepository[],
  raw: string | string[] | undefined,
): InsightsScope {
  const tracked = repositories
    .filter((repo) => repo.selectedAt !== null)
    .map(({ id, fullName }) => ({ id, fullName }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
  const wanted = parseRepositoryParam(raw);
  if (wanted === "all") {
    return {
      kind: "all",
      repositoryIds: tracked.map((repo) => repo.id),
      repositories: tracked,
    };
  }
  const match =
    wanted === "invalid" ? undefined : tracked.find((repo) => repo.id === wanted);
  if (!match) return { kind: "unavailable", repositories: tracked };
  return {
    kind: "repository",
    repositoryIds: [match.id],
    repository: match,
    repositories: tracked,
  };
}

/** The dashboard URL for a repository filter value. */
export function insightsHref(repositoryId: number | "all"): string {
  return repositoryId === "all" ? "/insights" : `/insights?repo=${repositoryId}`;
}
