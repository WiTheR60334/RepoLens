import { describe, expect, it } from "vitest";

import { toResponseJsonSchema } from "@/server/ai/gateway";
import { classificationSchema } from "@/server/triage/classify";
import { judgementSchema } from "@/server/triage/judge";

const LIMIT_KEYWORDS = [
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minItems",
  "maxItems",
];

function keywordsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keywordsIn(v, found));
  else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      found.add(key);
      keywordsIn(child, found);
    }
  }
  return found;
}

describe("toResponseJsonSchema", () => {
  // Gemini rejected the judge schema with "too many states for serving"
  // while it carried length, count and pattern limits.
  it.each([
    ["judgement", judgementSchema],
    ["classification", classificationSchema],
  ])("sends the %s schema without size or pattern limits", (_name, schema) => {
    const json = toResponseJsonSchema(schema);
    const keywords = keywordsIn(json);
    for (const keyword of LIMIT_KEYWORDS) expect(keywords.has(keyword)).toBe(false);
    expect(json).not.toHaveProperty("$schema");
  });

  it("keeps types, enums, required fields and descriptions", () => {
    const json = toResponseJsonSchema(classificationSchema) as {
      properties: Record<
        string,
        { enum?: string[]; description?: string; type?: string }
      >;
      required: string[];
    };
    expect(json.properties.category!.enum).toEqual([
      "bug",
      "feature_request",
      "documentation",
      "question",
      "other",
    ]);
    expect(json.properties.summary!.description).toMatch(/factual/);
    expect(json.properties.has_sufficient_detail!.type).toBe("boolean");
    expect(json.required).toContain("error_messages");
  });

  it("keeps a property that happens to be named like a limit keyword", async () => {
    const { z } = await import("zod");
    const json = toResponseJsonSchema(z.object({ pattern: z.string().max(3) })) as {
      properties: Record<string, unknown>;
    };
    expect(json.properties).toEqual({ pattern: { type: "string" } });
  });
});

describe("structured output clipping", () => {
  it("clips long text and long lists instead of rejecting the answer", () => {
    const long = "x".repeat(2_000);
    const parsed = judgementSchema.parse({
      assessments: [
        {
          candidate_id: " C1 ",
          verdict: "related",
          confidence: "medium",
          explanation: long,
          shared_signals: Array.from({ length: 9 }, () => long),
          differences: [],
        },
      ],
    });
    const [assessment] = parsed.assessments;
    expect(assessment!.candidate_id).toBe("C1");
    expect(assessment!.explanation).toHaveLength(600);
    expect(assessment!.shared_signals).toHaveLength(5);
    expect(assessment!.shared_signals[0]).toHaveLength(200);
  });

  it("still rejects a wrong verdict or an empty explanation", () => {
    const base = {
      candidate_id: "C1",
      verdict: "related",
      confidence: "medium",
      explanation: "Same crash.",
      shared_signals: [],
      differences: [],
    };
    expect(() =>
      judgementSchema.parse({ assessments: [{ ...base, verdict: "maybe" }] }),
    ).toThrow();
    expect(() =>
      judgementSchema.parse({ assessments: [{ ...base, explanation: "  " }] }),
    ).toThrow();
  });
});
