import "server-only";

import { attachDatabasePool } from "@vercel/functions";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "@/server/db/schema";
import { getServerEnv } from "@/server/env";
import { logger } from "@/server/shared/logger";

export type Database = NodePgDatabase<typeof schema>;
/** A Drizzle transaction handle, as passed to `db.transaction()` callbacks. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Anything that can run queries: the database or an open transaction. */
export type Executor = Database | Transaction;

/**
 * Pool sizing for Vercel Fluid compute: one small pool per function
 * instance, reused across concurrent requests. DATABASE_URL points at Neon's
 * pooled (PgBouncer) endpoint, so many instances can share it safely.
 */
const POOL_OPTIONS = {
  max: 5,
  idleTimeoutMillis: 5_000,
  connectionTimeoutMillis: 5_000,
} as const;

// Cached on globalThis so dev-server hot reloads reuse one pool instead of
// leaking a new one on every edit.
const globalForDb = globalThis as typeof globalThis & {
  __repolensPool?: Pool;
  __repolensDb?: Database;
};

export function createPool(connectionString: string): Pool {
  const pool = new Pool({ connectionString, ...POOL_OPTIONS });
  // An idle client can error (e.g. Neon scales to zero). Without a listener
  // that error would crash the process.
  pool.on("error", (error) => {
    logger.error("db.pool.idle_client_error", { error });
  });
  // Lets Vercel close idle connections before the instance is suspended.
  attachDatabasePool(pool);
  return pool;
}

export function getPool(): Pool {
  globalForDb.__repolensPool ??= createPool(getServerEnv().DATABASE_URL);
  return globalForDb.__repolensPool;
}

/** Drizzle client bound to the shared pool. Server-only. */
export function getDb(): Database {
  globalForDb.__repolensDb ??= drizzle({ client: getPool(), schema });
  return globalForDb.__repolensDb;
}
