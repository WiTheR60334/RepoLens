import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url).pathname;

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listSourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("server/client boundary", () => {
  it("every src/server module imports server-only (schema files excepted)", () => {
    // Schema files are also loaded by drizzle-kit, outside Next.js, where the
    // server-only package would throw. They hold table definitions only.
    const missing = listSourceFiles(join(root, "src/server"))
      .filter((file) => !file.includes("/src/server/db/schema/"))
      .filter((file) => !/^import "server-only";$/m.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(missing).toEqual([]);
  });

  it("no client component imports server modules", () => {
    const offenders = [
      ...listSourceFiles(join(root, "src")),
      ...listSourceFiles(join(root, "app")),
    ]
      .filter((file) => /^["']use client["'];?$/m.test(readFileSync(file, "utf8")))
      .filter((file) => /from ["']@\/server\//.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});
