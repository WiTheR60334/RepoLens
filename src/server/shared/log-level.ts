import "server-only";

import { z } from "zod";

/**
 * Log levels in ascending order of severity. Kept in its own module so that
 * both the env schema and the logger can share it without a circular import.
 */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export const logLevelSchema = z.enum(LOG_LEVELS);

export type LogLevel = z.infer<typeof logLevelSchema>;
