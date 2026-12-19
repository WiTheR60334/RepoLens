import "server-only";

/*
 * Versions recorded with every investigation. Change a prompt, the
 * retrieval rules, the chunker or the citation validator → bump its version.
 * Cached model answers are keyed by model and prompt version, so a bump never
 * reuses an old answer.
 */

export const INVESTIGATION_PROMPT_VERSION = "investigate-v1";
/** Evidence retrieval and ranking (retrieve-*.ts, history.ts, assemble.ts). */
export const INVESTIGATION_RETRIEVAL_VERSION = "evidence-v1";
/** Line-range chunking of indexed files (chunking.ts). */
export const CHUNKER_VERSION = 1;
/** Server-side citation checks (validate.ts). */
export const CITATION_VALIDATOR_VERSION = "citations-v1";
export const INVESTIGATION_PIPELINE_VERSION = `${INVESTIGATION_PROMPT_VERSION}+${INVESTIGATION_RETRIEVAL_VERSION}+chunks-${CHUNKER_VERSION}+${CITATION_VALIDATOR_VERSION}`;
