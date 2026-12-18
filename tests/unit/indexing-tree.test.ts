import { describe, expect, it } from "vitest";

import { MAX_TREE_REQUESTS, TreeTooLargeError, walkTree } from "@/server/indexing/tree";

import { FakeRepository } from "../helpers/fake-repository";

const excluded = (name: string) => name === "node_modules";

describe("walkTree", () => {
  it("lists regular files with one recursive request", async () => {
    const repo = new FakeRepository()
      .set("a.ts", "a")
      .set("src/b.ts", "b")
      .set("src/deep/c.ts", "c")
      .set("run.sh", "#!/bin/sh\n", "100755")
      .set("link", "a.ts", "120000")
      .set("sub", "", "160000");
    const { treeSha } = repo.commit();
    const walk = await walkTree(repo.source(), treeSha, excluded);
    expect(walk.files.map((f) => f.path)).toEqual([
      "a.ts",
      "run.sh",
      "src/b.ts",
      "src/deep/c.ts",
    ]);
    expect(walk).toMatchObject({ truncated: false, requests: 1 });
    expect(walk.files[0]).toMatchObject({ sizeBytes: 1 });
  });

  it("splits a truncated listing by subtree and skips excluded directories", async () => {
    const repo = new FakeRepository();
    for (let i = 0; i < 5; i++) repo.set(`src/f${i}.ts`, `${i}`);
    for (let i = 0; i < 5; i++) repo.set(`lib/g${i}.ts`, `${i}`);
    for (let i = 0; i < 50; i++) repo.set(`node_modules/p${i}/index.js`, `${i}`);
    repo.set("root.ts", "r");
    const { treeSha } = repo.commit();
    repo.truncateAbove = 10;
    const walk = await walkTree(repo.source(), treeSha, excluded);
    expect(walk.truncated).toBe(true);
    expect(walk.files).toHaveLength(11);
    expect(walk.files.some((f) => f.path.startsWith("node_modules/"))).toBe(false);
    // root (truncated), root level, src, lib; node_modules never listed.
    expect(walk.requests).toBe(4);
  });

  it("gives up on trees that would need too many requests", async () => {
    const repo = new FakeRepository();
    for (let i = 0; i < MAX_TREE_REQUESTS + 5; i++) repo.set(`d${i}/x/a.ts`, `${i}`);
    const { treeSha } = repo.commit();
    repo.truncateAbove = 1;
    await expect(walkTree(repo.source(), treeSha, excluded)).rejects.toBeInstanceOf(
      TreeTooLargeError,
    );
  });
});
