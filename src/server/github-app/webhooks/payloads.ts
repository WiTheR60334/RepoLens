import "server-only";

import { z } from "zod";

/*
 * The parts of GitHub webhook payloads RepoLens reads, validated with Zod.
 * Unknown fields are ignored; a payload missing a field RepoLens needs is
 * rejected and the delivery is marked failed instead of half-processed.
 */

// JSON numbers; IDs above 2^53 would fail here rather than be rounded.
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const webhookAccountSchema = z.object({
  id,
  login: z.string().optional(),
  slug: z.string().optional(),
  type: z.string().optional(),
});

export const webhookInstallationSchema = z.object({
  id,
  account: webhookAccountSchema.nullable(),
  target_type: z.string().optional(),
  repository_selection: z.enum(["all", "selected"]),
  permissions: z.record(z.string(), z.string().optional()),
  events: z.array(z.string()),
  suspended_at: z.string().nullable().optional().default(null),
});

/** Repository entries in installation events carry only names and privacy. */
export const webhookInstallationRepositorySchema = z.object({
  id,
  name: z.string(),
  full_name: z.string(),
  private: z.boolean(),
});

export const webhookRepositorySchema = z.object({
  id,
  name: z.string(),
  full_name: z.string(),
  private: z.boolean(),
  visibility: z.string().optional(),
  html_url: z.string().optional(),
  default_branch: z.string().optional(),
  archived: z.boolean().optional(),
  owner: z.object({ login: z.string() }).nullable().optional(),
});

export const installationEventSchema = z.object({
  action: z.string(),
  installation: webhookInstallationSchema,
  repositories: z.array(webhookInstallationRepositorySchema).optional(),
});

export const installationRepositoriesEventSchema = z.object({
  action: z.string(),
  installation: webhookInstallationSchema,
  repository_selection: z.enum(["all", "selected"]),
  repositories_added: z.array(webhookInstallationRepositorySchema),
  repositories_removed: z.array(webhookInstallationRepositorySchema),
});

export const pushEventSchema = z.object({
  ref: z.string(),
  after: z.string(),
  deleted: z.boolean().optional().default(false),
  repository: webhookRepositorySchema,
  installation: z.object({ id }),
});

export const issuesEventSchema = z.object({
  action: z.string(),
  /** Validated in full by the handler (triage/issues.ts) when it is stored. */
  issue: z.looseObject({ id, number: z.number().int().positive() }),
  repository: webhookRepositorySchema,
  installation: z.object({ id }),
});

/** Fields read from any payload before it is processed. */
export const deliveryEnvelopeSchema = z.object({
  action: z.string().optional(),
  installation: z.object({ id }).optional(),
  repository: z.object({ id, private: z.boolean().optional() }).optional(),
});
