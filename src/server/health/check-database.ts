import "server-only";

import type { DatabaseHealth } from "@/lib/schemas/health";
import type { Logger } from "@/server/shared/logger";

/** Runs a trivial query; resolves if the database answered. */
export type DatabaseProbe = () => Promise<void>;

export const DEFAULT_DB_CHECK_TIMEOUT_MS = 3_000;

class ProbeTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Database probe exceeded ${timeoutMs} ms`);
    this.name = "ProbeTimeoutError";
  }
}

export interface CheckDatabaseOptions {
  timeoutMs?: number;
  logger?: Pick<Logger, "warn">;
  clock?: () => number;
}

/**
 * Measures database reachability. Never throws: failures become a "down"
 * result with a coarse reason, and details go only to the server log so
 * hostnames and driver messages are not exposed publicly.
 */
export async function checkDatabase(
  probe: DatabaseProbe,
  options: CheckDatabaseOptions = {},
): Promise<DatabaseHealth> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DB_CHECK_TIMEOUT_MS;
  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  const elapsed = () => Math.max(0, Math.round(clock() - started));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProbeTimeoutError(timeoutMs)), timeoutMs);
  });

  try {
    await Promise.race([probe(), timeout]);
    return { status: "up", latencyMs: elapsed() };
  } catch (error) {
    const reason = error instanceof ProbeTimeoutError ? "timeout" : "unreachable";
    options.logger?.warn("health.database.down", { reason, error });
    return { status: "down", latencyMs: elapsed(), reason };
  } finally {
    clearTimeout(timer);
  }
}
