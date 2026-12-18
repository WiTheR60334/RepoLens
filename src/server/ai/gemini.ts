import "server-only";

import { GoogleGenAI } from "@google/genai";

import { AiProviderError, toAiProviderError } from "@/server/ai/errors";
import {
  normalizeVector,
  type AiProvider,
  type EmbedRequest,
  type EmbedResult,
  type GenerateRequest,
  type GenerateResult,
} from "@/server/ai/provider";

/** Gemini accepts at most 100 texts in one embedding request. */
export const GEMINI_EMBED_BATCH_LIMIT = 100;

export type GeminiProviderOptions = {
  apiKey: string;
  timeoutMs: number;
  /** Tests only: a fake fetch, so the real SDK code path is exercised. */
  fetch?: typeof fetch;
  /** Tests only: a fake API origin. */
  baseUrl?: string;
};

/**
 * Gemini Developer API through Google's official SDK. The SDK's own retries
 * are off (no retryOptions): retry, backoff and quota waits are decided by
 * the gateway, which knows whether a step can afford to wait.
 */
export function createGeminiProvider(options: GeminiProviderOptions): AiProvider {
  const client = new GoogleGenAI({
    apiKey: options.apiKey,
    httpOptions: {
      timeout: options.timeoutMs,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    },
  });

  return {
    name: "gemini",

    async generate(request: GenerateRequest): Promise<GenerateResult> {
      let response;
      try {
        response = await client.models.generateContent({
          model: request.model,
          contents: request.prompt,
          config: {
            systemInstruction: request.system,
            responseMimeType: "application/json",
            responseJsonSchema: request.jsonSchema,
            temperature: request.temperature ?? 0,
            ...(request.maxOutputTokens
              ? { maxOutputTokens: request.maxOutputTokens }
              : {}),
          },
        });
      } catch (error) {
        throw toAiProviderError(error);
      }
      const blockReason = response.promptFeedback?.blockReason;
      if (blockReason) {
        throw new AiProviderError("blocked", `Prompt blocked (${blockReason})`);
      }
      const finishReason = response.candidates?.[0]?.finishReason;
      if (
        finishReason &&
        !["STOP", "MAX_TOKENS", "FINISH_REASON_UNSPECIFIED"].includes(finishReason)
      ) {
        throw new AiProviderError("blocked", `Answer withheld (${finishReason})`);
      }
      const text = response.text;
      if (text === undefined || text.trim() === "") {
        throw new AiProviderError("invalid_output", "Empty answer");
      }
      return {
        text,
        inputTokens: response.usageMetadata?.promptTokenCount ?? null,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
      };
    },

    async embed(request: EmbedRequest): Promise<EmbedResult> {
      if (request.texts.length === 0) return { vectors: [], inputTokens: 0 };
      if (request.texts.length > GEMINI_EMBED_BATCH_LIMIT) {
        throw new AiProviderError(
          "invalid_request",
          `At most ${GEMINI_EMBED_BATCH_LIMIT} texts per embedding request`,
        );
      }
      let response;
      try {
        response = await client.models.embedContent({
          model: request.model,
          contents: [...request.texts],
          config: {
            outputDimensionality: request.dimensions,
            taskType: request.taskType,
          },
        });
      } catch (error) {
        throw toAiProviderError(error);
      }
      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== request.texts.length) {
        throw new AiProviderError(
          "invalid_output",
          `Expected ${request.texts.length} embeddings, got ${embeddings.length}`,
        );
      }
      const vectors = embeddings.map((embedding) => {
        const values = embedding.values ?? [];
        if (values.length !== request.dimensions) {
          throw new AiProviderError(
            "invalid_output",
            `Expected ${request.dimensions} dimensions, got ${values.length}`,
          );
        }
        // Gemini normalises only full-size (3072) vectors; smaller ones must
        // be normalised before cosine comparisons.
        return normalizeVector(values);
      });
      return { vectors, inputTokens: null };
    },
  };
}
