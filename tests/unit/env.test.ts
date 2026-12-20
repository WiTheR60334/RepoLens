import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EnvValidationError, parseServerEnv, serverEnvSchema } from "@/server/env";

const validDatabaseUrl =
  "postgresql://user:pass@db.example.test:5432/repolens?sslmode=require";

describe("parseServerEnv", () => {
  it("accepts a minimal valid environment and applies defaults", () => {
    const env = parseServerEnv({ DATABASE_URL: validDatabaseUrl });
    expect(env.DATABASE_URL).toBe(validDatabaseUrl);
    expect(env.NODE_ENV).toBe("development");
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.DATABASE_URL_UNPOOLED).toBeUndefined();
  });

  it("accepts the postgres:// scheme as well as postgresql://", () => {
    const env = parseServerEnv({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(env.DATABASE_URL).toBe("postgres://u:p@localhost:5432/db");
  });

  it("reports a missing DATABASE_URL as required", () => {
    expect(() => parseServerEnv({})).toThrowError(EnvValidationError);
    try {
      parseServerEnv({});
    } catch (error) {
      expect((error as EnvValidationError).issues).toEqual(["DATABASE_URL: is required"]);
    }
  });

  it("treats empty strings as unset", () => {
    expect(() => parseServerEnv({ DATABASE_URL: "   " })).toThrowError(
      /DATABASE_URL: is required/,
    );
    const env = parseServerEnv({ DATABASE_URL: validDatabaseUrl, LOG_LEVEL: "" });
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("rejects non-postgres URLs without echoing the value", () => {
    const secretish = "https://user:supersecret@example.test/db";
    try {
      parseServerEnv({ DATABASE_URL: secretish });
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const message = (error as Error).message;
      expect(message).toContain("DATABASE_URL");
      expect(message).not.toContain("supersecret");
    }
  });

  it("rejects an unknown LOG_LEVEL", () => {
    expect(() =>
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, LOG_LEVEL: "verbose" }),
    ).toThrowError(/LOG_LEVEL/);
  });

  it("collects every problem in one error", () => {
    try {
      parseServerEnv({ LOG_LEVEL: "loud", NODE_ENV: "staging" });
      expect.unreachable("should have thrown");
    } catch (error) {
      const issues = (error as EnvValidationError).issues;
      expect(issues).toHaveLength(3);
      expect(issues.join("\n")).toMatch(/NODE_ENV/);
    }
  });
});

describe(".env.example", () => {
  const example = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  const assignments = example
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [name, ...rest] = line.split("=");
      return { name: name ?? "", value: rest.join("=") };
    });

  it("documents every variable the server schema reads, except Vercel-provided ones", () => {
    const documented = new Set(assignments.map((entry) => entry.name));
    const expected = Object.keys(serverEnvSchema.shape).filter(
      (name) => name !== "NODE_ENV" && !name.startsWith("VERCEL_"),
    );
    for (const name of expected) expect(documented).toContain(name);
  });

  it("contains no real credentials", () => {
    for (const { name, value } of assignments) {
      expect(value, `${name} should be empty in .env.example`).toBe("");
    }
  });

  it("never uses the NEXT_PUBLIC_ prefix for server variables", () => {
    for (const name of Object.keys(serverEnvSchema.shape)) {
      expect(name.startsWith("NEXT_PUBLIC_")).toBe(false);
    }
  });
});

