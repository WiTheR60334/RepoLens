import { describe, expect, it } from "vitest";

import {
  buildIndexingPolicy,
  classifyPath,
  compareCandidates,
  DEFAULT_LIMITS,
} from "@/server/indexing/policy";

const policy = buildIndexingPolicy();
const classify = (path: string, size = 100) => classifyPath(path, size, policy);

describe("classifyPath", () => {
  it.each([
    ["src/index.ts", "TypeScript", "source"],
    ["lib/app.py", "Python", "source"],
    ["cmd/server/main.go", "Go", "source"],
    ["Dockerfile", "Dockerfile", "config"],
    ["docker/Dockerfile.dev", "Dockerfile", "config"],
    ["Makefile", "Makefile", "config"],
    ["package.json", "JSON", "config"],
    [".github/workflows/ci.yml", "YAML", "config"],
    ["README.md", "Markdown", "docs"],
    ["docs/architecture.ts", "TypeScript", "docs"],
    ["src/app.test.ts", "TypeScript", "test"],
    ["tests/test_api.py", "Python", "test"],
    ["pkg/handler_test.go", "Go", "test"],
    ["src/__tests__/a.tsx", "TypeScript", "test"],
  ])("includes %s as %s %s", (path, language, category) => {
    expect(classify(path)).toEqual({ included: true, language, category });
  });

  it("treats .env templates as ordinary files rather than secrets", () => {
    // Not a secret, but ".example" is not a supported type either.
    expect(classify(".env.example")).toEqual({
      included: false,
      reason: "unsupported_type",
    });
  });

  it.each([
    ["node_modules/react/index.js", "excluded_directory"],
    ["packages/web/node_modules/x/a.ts", "excluded_directory"],
    ["vendor/github.com/pkg/errors/errors.go", "excluded_directory"],
    ["dist/index.js", "excluded_directory"],
    ["build/main.js", "excluded_directory"],
    [".next/server/app.js", "excluded_directory"],
    ["coverage/lcov.info", "excluded_directory"],
    ["src/__pycache__/a.py", "excluded_directory"],
    ["package-lock.json", "lock_file"],
    ["yarn.lock", "lock_file"],
    ["web/pnpm-lock.yaml", "lock_file"],
    ["Cargo.lock", "lock_file"],
    ["go.sum", "lock_file"],
    ["public/app.min.js", "generated_name"],
    ["static/site.min.css", "generated_name"],
    ["assets/app.js.map", "generated_name"],
    ["api/service.pb.go", "generated_name"],
    ["api/service_pb2.py", "generated_name"],
    ["src/__snapshots__/a.snap", "excluded_directory"],
    ["ui/Form.designer.cs", "generated_name"],
    [".env", "secret_file"],
    ["config/.env.production", "secret_file"],
    ["certs/server.pem", "secret_file"],
    ["deploy/id_rsa", "secret_file"],
    ["logo.png", "unsupported_type"],
    ["font.woff2", "unsupported_type"],
    ["archive.zip", "unsupported_type"],
    ["app.exe", "unsupported_type"],
    ["LICENSE", "unsupported_type"],
  ])("excludes %s (%s)", (path, reason) => {
    expect(classify(path)).toEqual({ included: false, reason });
  });

  it("applies the size limits", () => {
    expect(classify("src/a.ts", 0)).toEqual({ included: false, reason: "empty" });
    expect(classify("src/a.ts", DEFAULT_LIMITS.maxFileBytes)).toMatchObject({
      included: true,
    });
    expect(classify("src/a.ts", DEFAULT_LIMITS.maxFileBytes + 1)).toEqual({
      included: false,
      reason: "too_large",
    });
  });
});

describe("buildIndexingPolicy", () => {
  it("uses safe defaults", () => {
    expect(policy).toMatchObject({
      maxFileBytes: 256 * 1024,
      maxFiles: 5000,
      maxTotalBytes: 50 * 1024 * 1024,
      batchSize: 50,
      fetchConcurrency: 4,
      rateLimitReserve: 500,
    });
  });

  it("honours configured limits, extra types and extra excluded directories", () => {
    const custom = buildIndexingPolicy({
      INDEX_MAX_FILE_BYTES: 1000,
      INDEX_MAX_FILES: 10,
      INDEX_INCLUDE_EXTENSIONS: [".prisma"],
      INDEX_EXCLUDE_EXTENSIONS: [".md", ".prisma"],
      INDEX_EXCLUDE_DIRECTORIES: ["fixtures"],
    });
    expect(custom.maxFileBytes).toBe(1000);
    expect(custom.maxFiles).toBe(10);
    expect(classifyPath("src/a.ts", 1001, custom)).toEqual({
      included: false,
      reason: "too_large",
    });
    expect(classifyPath("README.md", 10, custom)).toEqual({
      included: false,
      reason: "unsupported_type",
    });
    // Exclusion wins over inclusion.
    expect(classifyPath("schema.prisma", 10, custom)).toMatchObject({ included: false });
    expect(classifyPath("test/fixtures/a.ts", 10, custom)).toEqual({
      included: false,
      reason: "excluded_directory",
    });
    const withPrisma = buildIndexingPolicy({ INDEX_INCLUDE_EXTENSIONS: [".prisma"] });
    expect(classifyPath("schema.prisma", 10, withPrisma)).toEqual({
      included: true,
      language: null,
      category: "source",
    });
  });
});

describe("compareCandidates", () => {
  it("orders source, test, config, docs, then shallow paths, then alphabetically", () => {
    const files = [
      { path: "README.md", category: "docs" as const },
      { path: "src/z/deep.ts", category: "source" as const },
      { path: "package.json", category: "config" as const },
      { path: "src/b.ts", category: "source" as const },
      { path: "src/a.ts", category: "source" as const },
      { path: "test/a.test.ts", category: "test" as const },
    ];
    expect([...files].sort(compareCandidates).map((f) => f.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/z/deep.ts",
      "test/a.test.ts",
      "package.json",
      "README.md",
    ]);
  });
});
