import "server-only";

import { createHash } from "node:crypto";

import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { AiConfig } from "@/server/ai/config";
import { AiProviderError, toAiProviderError } from "@/server/ai/errors";
import type { AiProvider, EmbeddingTaskType } from "@/server/ai/provider";
import type { Executor } from "@/server/db/client";
import { aiCalls, aiResponseCache, type AiCallPurpose } from "@/server/db/schema";
import type { Logger } from "@/server/shared/logger";

/*
 * Every model call goes through here. The gateway:
 *  - answers from the response cache when the exact input was seen before
 *    with the same model and prompt version;
 *  - enforces RepoLens's own daily request budget before calling out;
 *  - retries transient failures with exponential backoff, and waits inside
 *    the call only when the provider asks for a short pause; longer waits
 *    (per-minute windows, daily quota) are thrown as waitable errors so the
 *    durable workflow can sleep without holding compute;
 *  - validates structured output with Zod, with one repair attempt;
 *  - records every call, cache hit and error in ai_calls with the model and
 *    prompt version.
 */

export type AiCallContext = {
  repositoryId?: number | null;
  triageRunId?: number | null;
  investigationId?: number | null;
};

export type AiGatewayDeps = {
  db: Executor;
  provider: AiProvider;
  config: AiConfig;
  logger: Logger;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source in [0, 1); fixed in tests. */
  random?: () => number;
};

export type StructuredRequest<T> = {
  purpose: Exclude<AiCallPurpose, "embed">;
  model: string;
  promptVersion: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  maxOutputTokens?: number;
  context?: AiCallContext;
  /**
   * Ask the model even when the same input is cached, and replace the cached
   * answer with the new one. Used when a person requests a reanalysis.
   */
  skipCache?: boolean;
};

export type StructuredResult<T> = {
  data: T;
  cached: boolean;
  model: string;
  promptVersion: string;
  /** Provider requests made (0 when cached, 2 after a repair). */
  requests: number;
};

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** JSON Schema for Gemini's structured output, derived from the Zod schema. */
/**
 * Keywords left out of the schema sent to the model. Gemini compiles the
 * response schema into a decoding constraint, and length, count and pattern
 * limits multiply its states until requests fail with "too many states for
 * serving" (seen with nested arrays of objects). The Zod schema still
 * validates the answer and clips lengths after parsing.
 */
const MODEL_SCHEMA_OMITTED_KEYWORDS = new Set([
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minItems",
  "maxItems",
]);

function stripConstraints(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripConstraints);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (MODEL_SCHEMA_OMITTED_KEYWORDS.has(key)) continue;
    // Property names are data, not keywords: keep them all.
    out[key] =
      key === "properties" && child !== null && typeof child === "object"
        ? Object.fromEntries(
            Object.entries(child).map(([name, schema]) => [
              name,
              stripConstraints(schema),
            ]),
          )
        : stripConstraints(child);
  }
  return out;
}

