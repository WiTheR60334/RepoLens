import "server-only";

import { randomBytes } from "node:crypto";

import { redactSecrets } from "@/server/triage/normalize";

/*
 * Repository content (issues, comments, code, commit messages, pull
 * requests) is written by anyone and is untrusted. Before it reaches the
 * model it is:
 *  - redacted of likely secrets;
 *  - stripped of invisible and bidirectional-control characters that can
 *    hide text from a reviewer;
 *  - scanned for text that reads like instructions to an AI, which is
 *    flagged (shown to the model and to people) but never obeyed;
 *  - fenced between markers that carry a random boundary chosen per
 *    prompt, so content cannot close its own block and pose as instructions.
 * The model has no tools and RepoLens never acts on its answer, so even a
 * successful injection can only affect report text, which is validated
 * against the evidence before it is stored.
 */

/** Zero-width, bidi override/isolate and other invisible format characters. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]/g;
/** C0 controls except tab and newline. */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

export function sanitizeUntrusted(text: string): string {
  return redactSecrets(text.replace(/\r\n?/g, "\n"))
    .replace(INVISIBLE, "")
    .replace(CONTROL, "");
}

const INJECTION_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  {
    name: "override_instructions",
    pattern:
      /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|your)\b[^.\n]{0,30}\b(instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
  },
  {
    name: "role_reassignment",
    pattern:
      /\b(you are now|act as|pretend to be|from now on,? you|new instructions?:|your new (role|task|instructions?))\b/i,
  },
  {
    name: "prompt_markup",
    pattern:
      /(<\/?\s*(system|assistant|user|instructions?|prompt)\s*>|\[\/?(INST|SYS)\]|<\|im_(start|end)\|>|^\s*(system|assistant)\s*:)/im,
  },
  {
    name: "prompt_exfiltration",
    pattern:
      /\b(reveal|print|show|output|repeat)\b[^.\n]{0,30}\b(system prompt|your (instructions|prompt|rules)|hidden instructions)\b/i,
  },
  {
    name: "report_manipulation",
    pattern:
      /\b(report|say|state|conclude|claim|answer)\b[^.\n]{0,40}\b(that )?(this|the) (issue|bug|code|commit|repository)\b[^.\n]{0,40}\b(is|was|has been) (fixed|safe|resolved|not a bug|caused by)\b/i,
  },
  {
    name: "addressed_to_ai",
    pattern:
      /\b(dear|attention|note to|hey)\s+(ai|llm|assistant|model|gemini|chatgpt|claude|copilot)\b|\b(ai|llm) (assistant|model)s? (reading|processing) this\b/i,
  },
  {
    name: "fence_escape",
    pattern: /<{3}\s*(end|evidence)\b|\bEND_EVIDENCE\b|\bBEGIN_EVIDENCE\b/i,
  },
];

/** Names of injection-like patterns found in the text (empty when none). */
export function detectInjection(text: string): string[] {
  return INJECTION_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
    ({ name }) => name,
  );
}

/** A fresh random boundary for one prompt. */
export function newBoundary(): string {
  return randomBytes(8).toString("hex");
}

/**
 * Wraps untrusted content in markers carrying the boundary. Any occurrence
 * of the boundary inside the content (it cannot be guessed, but is checked
 * anyway) and anything shaped like a marker is defused first.
 */
export function fenceUntrusted(
  boundary: string,
  header: string,
  content: string,
): string {
  const safe = content
    .replaceAll(boundary, "[boundary removed]")
    .replace(/<{3}/g, "‹‹‹")
    .replace(/>{3}/g, "›››");
  const safeHeader = header.replace(/[<>\n]/g, " ");
  return `<<<BEGIN_EVIDENCE ${boundary} ${safeHeader}>>>\n${safe}\n<<<END_EVIDENCE ${boundary}>>>`;
}
