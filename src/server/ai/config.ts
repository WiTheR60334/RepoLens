import "server-only";

import type { ServerEnv } from "@/server/env";

export const DEFAULT_CLASSIFY_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_DUPLICATE_MODEL = "gemini-3.8-flash";
export const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";

export type AiConfig = {
  apiKey: string | null;
  classifyModel: string;
  duplicateModel: string;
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
    embeddingModel: env.GEMINI_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS ?? 30_000,
    dailyRequestLimit: env.AI_DAILY_REQUEST_LIMIT ?? 500,
    maxInlineWaitMs: 10_000,
    maxAttempts: 3,
  };
}
