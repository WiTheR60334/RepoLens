import type { DatabaseHealth } from "@/lib/schemas/health";

export type StatusTone = "positive" | "negative";

export type StatusDisplay = {
  label: string;
  detail: string;
  tone: StatusTone;
};

/** Human-readable summary of a database health result for the dashboard. */
export function describeDatabaseHealth(health: DatabaseHealth): StatusDisplay {
  if (health.status === "up") {
    return {
      label: "Connected",
      detail: `Responded in ${health.latencyMs} ms`,
      tone: "positive",
    };
  }
  return {
    label: "Unavailable",
    detail:
      health.reason === "timeout"
        ? `No response within ${health.latencyMs} ms. A Neon database that was idle can take a few seconds to wake.`
        : "Could not connect. Check DATABASE_URL and that migrations have run.",
    tone: "negative",
  };
}
