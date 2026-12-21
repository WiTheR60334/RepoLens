import "server-only";

import { z } from "zod";

import { logLevelSchema } from "@/server/shared/log-level";

const httpUrl = z
  .url({ protocol: /^https?$/, error: "must be an http:// or https:// URL" })
  .trim()
  .transform((value) => value.replace(/\/+$/, ""));

const nonEmpty = z.string().trim().min(1);

/** "true" limits RepoLens to public repositories; unset or "false" allows private ones. */
export const publicRepositoriesOnlySchema = z
  .enum(["true", "false"], { error: 'must be "true" or "false"' })
  .default("false")
  .transform((value) => value === "true");

/**
 * Variables that only make sense together. A group may be entirely unset
 * (the feature is then reported as "not configured" instead of crashing the
 * deployment), but a partly configured group fails validation at boot.
 */
export const ENV_GROUPS = {
  "GitHub sign-in": [
    "BETTER_AUTH_SECRET",
    "BETTER_AUTH_URL",
    "GITHUB_OAUTH_CLIENT_ID",
    "GITHUB_OAUTH_CLIENT_SECRET",
  ],
  "GitHub App": [
    "GITHUB_APP_ID",
    "GITHUB_APP_SLUG",
    "GITHUB_APP_CLIENT_ID",
    "GITHUB_APP_CLIENT_SECRET",
    "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_APP_WEBHOOK_SECRET",
  ],
} as const;

const positiveInt = (min: number, max: number) =>
  z.coerce
    .number({ error: "must be a whole number" })
    .int({ error: "must be a whole number" })
    .min(min, { error: `must be at least ${min}` })
    .max(max, { error: `must be at most ${max}` });

const commaList = (item: RegExp, error: string) =>
  z
    .string()
    .transform((value) =>
      value
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter((part) => part !== ""),
    )
    .pipe(z.array(z.string().regex(item, { error })));

const extensionList = commaList(
  /^\.[a-z0-9_+-]{1,20}$/,
  "must be a comma-separated list of extensions such as .vue,.astro",
);
const nameList = commaList(
  /^[a-z0-9_.@+-]{1,100}$/,
  "must be a comma-separated list of directory names",
);

