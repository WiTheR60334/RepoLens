import { describe, expect, it } from "vitest";

import { healthReportSchema } from "@/lib/schemas/health";
import { getHealthReport } from "@/server/health/get-health-report";

const fixedNow = () => new Date("2026-12-17T12:00:00.000Z");

describe("getHealthReport", () => {
  it("is ok when the database probe succeeds", async () => {
    const report = await getHealthReport({
      probeDatabase: async () => {},
      now: fixedNow,
      version: "abc1234",
    });
    expect(healthReportSchema.parse(report)).toMatchObject({
      status: "ok",
      timestamp: "2026-12-17T12:00:00.000Z",
      version: "abc1234",
      checks: { database: { status: "up" } },
    });
  });

  it("is error when the database probe fails", async () => {
    const report = await getHealthReport({
      probeDatabase: () => Promise.reject(new Error("down")),
      now: fixedNow,
      version: "abc1234",
    });
    expect(report.status).toBe("error");
    expect(report.checks.database).toMatchObject({
      status: "down",
      reason: "unreachable",
    });
  });
});
