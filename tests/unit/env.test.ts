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
