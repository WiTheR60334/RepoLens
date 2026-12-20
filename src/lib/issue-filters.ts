/**
 * Filters for the issue triage list. They live in the URL (`?state=`,
 * `?category=`, `?duplicates=`, `?q=`) so a filtered list can be shared and
 * reloaded. Client-safe: plain values in, plain values out.
 */

export type IssueStateFilter = "all" | "open" | "closed";
export type IssueDuplicateFilter = "any" | "flagged" | "none";

export type IssueFilters = {
  state: IssueStateFilter;
  /** A triage category, "untriaged", or "all". */
  category: string;
  duplicates: IssueDuplicateFilter;
  q: string;
};

export const ISSUE_CATEGORY_FILTERS = [
  "bug",
  "feature_request",
  "documentation",
  "question",
  "other",
] as const;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export function parseIssueFilters(
  query: Record<string, string | string[] | undefined>,
): IssueFilters {
  const state = first(query.state);
  const category = first(query.category);
  const duplicates = first(query.duplicates);
  const q = (first(query.q) ?? "").trim().slice(0, 200);
  return {
    state: state === "open" || state === "closed" ? state : "all",
    category:
      category === "untriaged" ||
      (ISSUE_CATEGORY_FILTERS as readonly string[]).includes(category ?? "")
        ? category!
        : "all",
    duplicates: duplicates === "flagged" || duplicates === "none" ? duplicates : "any",
    q,
  };
}

/** The list URL for a set of filters; defaults are left out. */
export function issueFiltersHref(
  repositoryId: number,
  filters: IssueFilters,
  change: Partial<IssueFilters> = {},
): string {
  const next = { ...filters, ...change };
  const params = new URLSearchParams();
  if (next.state !== "all") params.set("state", next.state);
  if (next.category !== "all") params.set("category", next.category);
  if (next.duplicates !== "any") params.set("duplicates", next.duplicates);
  if (next.q) params.set("q", next.q);
  const query = params.toString();
  return `/repos/${repositoryId}/issues${query ? `?${query}` : ""}`;
}

export function hasActiveIssueFilters(filters: IssueFilters): boolean {
  return (
    filters.state !== "all" ||
    filters.category !== "all" ||
    filters.duplicates !== "any" ||
    filters.q !== ""
  );
}

type FilterableIssue = {
  number: number;
  title: string;
  run: { category: string | null; duplicateStatus: string | null } | null;
};

const FLAGGED = new Set(["likely_duplicate", "possibly_related"]);

/**
 * Applies the category, duplicate and text filters. The state filter is
 * applied by the database query, so it is not checked here.
 */
export function applyIssueFilters<T extends FilterableIssue>(
  items: readonly T[],
  filters: IssueFilters,
): T[] {
  const q = filters.q.toLowerCase().replace(/^#/, "");
  return items.filter((item) => {
    const category = item.run?.category ?? null;
    if (filters.category === "untriaged" && category !== null) return false;
    if (
      filters.category !== "all" &&
      filters.category !== "untriaged" &&
      category !== filters.category
    ) {
      return false;
    }
    const duplicate = item.run?.duplicateStatus ?? null;
    if (filters.duplicates === "flagged" && !FLAGGED.has(duplicate ?? "")) return false;
    if (filters.duplicates === "none" && FLAGGED.has(duplicate ?? "")) return false;
    if (q && !item.title.toLowerCase().includes(q) && String(item.number) !== q) {
      return false;
    }
    return true;
  });
}
