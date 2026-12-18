import { describe, expect, it } from "vitest";

import { planIndexChanges } from "@/server/indexing/diff";
import { buildIndexingPolicy } from "@/server/indexing/policy";

const file = (path: string, blobSha: string, sizeBytes = 10) => ({
  path,
  blobSha,
  sizeBytes,
});
const policy = buildIndexingPolicy();

describe("planIndexChanges", () => {
  it("classifies every file as added, modified, unchanged or deleted by blob SHA", () => {
    const plan = planIndexChanges({
      tree: [
        file("a.ts", "1"),
        file("b.ts", "2b"),
        file("c.ts", "3"),
        file("node_modules/x.js", "9"),
      ],
      stored: [
        { path: "b.ts", blobSha: "2", extractorVersion: 1 },
        { path: "c.ts", blobSha: "3", extractorVersion: 1 },
        { path: "gone.ts", blobSha: "4", extractorVersion: 1 },
      ],
      policy,
      extractorVersion: 1,
    });
    expect(plan.added.map((f) => f.path)).toEqual(["a.ts"]);
    expect(plan.modified.map((f) => f.path)).toEqual(["b.ts"]);
    expect(plan.unchanged).toBe(1);
    expect(plan.deleted).toEqual(["gone.ts"]);
    expect(plan.excluded).toBe(1);
    expect(plan.excludedByReason).toEqual({ excluded_directory: 1 });
  });

  it("finds nothing to do for an unchanged tree", () => {
    const tree = [file("a.ts", "1"), file("b.ts", "2")];
    const plan = planIndexChanges({
      tree,
      stored: tree.map((f) => ({
        path: f.path,
        blobSha: f.blobSha,
        extractorVersion: 1,
      })),
      policy,
      extractorVersion: 1,
    });
    expect(plan).toMatchObject({ added: [], modified: [], deleted: [], unchanged: 2 });
  });

  it("re-processes files stored by an older extractor", () => {
    const plan = planIndexChanges({
      tree: [file("a.ts", "1")],
      stored: [{ path: "a.ts", blobSha: "1", extractorVersion: 0 }],
      policy,
      extractorVersion: 1,
    });
    expect(plan.modified.map((f) => f.path)).toEqual(["a.ts"]);
  });

  it("drops stored files that the policy now excludes", () => {
    const plan = planIndexChanges({
      tree: [file("big.ts", "1", 10_000_000)],
      stored: [{ path: "big.ts", blobSha: "1", extractorVersion: 1 }],
      policy,
      extractorVersion: 1,
    });
    expect(plan.deleted).toEqual(["big.ts"]);
    expect(plan.excludedByReason).toEqual({ too_large: 1 });
  });

  it("applies the file and byte limits in priority order", () => {
    const limited = buildIndexingPolicy({
      INDEX_MAX_FILES: 2,
      INDEX_MAX_TOTAL_BYTES: 100,
    });
    const plan = planIndexChanges({
      tree: [
        file("README.md", "1", 10),
        file("src/big.ts", "2", 95),
        file("src/a.ts", "3", 50),
        file("src/b.ts", "4", 40),
      ],
      stored: [],
      policy: limited,
      extractorVersion: 1,
    });
    // a.ts (50) fits; big.ts (95) would exceed 100 bytes; b.ts (40) fits; then the file limit.
    expect(plan.candidates.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(plan.overLimit).toBe(2);
  });
});
