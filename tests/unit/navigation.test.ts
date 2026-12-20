import { describe, expect, it } from "vitest";

import {
  NAV_SECTIONS,
  breadcrumbsFor,
  isNavItemActive,
  isNavItemAvailable,
} from "@/lib/navigation";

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

  it("links only to pages that exist", () => {
    const live = items.filter(isNavItemAvailable).map((item) => item.href);
    expect(live).toEqual(["/dashboard", "/repos", "/reviews", "/insights", "/demo"]);
    expect(items.filter((entry) => !isNavItemAvailable(entry))).toEqual([]);
  });
});

describe("breadcrumbsFor", () => {
  it.each([
    ["/", []],
    ["/unknown", []],
    ["/dashboard", [{ label: "Overview" }]],
    ["/repos", [{ label: "Repositories" }]],
    [
      "/repos/42/issues",
      [{ label: "Repositories", href: "/repos" }, { label: "Issues" }],
    ],
    [
      "/repos/42/issues/7",
      [
        { label: "Repositories", href: "/repos" },
        { label: "Issues", href: "/repos/42/issues" },
        { label: "#7" },
      ],
    ],
    ["/demo", [{ label: "Public demo" }]],
  ])("%s", (pathname, expected) => {
    expect(breadcrumbsFor(pathname)).toEqual(expected);
  });
});
