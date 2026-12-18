import "server-only";

/*
 * Versions recorded with every result. Change a prompt or the retrieval
 * rules → bump its version. Cached model answers are keyed by model and
 * prompt version, so a bump never reuses an old answer, and stored runs keep
 * saying which versions produced them.
 */

export const CLASSIFY_PROMPT_VERSION = "classify-v1";
export const DUPLICATE_PROMPT_VERSION = "duplicates-v1";
/** Hybrid retrieval and ranking rules (retrieve.ts, fusion.ts, judge ranking). */
export const RETRIEVAL_VERSION = "hybrid-rrf-v1";
/** The whole pipeline; a new value lets an unchanged issue be triaged again. */
export const TRIAGE_PIPELINE_VERSION = `${CLASSIFY_PROMPT_VERSION}+${DUPLICATE_PROMPT_VERSION}+${RETRIEVAL_VERSION}`;

/** Task type for issue vectors: issue-to-issue comparison is symmetric. */
export const ISSUE_EMBEDDING_TASK_TYPE = "SEMANTIC_SIMILARITY" as const;
