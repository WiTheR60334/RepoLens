import { readFileSync } from "node:fs";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auditLog } from "@/server/db/schema";
import * as schema from "@/server/db/schema";
import { checkDatabase } from "@/server/health/check-database";

/**
 * Runs the real migrations against a disposable Postgres with pgvector.
 * Locally: TEST_DATABASE_URL=postgres://... npm run test:integration
 * In CI: provided by the pgvector service container.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at an empty Postgres database with pgvector available.",
  );
}

const pool = new Pool({ connectionString: url, max: 2 });
const db = drizzle({ client: pool, schema });

beforeAll(async () => {
  // Start from an empty database so the migrations are tested end to end.
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await pool.end();
});

describe("migrations", () => {
  it("enable pgvector", async () => {
    const result = await pool.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname = 'vector'",
    );
    expect(result.rows).toEqual([{ extname: "vector" }]);
    const distance = await pool.query<{ d: number }>(
      "SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector AS d",
    );
    expect(distance.rows[0]?.d).toBeCloseTo(1);
  });

  it("are recorded so a second run is a no-op", async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    const applied = await pool.query("SELECT id FROM drizzle.__drizzle_migrations");
    const journal = JSON.parse(readFileSync("./drizzle/meta/_journal.json", "utf8")) as {
      entries: unknown[];
    };
    expect(applied.rowCount).toBe(journal.entries.length);
  });
});

describe("audit_log", () => {
  it("accepts inserts with defaults", async () => {
    const [row] = await db
      .insert(auditLog)
      .values({ actor: "system", action: "test.inserted" })
      .returning();
    expect(row).toMatchObject({
      actor: "system",
      action: "test.inserted",
      targetType: null,
      metadata: {},
    });
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("rejects updates", async () => {
    await expect(
      db
        .update(auditLog)
        .set({ action: "tampered" })
        .where(sql`true`),
    ).rejects.toThrow();
    const cause = await pool
      .query("UPDATE audit_log SET action = 'tampered'")
      .catch((error: Error) => error.message);
    expect(cause).toMatch(/append-only: UPDATE/);
  });

  it("rejects deletes", async () => {
    const cause = await pool
      .query("DELETE FROM audit_log")
      .catch((error: Error) => error.message);
    expect(cause).toMatch(/append-only: DELETE/);
  });
});

describe("database health check", () => {
  it("reports up against a live database", async () => {
    const result = await checkDatabase(async () => {
      await db.execute(sql`select 1`);
    });
    expect(result.status).toBe("up");
  });

  it("reports unreachable for a server that is not listening", async () => {
    const deadPool = new Pool({
      connectionString: "postgres://nobody:nothing@127.0.0.1:1/none",
      connectionTimeoutMillis: 1_000,
    });
    try {
      const result = await checkDatabase(async () => {
        await deadPool.query("select 1");
      });
      expect(result).toMatchObject({ status: "down", reason: "unreachable" });
    } finally {
      await deadPool.end();
    }
  });
});