describe("GitHub variable groups", () => {
  const signIn = {
    BETTER_AUTH_SECRET: "a".repeat(32),
    BETTER_AUTH_URL: "https://repolens.example.test/",
    GITHUB_OAUTH_CLIENT_ID: "Ov23li-client",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-secret",
  };
  const app = {
    GITHUB_APP_ID: "123456",
    GITHUB_APP_SLUG: "repolens-dev",
    GITHUB_APP_CLIENT_ID: "Iv23li-client",
    GITHUB_APP_CLIENT_SECRET: "app-secret",
    GITHUB_APP_PRIVATE_KEY:
      "-----BEGIN RSA PRIVATE KEY-----\\nMIIEabc\\n-----END RSA PRIVATE KEY-----",
    GITHUB_APP_WEBHOOK_SECRET: "w".repeat(24),
  };

  it.each([
    ["repolens-dev", "repolens-dev"],
    ["RepoLens-Dev", "repolens-dev"],
    ["https://github.com/apps/repolens-dev", "repolens-dev"],
    ["github.com/apps/repolens-dev/", "repolens-dev"],
  ])("normalizes the App slug %s", (input, expected) => {
    const env = parseServerEnv({
      DATABASE_URL: validDatabaseUrl,
      ...signIn,
      ...app,
      GITHUB_APP_SLUG: input,
    });
    expect(env.GITHUB_APP_SLUG).toBe(expected);
  });

  it.each([
    "RepoLens Dev",
    "https://github.com/settings/apps/repolens-dev",
    "Iv23li-client!",
  ])("rejects an App slug that is not a slug: %s", (input) => {
    expect(() =>
      parseServerEnv({
        DATABASE_URL: validDatabaseUrl,
        ...signIn,
        ...app,
        GITHUB_APP_SLUG: input,
      }),
    ).toThrow(/GITHUB_APP_SLUG: must be the App's URL slug/);
  });

  it("leaves GitHub features unconfigured when no group variables are set", () => {
    const env = parseServerEnv({ DATABASE_URL: validDatabaseUrl });
    expect(env.BETTER_AUTH_SECRET).toBeUndefined();
    expect(env.GITHUB_APP_ID).toBeUndefined();
    expect(env.PUBLIC_REPOSITORIES_ONLY).toBe(false);
  });

  it("accepts complete groups, trims the URL and unescapes the private key", () => {
    const env = parseServerEnv({ DATABASE_URL: validDatabaseUrl, ...signIn, ...app });
    expect(env.BETTER_AUTH_URL).toBe("https://repolens.example.test");
    expect(env.GITHUB_APP_PRIVATE_KEY).toBe(
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----",
    );
  });

  it("names every missing variable of a partly configured group", () => {
    try {
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, ...signIn, GITHUB_APP_ID: "1" });
      expect.unreachable("should have thrown");
    } catch (error) {
      const issues = (error as EnvValidationError).issues;
      expect(issues).toContain(
        "GITHUB_APP_WEBHOOK_SECRET: is required when any GitHub App variable is set",
      );
      expect(issues).toHaveLength(5);
    }
  });

  it("requires sign-in to be configured for the GitHub App", () => {
    expect(() => parseServerEnv({ DATABASE_URL: validDatabaseUrl, ...app })).toThrowError(
      /BETTER_AUTH_SECRET: GitHub App installs need GitHub sign-in/,
    );
  });

  it("rejects short secrets and keys that are not PEM, without echoing them", () => {
    try {
      parseServerEnv({
        DATABASE_URL: validDatabaseUrl,
        ...signIn,
        ...app,
        BETTER_AUTH_SECRET: "tooshort-secret",
        GITHUB_APP_PRIVATE_KEY: "not-a-key-secretvalue",
      });
      expect.unreachable("should have thrown");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toMatch(/BETTER_AUTH_SECRET: must be at least 32 characters/);
      expect(message).toMatch(/GITHUB_APP_PRIVATE_KEY: must be a PEM private key/);
      expect(message).not.toContain("tooshort-secret");
      expect(message).not.toContain("secretvalue");
    }
  });

  it("allows private repositories unless PUBLIC_REPOSITORIES_ONLY is true", () => {
    const base = { DATABASE_URL: validDatabaseUrl };
    expect(parseServerEnv(base).PUBLIC_REPOSITORIES_ONLY).toBe(false);
    expect(
      parseServerEnv({ ...base, PUBLIC_REPOSITORIES_ONLY: "false" })
        .PUBLIC_REPOSITORIES_ONLY,
    ).toBe(false);
    expect(
      parseServerEnv({ ...base, PUBLIC_REPOSITORIES_ONLY: "true" })
        .PUBLIC_REPOSITORIES_ONLY,
    ).toBe(true);
    expect(() =>
      parseServerEnv({ ...base, PUBLIC_REPOSITORIES_ONLY: "yes" }),
    ).toThrowError(/PUBLIC_REPOSITORIES_ONLY: must be "true" or "false"/);
  });
});

describe("indexing settings", () => {
  it("parses limits and lists, normalizing case and spaces", () => {
    const env = parseServerEnv({
      DATABASE_URL: validDatabaseUrl,
      INDEX_MAX_FILE_BYTES: "1048576",
      INDEX_MAX_FILES: "200",
      INDEX_INCLUDE_EXTENSIONS: " .Vue, .astro ,",
      INDEX_EXCLUDE_DIRECTORIES: "fixtures,Examples",
      INDEX_RATE_LIMIT_RESERVE: "0",
      GITHUB_API_URL: "http://127.0.0.1:4010/",
    });
    expect(env.INDEX_MAX_FILE_BYTES).toBe(1048576);
    expect(env.INDEX_MAX_FILES).toBe(200);
    expect(env.INDEX_INCLUDE_EXTENSIONS).toEqual([".vue", ".astro"]);
    expect(env.INDEX_EXCLUDE_DIRECTORIES).toEqual(["fixtures", "examples"]);
    expect(env.INDEX_RATE_LIMIT_RESERVE).toBe(0);
    expect(env.GITHUB_API_URL).toBe("http://127.0.0.1:4010");
  });

  it("rejects limits out of range and malformed extensions", () => {
    expect(() =>
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, INDEX_MAX_FILES: "0" }),
    ).toThrowError(/INDEX_MAX_FILES: must be at least 1/);
    expect(() =>
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, INDEX_BATCH_SIZE: "abc" }),
    ).toThrowError(/INDEX_BATCH_SIZE/);
    expect(() =>
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, INDEX_INCLUDE_EXTENSIONS: "vue" }),
    ).toThrowError(/INDEX_INCLUDE_EXTENSIONS: must be a comma-separated list/);
  });

  it("requires a long enough CRON_SECRET", () => {
    expect(() =>
      parseServerEnv({ DATABASE_URL: validDatabaseUrl, CRON_SECRET: "short" }),
    ).toThrowError(/CRON_SECRET: must be at least 16 characters/);
  });
});
