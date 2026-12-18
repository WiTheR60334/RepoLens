import "server-only";

import { z } from "zod";

import { logLevelSchema } from "@/server/shared/log-level";

const postgresUrl = z
  .url({
    protocol: /^postgres(ql)?$/,
    error: "must be a postgres:// or postgresql:// connection string",
  })
  .trim();

/**
 * Every server-side configuration value the app reads. Add a variable here
 * (and to .env.example) before using it; nothing else should read
 * `process.env` directly. Nothing in this schema may use the NEXT_PUBLIC_
 * prefix, because those values are inlined into client bundles.
 */
export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Neon pooled connection string, used by the app at runtime. */
  DATABASE_URL: postgresUrl,
  /** Neon direct (unpooled) connection string, used by drizzle-kit migrations. */
  DATABASE_URL_UNPOOLED: postgresUrl.optional(),
  LOG_LEVEL: logLevelSchema.default("info"),
  /** Set by Vercel on deployments; used to label health responses. */
  VERCEL_GIT_COMMIT_SHA: z.string().trim().min(1).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(
      `Invalid server environment variables:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`,
    );
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Validates an environment source. Error messages name the variable and the
 * rule it broke, never the value, so a bad secret is not echoed into logs.
 * Empty strings are treated as unset, matching how `.env` files are written.
 */
export function parseServerEnv(source: EnvSource): ServerEnv {
  const normalized = Object.fromEntries(
    Object.entries(source).filter(
      ([, value]) => value !== undefined && value.trim() !== "",
    ),
  );

  const result = serverEnvSchema.safeParse(normalized);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => {
        const name = issue.path.join(".") || "(root)";
        const isMissing =
          issue.code === "invalid_type" &&
          issue.path.length === 1 &&
          !(String(issue.path[0]) in normalized);
        const message = isMissing ? "is required" : issue.message;
        return `${name}: ${message}`;
      }),
    );
  }
  return result.data;
}

let cachedEnv: ServerEnv | undefined;

/** Validated server environment, parsed once per server instance. */
export function getServerEnv(): ServerEnv {
  cachedEnv ??= parseServerEnv(process.env);
  return cachedEnv;
}
