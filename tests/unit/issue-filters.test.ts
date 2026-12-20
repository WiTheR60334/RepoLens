import { describe, expect, it } from "vitest";

import {
  applyIssueFilters,
  hasActiveIssueFilters,
  issueFiltersHref,
  parseIssueFilters,
} from "@/lib/issue-filters";

const issue = (
  number: number,
  title: string,
  category: string | null,
  duplicateStatus: string | null = null,
) => ({
  number,
  title,
  run:
    category === null && duplicateStatus === null ? null : { category, duplicateStatus },
});

const items = [
  issue(1, "Crash on empty filter", "bug", "likely_duplicate"),
  issue(2, "Add dark mode", "feature_request", "no_duplicates"),
  issue(3, "Docs outdated", "documentation", "possibly_related"),
  issue(4, "Not triaged yet", null),
];

describe("parseIssueFilters", () => {
  it("falls back to defaults for missing or unknown values", () => {
    expect(parseIssueFilters({})).toEqual({
      state: "all",
      category: "all",
      duplicates: "any",
      q: "",
    });
    expect(
      parseIssueFilters({ state: "merged", category: "spam", duplicates: "maybe" }),
    ).toEqual({ state: "all", category: "all", duplicates: "any", q: "" });
  });

  it("reads valid values and trims the search", () => {
    expect(
      parseIssueFilters({
        state: "open",
        category: ["bug", "question"],
        duplicates: "flagged",
        q: "  crash ",
      }),
    ).toEqual({ state: "open", category: "bug", duplicates: "flagged", q: "crash" });
    expect(parseIssueFilters({ category: "untriaged" }).category).toBe("untriaged");
  });
});

describe("issueFiltersHref", () => {
  const defaults = parseIssueFilters({});
  it("leaves defaults out of the URL", () => {
    expect(issueFiltersHref(7, defaults)).toBe("/repos/7/issues");
    expect(hasActiveIssueFilters(defaults)).toBe(false);
  });
  it("keeps other filters when one changes", () => {
    const filters = parseIssueFilters({ category: "bug", q: "a b" });
    expect(issueFiltersHref(7, filters, { state: "closed" })).toBe(
      "/repos/7/issues?state=closed&category=bug&q=a+b",
    );
    expect(hasActiveIssueFilters(filters)).toBe(true);
  });
});

describe("applyIssueFilters", () => {
  const run = (query: Record<string, string>) =>
    applyIssueFilters(items, parseIssueFilters(query)).map((i) => i.number);

  it("filters by category, including untriaged", () => {
    expect(run({ category: "bug" })).toEqual([1]);
    expect(run({ category: "untriaged" })).toEqual([4]);
  });
  it("filters by duplicate status", () => {
    expect(run({ duplicates: "flagged" })).toEqual([1, 3]);
    expect(run({ duplicates: "none" })).toEqual([2, 4]);
  });
  it("searches titles and issue numbers", () => {
    expect(run({ q: "DARK" })).toEqual([2]);
    expect(run({ q: "#3" })).toEqual([3]);
    expect(run({ q: "4" })).toEqual([4]);
  });
});
