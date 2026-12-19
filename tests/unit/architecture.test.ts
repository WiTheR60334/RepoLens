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

describe("product mode separation", () => {
  const importsOf = (dir: string) =>
    listSourceFiles(join(root, dir)).map((file) => ({
      file: relative(root, file),
      imports: [...readFileSync(file, "utf8").matchAll(/from ["']([^"']+)["']/g)].map(
        (match) => match[1] ?? "",
      ),
    }));

  it("public demo mode does not use the GitHub App, the database or stored sessions", () => {
    const forbidden = /^@\/server\/(github-app|db|auth)(\/|$)/;
    const offenders = importsOf("src/server/public-demo").filter(({ imports }) =>
      imports.some((path) => forbidden.test(path)),
    );
    expect(offenders).toEqual([]);
  });

  it("the GitHub App does not use public demo code", () => {
    const offenders = importsOf("src/server/github-app").filter(({ imports }) =>
      imports.some((path) => path.startsWith("@/server/public-demo")),
    );
    expect(offenders).toEqual([]);
  });

  it("shared GitHub API plumbing depends on neither mode", () => {
    const offenders = importsOf("src/server/github-api").filter(({ imports }) =>
      imports.some((path) => /^@\/server\/(github-app|public-demo|auth|db)/.test(path)),
    );
    expect(offenders).toEqual([]);
  });

  it("workflow functions import only the workflow SDK, the step file and pure orchestration", () => {
    // Workflow code runs in a deterministic sandbox without Node.js APIs;
    // everything with side effects belongs in a step.
    const allowed =
      /^(workflow|\.\/steps|@\/server\/(indexing|triage|investigation)\/drive)$/;
    const offenders = listSourceFiles(join(root, "src/workflows"))
      .filter((file) => /^\s*["']use workflow["']/m.test(readFileSync(file, "utf8")))
      .flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/from ["']([^"']+)["']/g)]
          .map((match) => match[1] ?? "")
          .filter((path) => !allowed.test(path))
          .map((path) => `${relative(root, file)} imports ${path}`),
      );
    expect(offenders).toEqual([]);
  });

  it("no code path mints a GitHub token with write permissions yet", () => {
    const offenders = listSourceFiles(join(root, "src/server"))
      .filter((file) => /:\s*"write"/.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});