/** The JSON Schema sent as `responseJsonSchema`: the input side of the Zod schema, without size limits. */
export function toResponseJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return stripConstraints(json) as Record<string, unknown>;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createAiGateway(deps: AiGatewayDeps) {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? sleepFor;
  const random = deps.random ?? Math.random;
  const { config, provider, db, logger } = deps;

  async function record(entry: typeof aiCalls.$inferInsert): Promise<void> {
    await db.insert(aiCalls).values(entry);
  }

  /** Throws budget_exhausted when the rolling 24-hour budget is used up. */
  async function checkBudget(): Promise<void> {
    const since = new Date(now().getTime() - 24 * 3600 * 1000);
    const [row] = await db
      .select({
        count: sql<number>`count(*)::int`,
        oldest: sql<Date | null>`min(${aiCalls.createdAt})`,
      })
      .from(aiCalls)
      .where(and(gt(aiCalls.createdAt, since), inArray(aiCalls.status, ["ok", "error"])));
    if ((row?.count ?? 0) < config.dailyRequestLimit) return;
    const oldest = row?.oldest ? new Date(row.oldest) : now();
    throw new AiProviderError(
      "budget_exhausted",
      `Daily AI request budget of ${config.dailyRequestLimit} reached`,
      { retryAt: new Date(oldest.getTime() + 24 * 3600 * 1000 + 1000) },
    );
  }

  /**
   * Runs one provider request with retries. Each attempt is recorded. A
   * waitable error whose wait is longer than maxInlineWaitMs is rethrown.
   */
  async function withRetries<T>(
    meta: {
      purpose: AiCallPurpose;
      model: string;
      promptVersion: string | null;
      inputSha256: string;
      items: number;
      context?: AiCallContext;
    },
    call: () => Promise<T & { inputTokens: number | null; outputTokens?: number | null }>,
  ): Promise<T & { inputTokens: number | null; outputTokens?: number | null }> {
    for (let attempt = 1; ; attempt++) {
      await checkBudget();
      const started = Date.now();
      try {
        const result = await call();
        await record({
          purpose: meta.purpose,
          provider: provider.name,
          model: meta.model,
          promptVersion: meta.promptVersion,
          inputSha256: meta.inputSha256,
          status: "ok",
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens ?? null,
          items: meta.items,
          latencyMs: Date.now() - started,
          repositoryId: meta.context?.repositoryId ?? null,
          triageRunId: meta.context?.triageRunId ?? null,
          investigationId: meta.context?.investigationId ?? null,
        });
        return result;
      } catch (raw) {
        const error = toAiProviderError(raw, now());
        await record({
          purpose: meta.purpose,
          provider: provider.name,
          model: meta.model,
          promptVersion: meta.promptVersion,
          inputSha256: meta.inputSha256,
          status: "error",
          errorCode: error.kind,
          items: meta.items,
          latencyMs: Date.now() - started,
          repositoryId: meta.context?.repositoryId ?? null,
          triageRunId: meta.context?.triageRunId ?? null,
          investigationId: meta.context?.investigationId ?? null,
        });
        logger.warn("ai.call_failed", {
          purpose: meta.purpose,
          model: meta.model,
          kind: error.kind,
          attempt,
          retryAt: error.retryAt?.toISOString() ?? null,
        });
        if (!error.retryable || attempt >= config.maxAttempts) throw error;
        const backoff = Math.min(8_000, 500 * 2 ** (attempt - 1)) * (0.5 + random());
        const requested = error.retryAt ? error.retryAt.getTime() - now().getTime() : 0;
        const wait = Math.max(backoff, requested);
        if (error.waitable && wait > config.maxInlineWaitMs) throw error;
        if (wait > config.maxInlineWaitMs) {
          // Overloaded with a long suggested wait: let the workflow retry later.
          throw error;
        }
        await sleep(wait);
      }
    }
  }

  async function generateStructured<T>(
    request: StructuredRequest<T>,
  ): Promise<StructuredResult<T>> {
    const jsonSchema = toResponseJsonSchema(request.schema);
    const inputSha256 = sha256(
      JSON.stringify([request.system, request.prompt, jsonSchema]),
    );
    const cacheKey = sha256(
      JSON.stringify([
        request.purpose,
        request.model,
        request.promptVersion,
        inputSha256,
      ]),
    );
    const meta = {
      purpose: request.purpose,
      model: request.model,
      promptVersion: request.promptVersion,
      inputSha256,
      items: 1,
      context: request.context,
    };

    const [cached] = request.skipCache
      ? []
      : await db
          .select()
          .from(aiResponseCache)
          .where(eq(aiResponseCache.cacheKey, cacheKey))
          .limit(1);
    if (cached) {
      const parsed = request.schema.safeParse(cached.response);
      if (parsed.success) {
        await db
          .update(aiResponseCache)
          .set({ hits: sql`${aiResponseCache.hits} + 1`, lastHitAt: now() })
          .where(eq(aiResponseCache.cacheKey, cacheKey));
        await record({
          purpose: request.purpose,
          provider: provider.name,
          model: request.model,
          promptVersion: request.promptVersion,
          inputSha256,
          status: "cached",
          repositoryId: request.context?.repositoryId ?? null,
          triageRunId: request.context?.triageRunId ?? null,
          investigationId: request.context?.investigationId ?? null,
        });
        return {
          data: parsed.data,
          cached: true,
          model: request.model,
          promptVersion: request.promptVersion,
          requests: 0,
        };
      }
    }

    let prompt = request.prompt;
    let requests = 0;
    for (let round = 1; round <= 2; round++) {
      const result = await withRetries(meta, async () => {
        requests++;
        return provider.generate({
          model: request.model,
          system: request.system,
          prompt,
          jsonSchema,
          temperature: 0,
          ...(request.maxOutputTokens
            ? { maxOutputTokens: request.maxOutputTokens }
            : {}),
        });
      });
      const problem = parseStructured(result.text, request.schema);
      if (problem.ok) {
        const entry = {
          cacheKey,
          purpose: request.purpose,
          model: request.model,
          promptVersion: request.promptVersion,
          response: problem.data as unknown,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens ?? null,
        };
        const insert = db.insert(aiResponseCache).values(entry);
        await (request.skipCache
          ? insert.onConflictDoUpdate({
              target: aiResponseCache.cacheKey,
              set: {
                response: entry.response,
                inputTokens: entry.inputTokens,
                outputTokens: entry.outputTokens,
              },
            })
          : insert.onConflictDoNothing());
        return {
          data: problem.data,
          cached: false,
          model: request.model,
          promptVersion: request.promptVersion,
          requests,
        };
      }
      logger.warn("ai.invalid_output", {
        purpose: request.purpose,
        model: request.model,
        round,
        issues: problem.issues,
      });
      // One repair attempt: same input, plus what was wrong with the answer.
      prompt = `${request.prompt}\n\nYour previous answer did not match the required JSON schema (${problem.issues}). Answer again with JSON only, following the schema exactly.`;
    }
    throw new AiProviderError(
      "invalid_output",
      "The model's answer did not match the schema after a repair attempt",
    );
  }

  async function embed(request: {
    model: string;
    texts: readonly string[];
    dimensions: number;
    taskType: EmbeddingTaskType;
    context?: AiCallContext;
  }): Promise<number[][]> {
    if (request.texts.length === 0) return [];
    const inputSha256 = sha256(JSON.stringify(request.texts));
    const result = await withRetries(
      {
        purpose: "embed",
        model: request.model,
        promptVersion: null,
        inputSha256,
        items: request.texts.length,
        context: request.context,
      },
      () =>
        provider.embed({
          model: request.model,
          texts: request.texts,
          dimensions: request.dimensions,
          taskType: request.taskType,
        }),
    );
    return result.vectors;
  }

  return { generateStructured, embed };
}

export type AiGateway = ReturnType<typeof createAiGateway>;

type ParseResult<T> = { ok: true; data: T } | { ok: false; issues: string };

/** Parses and validates a JSON answer, tolerating a Markdown code fence. */
export function parseStructured<T>(text: string, schema: z.ZodType<T>): ParseResult<T> {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  let json: unknown;
  try {
    json = JSON.parse(unfenced);
  } catch {
    return { ok: false, issues: "not valid JSON" };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; "),
  };
}
