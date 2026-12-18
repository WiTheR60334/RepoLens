import "server-only";

import { sql } from "drizzle-orm";

import type { HealthReport } from "@/lib/schemas/health";
import { getDb } from "@/server/db/client";
import { getServerEnv } from "@/server/env";
import { checkDatabase, type DatabaseProbe } from "@/server/health/check-database";
import { logger } from "@/server/shared/logger";

export const pingDatabase: DatabaseProbe = async () => {
  await getDb().execute(sql`select 1`);
};

export interface HealthReportDeps {
  probeDatabase?: DatabaseProbe;
  now?: () => Date;
  version?: string;
}

/** Aggregates all health checks into the public health report. */
export async function getHealthReport(
  deps: HealthReportDeps = {},
): Promise<HealthReport> {
  const database = await checkDatabase(deps.probeDatabase ?? pingDatabase, {
    logger,
  });
  const version =
    deps.version ?? getServerEnv().VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local";

  return {
    status: database.status === "up" ? "ok" : "error",
    timestamp: (deps.now ?? (() => new Date()))().toISOString(),
    version,
    checks: { database },
  };
}
