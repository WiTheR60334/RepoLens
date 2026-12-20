import { describe, expect, it } from "vitest";

import {
  formatCompact,
  formatDays,
  formatIssueNumbers,
  formatRate,
  formatWeek,
} from "@/lib/insights/display";
import {
  insightsHref,
  parseRepositoryParam,
  resolveInsightsScope,
} from "@/lib/insights/scope";

const tracked = new Date("2026-12-18T00:00:00Z");
const REPOS = [
  { id: 7, fullName: "acme/zeta", selectedAt: tracked },
  { id: 3, fullName: "acme/alpha", selectedAt: tracked },
  { id: 9, fullName: "acme/untracked", selectedAt: null },
];

describe("parseRepositoryParam", () => {
  it.each([
    [undefined, "all"],
    ["", "all"],
    ["all", "all"],
    ["12", 12],
    [["5", "6"], 5],
    ["0", "invalid"],
    ["-1", "invalid"],
    ["1.5", "invalid"],
    ["12abc", "invalid"],
    ["9999999999999999", "invalid"],
  ] as const)("%j → %j", (raw, expected) => {
    expect(parseRepositoryParam(raw as string | string[] | undefined)).toBe(expected);
  });
});

describe("resolveInsightsScope", () => {
  it("covers every tracked repository by default, sorted by name", () => {
    const scope = resolveInsightsScope(REPOS, undefined);
    expect(scope.kind).toBe("all");
    expect(scope.repositories.map((r) => r.fullName)).toEqual([
      "acme/alpha",
      "acme/zeta",
    ]);
    if (scope.kind === "all") expect(scope.repositoryIds).toEqual([3, 7]);
  });

  it("narrows to one tracked repository", () => {
    const scope = resolveInsightsScope(REPOS, "7");
    expect(scope).toMatchObject({
      kind: "repository",
      repositoryIds: [7],
      repository: { id: 7, fullName: "acme/zeta" },
    });
  });

  it("refuses untracked, unknown and malformed repositories instead of showing all", () => {
    expect(resolveInsightsScope(REPOS, "9").kind).toBe("unavailable");
    expect(resolveInsightsScope(REPOS, "404").kind).toBe("unavailable");
    expect(resolveInsightsScope(REPOS, "abc").kind).toBe("unavailable");
    // The filter still lists what the user can choose.
    expect(resolveInsightsScope(REPOS, "404").repositories).toHaveLength(2);
  });

  it("has nothing in scope without tracked repositories", () => {
    const scope = resolveInsightsScope([REPOS[2]!], undefined);
    expect(scope).toEqual({ kind: "all", repositoryIds: [], repositories: [] });
  });

  it("builds filter URLs", () => {
    expect(insightsHref("all")).toBe("/insights");
    expect(insightsHref(7)).toBe("/insights?repo=7");
  });
});

describe("display formatting", () => {
  it("formats rates, with a dash for no data", () => {
    expect(formatRate(null)).toBe("–");
    expect(formatRate(0)).toBe("0%");
    expect(formatRate(0.004)).toBe("<1%");
    expect(formatRate(2 / 3)).toBe("67%");
  });

  it("formats durations in days", () => {
    expect(formatDays(null)).toBe("–");
    expect(formatDays(0.01)).toBe("14 min");
    expect(formatDays(0.5)).toBe("12 h");
    expect(formatDays(3.4)).toBe("3 d");
    expect(formatDays(90)).toBe("3.0 mo");
    expect(formatDays(730)).toBe("2.0 y");
  });

  it("formats weeks, token counts and issue lists", () => {
    expect(formatWeek("2026-12-14")).toBe("Dec 14");
    expect(formatCompact(950)).toBe("950");
    expect(formatCompact(12_400)).toBe("12K");
    expect(formatCompact(1_250)).toBe("1.3K");
    expect(formatIssueNumbers([1, 2, 3], 2)).toBe("#1, #2 +1 more");
  });
});
