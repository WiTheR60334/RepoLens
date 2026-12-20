import "server-only";

/*
 * The model provider behind one small interface, so the pipeline, tests and
 * the evaluation harness can swap Gemini for a deterministic fake. Gemini is
 * the only production provider; there is deliberately no automatic failover
 * to another model, since different models behave differently.
 */

export type GenerateRequest = {
  model: string;
  /** Instructions. Untrusted issue text never goes here. */
  system: string;
  /** The task input, with untrusted text inside delimited blocks. */
  prompt: string;
  /** JSON Schema the answer must follow (structured output). */
  jsonSchema: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
};

export type GenerateResult = {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
};

export const EMBEDDING_TASK_TYPES = [
  "SEMANTIC_SIMILARITY",
  "RETRIEVAL_DOCUMENT",
  "RETRIEVAL_QUERY",
  /** A natural-language query against code embedded as RETRIEVAL_DOCUMENT. */
  "CODE_RETRIEVAL_QUERY",
] as const;
export type EmbeddingTaskType = (typeof EMBEDDING_TASK_TYPES)[number];

export type EmbedRequest = {
  model: string;
  texts: readonly string[];
  dimensions: number;
  taskType: EmbeddingTaskType;
};

export type EmbedResult = {
  /** One unit-length vector per input text, in input order. */
  vectors: number[][];
  inputTokens: number | null;
};

export interface AiProvider {
  /** Short provider name stored with every call, e.g. "gemini". */
  readonly name: string;
  generate(request: GenerateRequest): Promise<GenerateResult>;
  embed(request: EmbedRequest): Promise<EmbedResult>;
}

/** Scales a vector to unit length (cosine similarity = dot product). */
export function normalizeVector(values: readonly number[]): number[] {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum);
  if (norm === 0 || !Number.isFinite(norm)) return values.map(() => 0);
  return values.map((value) => value / norm);
}
