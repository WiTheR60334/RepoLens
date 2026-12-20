import { describe, expect, it } from "vitest";

import { semanticCodeLabel } from "@/lib/investigation-display";
import {
  CODE_EMBED_TEXT_VERSION,
  codeEmbeddingSourceKey,
  codeEmbeddingText,
  codeQueryText,
  MAX_EMBEDDED_CHUNK_CHARS,
  MAX_QUERY_CHARS,
} from "@/server/investigation/code-embeddings";

describe("semantic code search texts", () => {
  it("embeds a chunk with its path and line range, capped for the token limit", () => {
    const text = codeEmbeddingText({
      path: "src/net/reconnect.ts",
      startLine: 61,
      endLine: 120,
      content: "x".repeat(10_000),
    });
    expect(text.startsWith("File: src/net/reconnect.ts (lines 61-120)\nxxx")).toBe(true);
    expect(text).toHaveLength(MAX_EMBEDDED_CHUNK_CHARS);
  });

  it("keys a vector by the embedded text and the text format version", () => {
    const a = codeEmbeddingSourceKey("File: a.ts\none");
    expect(a).toMatch(new RegExp(`^[0-9a-f]{64}:${CODE_EMBED_TEXT_VERSION}$`));
    expect(codeEmbeddingSourceKey("File: a.ts\ntwo")).not.toBe(a);
    expect(codeEmbeddingSourceKey("File: a.ts\none")).toBe(a);
  });

  it("builds the query from the issue first and comments last, within the cap", () => {
    const text = codeQueryText({
      title: "Page freezes when the wifi drops",
      body: "Stays frozen forever.",
      summary: "UI hangs after a network blip",
      symptoms: ["spinner never stops"],
      components: ["socket client"],
      errorMessages: ["TimeoutError: 30000ms"],
      comments: ["Same here", "c".repeat(20_000)],
    });
    expect(text.split("\n\n").slice(0, 7)).toEqual([
      "Page freezes when the wifi drops",
      "UI hangs after a network blip",
      "Symptoms: spinner never stops",
      "Components: socket client",
      "Errors: TimeoutError: 30000ms",
      "Stays frozen forever.",
      "Same here",
    ]);
    expect(text).toHaveLength(MAX_QUERY_CHARS);
  });

  it("leaves out empty parts", () => {
    expect(
      codeQueryText({
        title: "Title",
        body: "  ",
        summary: null,
        symptoms: [],
        components: [],
        errorMessages: [],
        comments: [],
      }),
    ).toBe("Title");
  });
});

describe("semanticCodeLabel", () => {
  it("describes coverage, a skip and older runs", () => {
    expect(
      semanticCodeLabel({
        status: "used",
        reason: null,
        embeddedChunks: 300,
        totalChunks: 388,
      }),
    ).toBe("semantic code search over 300 of 388 chunks");
    expect(
      semanticCodeLabel({
        status: "skipped",
        reason: "no code chunk has been embedded yet",
        embeddedChunks: 0,
        totalChunks: 388,
      }),
    ).toBe("semantic code search skipped (no code chunk has been embedded yet)");
    expect(semanticCodeLabel(undefined)).toBe("semantic code search not available");
  });
});
