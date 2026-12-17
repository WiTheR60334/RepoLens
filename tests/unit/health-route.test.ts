import { beforeEach, describe, expect, it, vi } from "vitest";

import { healthReportSchema, type HealthReport } from "@/lib/schemas/health";

const getHealthReport = vi.fn<() => Promise<HealthReport>>();
const connection = vi.fn(async () => {});

vi.mock("next/server", () => ({ connection }));
vi.mock("@/server/health/get-health-report", () => ({ getHealthReport }));

const { GET } = await import("../../app/api/health/route");

const baseReport: HealthReport = {
  status: "ok",
  timestamp: "2026-12-17T12:00:00.000Z",
  version: "abc1234",
  checks: { database: { status: "up", latencyMs: 8 } },
};

beforeEach(() => {
  getHealthReport.mockReset();
  connection.mockClear();
});

describe("GET /api/health", () => {
  it("returns 200 with a schema-valid report when the database is up", async () => {
    getHealthReport.mockResolvedValue(baseReport);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(healthReportSchema.parse(await response.json())).toEqual(baseReport);
    expect(connection).toHaveBeenCalledOnce();
  });

  it("returns 503 when the database is down", async () => {
    getHealthReport.mockResolvedValue({
      ...baseReport,
      status: "error",
      checks: { database: { status: "down", latencyMs: 3000, reason: "timeout" } },
    });
    const response = await GET();
    expect(response.status).toBe(503);
    const body = healthReportSchema.parse(await response.json());
    expect(body.checks.database).toEqual({
      status: "down",
      latencyMs: 3000,
      reason: "timeout",
    });
  });
});
