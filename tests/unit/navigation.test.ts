import { describe, expect, it } from "vitest";

import { NAV_SECTIONS, isNavItemActive, isNavItemAvailable } from "@/lib/navigation";

describe("isNavItemActive", () => {
  it.each([
    ["/dashboard", "/dashboard", true],
    ["/dashboard/", "/dashboard", true],
    ["/repos/42/issues/7", "/repos", true],
    ["/repository", "/repos", false],
    ["/", "/dashboard", false],
    ["/settings", "/repos", false],
  ])("%s against %s is %s", (pathname, href, expected) => {
    expect(isNavItemActive(pathname, href)).toBe(expected);
  });
});

describe("NAV_SECTIONS", () => {
  const items = NAV_SECTIONS.flatMap((section) => section.items);

  it("has unique hrefs", () => {
    const hrefs = items.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("links only to pages that exist; later sections name their stage", () => {
    const live = items.filter(isNavItemAvailable).map((item) => item.href);
    expect(live).toEqual(["/dashboard", "/repos", "/demo", "/insights", "/reviews"]);
    for (const item of items.filter((entry) => !isNavItemAvailable(entry))) {
      expect(item.plannedStage).toBeGreaterThan(1);
    }
  });
});
