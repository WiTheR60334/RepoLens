import { connection } from "next/server";

import { getHealthReport } from "@/server/health/get-health-report";

/**
 * GET /api/health: liveness and database reachability. Public, so it
 * reports only coarse status and latency, never connection details.
 */
export async function GET() {
  // Run at request time: a health check must never be prerendered or cached.
  await connection();

  const report = await getHealthReport();
  return Response.json(report, {
    status: report.status === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
