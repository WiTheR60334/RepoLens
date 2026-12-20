import { describe, expect, it } from "vitest";

import { formatRelative, formatUtc, plural } from "@/lib/format";

const now = new Date("2026-12-20T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("formatRelative", () => {
  it.each([
    [ago(-5_000), "just now"],
    [ago(30_000), "just now"],
    [ago(5 * 60_000), "5 min ago"],
    [ago(3 * 3_600_000), "3 h ago"],
    [ago(30 * 3_600_000), "yesterday"],
    [ago(4 * 86_400_000), "4 days ago"],
    [ago(45 * 86_400_000), "2026-11-05"],
  ])("%s → %s", (date, expected) => {
    expect(formatRelative(date, now)).toBe(expected);
  });
});

describe("formatUtc and plural", () => {
  it("formats an exact UTC time", () => {
    expect(formatUtc(new Date("2026-12-20T14:05:09Z"))).toBe("2026-12-20 14:05 UTC");
  });
  it("pluralises", () => {
    expect(plural(1, "issue")).toBe("1 issue");
    expect(plural(1200, "issue")).toBe("1,200 issues");
    expect(plural(2, "repository", "repositories")).toBe("2 repositories");
  });
});
