import { describe, expect, it } from "vitest";

import { AiProviderError } from "@/server/ai/errors";
import { createGeminiProvider } from "@/server/ai/gemini";

/*
 * The real @google/genai SDK against a fake fetch, so request shapes and
 * error handling are tested without a key or network.
 */

type Call = { url: string; body: Record<string, unknown> };

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("Gemini provider", () => {
  it("requests JSON output with the schema and returns text and token usage", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(200, {
        candidates: [
          { content: { parts: [{ text: '{"ok":true}' }] }, finishReason: "STOP" },
        ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 7 },
      }),
    );
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    const result = await provider.generate({
      model: "gemini-3.5-flash-lite",
      system: "sys",
      prompt: "hello",
      jsonSchema: { type: "object" },
    });
    expect(result).toEqual({ text: '{"ok":true}', inputTokens: 120, outputTokens: 7 });
    expect(calls[0]!.url).toContain("models/gemini-3.5-flash-lite:generateContent");
    const config = calls[0]!.body.generationConfig as Record<string, unknown>;
    expect(config.responseMimeType).toBe("application/json");
    expect(config.temperature).toBe(0);
    expect(JSON.stringify(calls[0]!.body)).toContain('"sys"');
  });

  it("turns a 429 into a rate-limit error with the provider's retry delay", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(429, {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "Quota exceeded",
          details: [
            { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "21s" },
          ],
        },
      }),
    );
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    const error = await provider
      .generate({ model: "m", system: "s", prompt: "p", jsonSchema: {} })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).kind).toBe("rate_limited");
    const wait = (error as AiProviderError).retryAt!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(15_000);
    expect(wait).toBeLessThanOrEqual(21_000);
  });

  it("reports a blocked prompt", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(200, { promptFeedback: { blockReason: "SAFETY" } }),
    );
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    await expect(
      provider.generate({ model: "m", system: "s", prompt: "p", jsonSchema: {} }),
    ).rejects.toMatchObject({ kind: "blocked" });
  });

  it("embeds a batch at the requested size and normalises each vector", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => {
      const requests = (call.body.requests as unknown[]) ?? [];
      return json(200, {
        embeddings: requests.map((_, i) => ({ values: [3 * (i + 1), 4 * (i + 1), 0] })),
      });
    });
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    const result = await provider.embed({
      model: "gemini-embedding-001",
      texts: ["a", "b"],
      dimensions: 3,
      taskType: "SEMANTIC_SIMILARITY",
    });
    expect(result.vectors).toEqual([
      [0.6, 0.8, 0],
      [0.6, 0.8, 0],
    ]);
    expect(calls[0]!.url).toContain("batchEmbedContents");
    expect(JSON.stringify(calls[0]!.body)).toContain("SEMANTIC_SIMILARITY");
  });

  it("rejects vectors of the wrong size", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(200, { embeddings: [{ values: [1, 2] }] }),
    );
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    await expect(
      provider.embed({
        model: "m",
        texts: ["a"],
        dimensions: 768,
        taskType: "SEMANTIC_SIMILARITY",
      }),
    ).rejects.toMatchObject({ kind: "invalid_output" });
  });

  it("refuses more than 100 texts in one request", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, {}));
    const provider = createGeminiProvider({
      apiKey: "k",
      timeoutMs: 5_000,
      fetch: fetchImpl,
    });
    await expect(
      provider.embed({
        model: "m",
        texts: Array.from({ length: 101 }, () => "x"),
        dimensions: 3,
        taskType: "SEMANTIC_SIMILARITY",
      }),
    ).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
});
