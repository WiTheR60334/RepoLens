import { z } from "zod";

/**
 * Public contract of GET /api/health. Client-safe: contains no secrets and
 * is shared by the route, the dashboard and tests.
 */
export const databaseHealthSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("up"),
    latencyMs: z.number().nonnegative(),
  }),
  z.object({
    status: z.literal("down"),
    latencyMs: z.number().nonnegative(),
    reason: z.enum(["timeout", "unreachable"]),
  }),
]);

export const healthReportSchema = z.object({
  status: z.enum(["ok", "error"]),
  timestamp: z.iso.datetime(),
  version: z.string().min(1),
  checks: z.object({
    database: databaseHealthSchema,
  }),
});

export type DatabaseHealth = z.infer<typeof databaseHealthSchema>;
export type HealthReport = z.infer<typeof healthReportSchema>;
