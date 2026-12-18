import "server-only";

import { createHash } from "node:crypto";

/*
 * Issue text as RepoLens stores, embeds and prompts it. Bodies come from
 * strangers on the internet: template comments are dropped, likely secrets
 * are redacted before anything is stored or sent to a model, and lengths are
 * capped so one huge issue cannot blow the token budget.
 */

/** Longest body kept, in characters. */
export const MAX_BODY_CHARS = 12_000;
/** Longest text embedded; gemini-embedding-001 reads about 2,048 tokens. */
export const MAX_EMBED_CHARS = 6_000;
/** Longest body placed in a prompt. */
export const MAX_PROMPT_BODY_CHARS = 4_000;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:@/]+:[^\s@/]+@/gi,
];

const ASSIGNMENT_SECRET =
  /\b((?:api[_-]?key|secret|token|password|passwd|access[_-]?key)\s*[:=]\s*)(["']?)[^\s"']{8,}\2/gi;

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out.replace(ASSIGNMENT_SECRET, "$1[REDACTED]");
}

function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\n[…truncated]`;
}

/** Normalises an issue body for storage: no template comments, no secrets, capped. */
export function normalizeIssueBody(raw: string | null | undefined): string {
  if (!raw) return "";
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cap(redactSecrets(text), MAX_BODY_CHARS);
}

export function normalizeTitle(raw: string): string {
  return redactSecrets(raw.replace(/\s+/g, " ").trim()).slice(0, 500);
}

export function normalizeLabels(labels: readonly string[]): string[] {
  return [...new Set(labels.map((label) => label.trim()).filter(Boolean))].sort();
}

/** Hash of everything searchable about an issue; unchanged hash, nothing to redo. */
export function issueContentSha256(issue: {
  title: string;
  body: string;
  labels: readonly string[];
}): string {
  return createHash("sha256")
    .update(JSON.stringify([issue.title, issue.body, [...issue.labels].sort()]))
    .digest("hex");
}

/** The text embedded for an issue. Its hash is stored with the vector. */
export function issueEmbeddingText(issue: {
  title: string;
  body: string;
  labels: readonly string[];
}): string {
  const parts = [`Title: ${issue.title}`];
  if (issue.labels.length > 0) parts.push(`Labels: ${issue.labels.join(", ")}`);
  if (issue.body) parts.push("", issue.body);
  return cap(parts.join("\n"), MAX_EMBED_CHARS);
}

const ERROR_LINE =
  /(\b[A-Z][A-Za-z]*(?:Error|Exception)\b|\bTraceback\b|\bpanic:|\bFATAL\b|\bfailed with\b|\bstatus code \d{3}\b|\bE[A-Z]{3,}\b|\bHTTP \d{3}\b|\bsegmentation fault\b)/;

/**
 * Error-looking lines found without a model: exception names, panics,
 * status codes, errno names. Used for exact-match retrieval alongside what
 * the model extracts, so retrieval still works when classification fails.
 */
export function extractErrorLines(body: string, limit = 5): string[] {
  const found: string[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim().replace(/^[>*`-]+\s*/, "");
    if (trimmed.length < 6 || trimmed.length > 300) continue;
    if (!ERROR_LINE.test(trimmed)) continue;
    if (!found.includes(trimmed)) found.push(trimmed);
    if (found.length >= limit) break;
  }
  return found;
}

/** Wraps untrusted text so the model treats it as data. */
export function untrustedBlock(tag: string, text: string): string {
  const safe = text.replaceAll(`</${tag}>`, `<\\/${tag}>`);
  return `<${tag}>\n${safe}\n</${tag}>`;
}

export function promptBody(body: string): string {
  return cap(body, MAX_PROMPT_BODY_CHARS);
}
