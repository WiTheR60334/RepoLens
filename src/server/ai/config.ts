import "server-only";

import type { ServerEnv } from "@/server/env";

export const DEFAULT_CLASSIFY_MODEL = "gemini-3.5-flash-lite";
/**
 * Flash-Lite for judging too: on the free tier Gemini 3.8 Flash allows about
 * 20 requests a day (one evaluation needs about 50), Flash-Lite about 500.
 * Set GEMINI_DUPLICATE_MODEL on a paid tier to use a larger model.
 */
export const DEFAULT_DUPLICATE_MODEL = "gemini-3.5-flash-lite";
/**
 * Flash-Lite again for the free tier. An investigation is one generation
 * request with a large prompt, so a larger model (GEMINI_INVESTIGATION_MODEL)
 * is affordable on a paid tier and gives better reports.
 */
export const DEFAULT_INVESTIGATION_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";

export type AiConfig = {
  apiKey: string | null;
  classifyModel: string;
  duplicateModel: string;
  investigationModel: string;
  embeddingModel: string;
  timeoutMs: number;
  dailyRequestLimit: number;
  /** Longest wait handled inside a step; longer waits pause the workflow. */
  maxInlineWaitMs: number;
  /** Attempts per request for transient failures, including the first. */
  maxAttempts: number;
};

export function buildAiConfig(env: ServerEnv): AiConfig {
  return {
    apiKey: env.GEMINI_API_KEY ?? null,
    classifyModel: env.GEMINI_CLASSIFY_MODEL ?? DEFAULT_CLASSIFY_MODEL,
    duplicateModel: env.GEMINI_DUPLICATE_MODEL ?? DEFAULT_DUPLICATE_MODEL,
    investigationModel: env.GEMINI_INVESTIGATION_MODEL ?? DEFAULT_INVESTIGATION_MODEL,
    embeddingModel: env.GEMINI_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS ?? 30_000,
    dailyRequestLimit: env.AI_DAILY_REQUEST_LIMIT ?? 500,
    maxInlineWaitMs: 10_000,
    maxAttempts: 3,
  };
}
