import { createHash } from "node:crypto";

import {
  normalizeVector,
  type AiProvider,
  type EmbedRequest,
  type GenerateRequest,
} from "@/server/ai/provider";

/*
 * A deterministic stand-in for Gemini, for tests and the offline
 * evaluation baseline. It needs no network and no key:
 *  - embeddings hash word unigrams and bigrams into the vector (a lexical
 *    bag-of-words, not a semantic model);
 *  - classification uses keyword rules;
 *  - the duplicate "judge" compares word overlap between the new issue and
 *    each candidate block in the prompt.
 * Its numbers are a floor to compare Gemini against, not a target.
 */

const STOP = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it its me my not of on or so that the this to was when with you your".split(
    " ",
  ),
);

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter(
    (t) => t.length > 1 && !STOP.has(t),
  );
}

function bucket(feature: string, dims: number): { index: number; sign: number } {
  const hash = createHash("sha1").update(feature).digest();
  return { index: hash.readUInt32BE(0) % dims, sign: hash[4]! & 1 ? 1 : -1 };
}

export function hashingEmbedding(text: string, dims: number): number[] {
  const vector = new Array<number>(dims).fill(0);
  const words = tokens(text);
  const features = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
  for (const feature of features) {
    const { index, sign } = bucket(feature, dims);
    vector[index] = (vector[index] ?? 0) + sign;
  }
  return normalizeVector(vector);
}

function block(prompt: string, tag: string): string {
  const match = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(prompt);
  return match?.[1] ?? "";
}

function jaccard(a: string, b: string): number {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const t of left) if (right.has(t)) shared++;
  return shared / (left.size + right.size - shared);
}

function classify(prompt: string) {
  const title = block(prompt, "issue_title");
  const body = block(prompt, "issue_body");
  const text = `${title}\n${body}`.toLowerCase();
  const words = tokens(text);
  const has = (...needles: string[]) => needles.some((n) => text.includes(n));
  const category = has("docs", "documentation", "readme", "typo", "document ")
    ? "documentation"
    : has(
          "crash",
          "error",
          "fails",
          "broken",
          "bug",
          "doesn't",
          "not working",
          "404",
          "wrong",
        )
      ? "bug"
      : has(
            "support ",
            "add ",
            "allow",
            "would be nice",
            "would love",
            "please add",
            "feature",
          )
        ? "feature_request"
        : has("how do i", "how can", "is there", "can i", "?")
          ? "question"
          : "other";
  const errors = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /(Error|Exception|FATAL)/.test(line))
    .slice(0, 3);
  return {
    category,
    summary: title,
    symptoms: [title],
    components: [],
    error_messages: errors,
    suggested_priority: has("crash", "fails", "out of memory") ? "high" : "medium",
    priority_rationale: "Offline keyword rules.",
    missing_information: [],
    has_sufficient_detail: words.length >= 12,
  };
}

function judge(prompt: string) {
  const issue = block(prompt, "new_issue");
  const assessments = [];
  for (let i = 1; i <= 20; i++) {
    const candidate = block(prompt, `candidate_C${i}`);
    if (!candidate) break;
    const score = jaccard(issue, candidate);
    const verdict =
      score >= 0.3 ? "duplicate" : score >= 0.18 ? "related" : "not_related";
    assessments.push({
      candidate_id: `C${i}`,
      verdict,
      confidence: score >= 0.4 ? "high" : "medium",
      explanation: `Word overlap ${score.toFixed(2)} (offline lexical judge).`,
      shared_signals: [],
      differences: [],
    });
  }
  return { assessments };
}

export function createOfflineProvider(): AiProvider & {
  generateCalls: number;
  embedCalls: number;
} {
  const provider = {
    name: "offline",
    generateCalls: 0,
    embedCalls: 0,
    async generate(request: GenerateRequest) {
      provider.generateCalls++;
      const answer = request.prompt.includes("<new_issue>")
        ? judge(request.prompt)
        : classify(request.prompt);
      return { text: JSON.stringify(answer), inputTokens: null, outputTokens: null };
    },
    async embed(request: EmbedRequest) {
      provider.embedCalls++;
      return {
        vectors: request.texts.map((text) => hashingEmbedding(text, request.dimensions)),
        inputTokens: null,
      };
    },
  };
  return provider;
}