const modelId = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{1,80}$/, {
    error: "must be a model ID such as gemini-embedding-001",
  });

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
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    /** Neon pooled connection string, used by the app at runtime. */
    DATABASE_URL: postgresUrl,
    /** Neon direct (unpooled) connection string, used by drizzle-kit migrations. */
    DATABASE_URL_UNPOOLED: postgresUrl.optional(),
    LOG_LEVEL: logLevelSchema.default("info"),
    /** Set by Vercel on deployments; used to label health responses. */
    VERCEL_GIT_COMMIT_SHA: z.string().trim().min(1).optional(),

    // GitHub sign-in (Better Auth with a GitHub OAuth App, decision D2).
    /** Signs sessions and encrypts stored OAuth tokens. At least 32 characters. */
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, { error: "must be at least 32 characters" })
      .optional(),
    /** Public origin of the app, e.g. https://repolens.example.com. */
    BETTER_AUTH_URL: httpUrl.optional(),
    /** OAuth App used only for sign-in; requests read:user and user:email. */
    GITHUB_OAUTH_CLIENT_ID: nonEmpty.optional(),
    GITHUB_OAUTH_CLIENT_SECRET: nonEmpty.optional(),

    // GitHub App (installation-scoped repository access and webhooks).
    GITHUB_APP_ID: z
      .string()
      .trim()
      .regex(/^\d+$/, { error: "must be the numeric App ID" })
      .optional(),
    /**
     * The App's URL name, as in https://github.com/apps/<slug>. The full public
     * URL is accepted too, and case is ignored because GitHub slugs are
     * lowercase. The display name ("My App") is still rejected.
     */
    GITHUB_APP_SLUG: z
      .string()
      .trim()
      .transform((value) =>
        value
          .replace(/^(https?:\/\/)?(www\.)?github\.com\/apps\//i, "")
          .replace(/\/+$/, "")
          .toLowerCase(),
      )
      .pipe(
        z.string().regex(/^[a-z0-9][a-z0-9-]*$/, {
          error:
            "must be the App's URL slug, the last part of https://github.com/apps/<slug> (not its display name)",
        }),
      )
      .optional(),
    GITHUB_APP_CLIENT_ID: nonEmpty.optional(),
    GITHUB_APP_CLIENT_SECRET: nonEmpty.optional(),
    /**
     * PEM private key. Literal "\\n" sequences are turned into newlines so the
     * key can be pasted as one line.
     */
    GITHUB_APP_PRIVATE_KEY: z
      .string()
      .transform((value) => value.replace(/\\n/g, "\n").trim())
      .pipe(
        z
          .string()
          .regex(
            /^-----BEGIN (RSA )?PRIVATE KEY-----[\s\S]+-----END (RSA )?PRIVATE KEY-----$/,
            {
              error: "must be a PEM private key",
            },
          ),
      )
      .optional(),
    GITHUB_APP_WEBHOOK_SECRET: z
      .string()
      .min(20, { error: "must be at least 20 characters" })
      .optional(),

    /**
     * GitHub REST API origin. Defaults to https://api.github.com; set it only
     * for GitHub Enterprise Server or a local fake GitHub in development.
     */
    GITHUB_API_URL: httpUrl.optional(),

    // Repository indexing limits. Every limit has a safe default; see
    // src/server/indexing/policy.ts for what each one excludes.
    /** Largest file, in bytes, whose content is downloaded and kept. */
    INDEX_MAX_FILE_BYTES: positiveInt(1, 100 * 1024 * 1024).optional(),
    /** Most files indexed per repository; the rest are left out by priority. */
    INDEX_MAX_FILES: positiveInt(1, 200_000).optional(),
    /** Most bytes of content kept per repository. */
    INDEX_MAX_TOTAL_BYTES: positiveInt(1, 2 * 1024 * 1024 * 1024).optional(),
    /** Extra file extensions to index, comma separated, e.g. ".vue,.astro". */
    INDEX_INCLUDE_EXTENSIONS: extensionList.optional(),
    /** File extensions never to index, comma separated; wins over includes. */
    INDEX_EXCLUDE_EXTENSIONS: extensionList.optional(),
    /** Extra directory names to skip anywhere in the tree, comma separated. */
    INDEX_EXCLUDE_DIRECTORIES: nameList.optional(),
    /** Files downloaded per durable step. */
    INDEX_BATCH_SIZE: positiveInt(1, 500).optional(),
    /** Parallel blob downloads inside one step. */
    INDEX_FETCH_CONCURRENCY: positiveInt(1, 16).optional(),
    /**
     * GitHub requests per hour to leave for everything else. Indexing pauses
     * until the limit resets when fewer remain.
     */
    INDEX_RATE_LIMIT_RESERVE: positiveInt(0, 10_000).optional(),
    /** Authenticates Vercel Cron calls to /api/cron/indexing (Bearer token). */
    CRON_SECRET: z
      .string()
      .min(16, { error: "must be at least 16 characters" })
      .optional(),

    // Issue triage (Stage 4) with Google Gemini. Without GEMINI_API_KEY the
    // rest of the app works and triage reports "not configured".
    /** Gemini Developer API key (Google AI Studio). */
    GEMINI_API_KEY: nonEmpty.optional(),
    /** Model for classification and extraction. */
    GEMINI_CLASSIFY_MODEL: modelId.optional(),
    /** Model that judges whether retrieved candidates are real duplicates. */
    GEMINI_DUPLICATE_MODEL: modelId.optional(),
    /** Model that writes issue investigation reports (Stage 5). */
    GEMINI_INVESTIGATION_MODEL: modelId.optional(),
    /** Embedding model; vectors are stored at 768 dimensions (decision D5). */
    GEMINI_EMBEDDING_MODEL: modelId.optional(),
    /** Per-request timeout for Gemini calls, in milliseconds. */
    GEMINI_TIMEOUT_MS: positiveInt(1_000, 300_000).optional(),
    /**
     * Most Gemini requests (generation and embedding batches) in any 24
     * hours, across the app. Runs wait for the window to move on beyond it.
     */
    AI_DAILY_REQUEST_LIMIT: positiveInt(1, 1_000_000).optional(),
    /** Triage new and reopened issues automatically when GitHub reports them. */
    TRIAGE_AUTO: z.enum(["true", "false"]).optional(),
    /** Most issues mirrored per repository (the most recently updated win). */
    TRIAGE_MAX_ISSUES_PER_REPOSITORY: positiveInt(1, 50_000).optional(),
    /** Retrieved candidates sent to the model for each triaged issue. */
    TRIAGE_CANDIDATE_LIMIT: positiveInt(1, 20).optional(),
    /** Most source-code excerpts sent to the model in one investigation. */
    INVESTIGATION_MAX_CODE_EXCERPTS: positiveInt(1, 30).optional(),

    /**
     * Decision D1 (revised Dec 2026): private and internal repositories can be
     * tracked. Set to "true" to go back to public repositories only; the
     * setting is read by src/server/github-app/repository-policy.ts.
     */
    PUBLIC_REPOSITORIES_ONLY: publicRepositoriesOnlySchema,
  })
  .superRefine((env, ctx) => {
    for (const [group, names] of Object.entries(ENV_GROUPS)) {
      const present = names.filter((name) => env[name] !== undefined);
      if (present.length === 0 || present.length === names.length) continue;
      for (const name of names) {
        if (env[name] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `is required when any ${group} variable is set`,
          });
        }
      }
    }
    if (env.GITHUB_APP_ID !== undefined && env.BETTER_AUTH_SECRET === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_SECRET"],
        message: "GitHub App installs need GitHub sign-in to be configured",
      });
    }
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
        // Report the variable, not a position inside a parsed list.
        const name = issue.path.length > 0 ? String(issue.path[0]) : "(root)";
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
