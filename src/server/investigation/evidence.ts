import "server-only";

import { createHash } from "node:crypto";

import type { EvidenceKind, EvidenceMetadata, EvidenceSignals } from "@/server/db/schema";

import { detectInjection, sanitizeUntrusted } from "./safety";

/*
 * Evidence items and their stable IDs. The same GitHub object or file range
 * gets the same ID in every investigation, so reports can be compared over
 * time and a citation always means one specific thing:
 *   ISSUE-12            issue #12 (the investigated issue or a related one)
 *   COMMENT-987654      a comment on the investigated issue (GitHub comment ID)
 *   FILE-src/a.ts#L10-L58  lines 10 to 58 of src/a.ts at the indexed commit
 *   COMMIT-1a2b3c4d5e6f a commit (first 12 characters of its SHA)
 *   PR-45               pull request #45
 */

export const issueKey = (number: number) => `ISSUE-${number}`;
export const commentKey = (githubCommentId: number) => `COMMENT-${githubCommentId}`;
export const codeKey = (path: string, startLine: number, endLine: number) =>
  `FILE-${path}#L${startLine}-L${endLine}`;
export const commitKey = (sha: string) => `COMMIT-${sha.slice(0, 12).toLowerCase()}`;
export const pullRequestKey = (number: number) => `PR-${number}`;

/** Characters of each kind of evidence shown to the model. */
export const EXCERPT_LIMITS: Record<EvidenceKind | "target", number> = {
  target: 6_000,
  issue: 1_500,
  comment: 1_500,
  code: 6_000,
  commit: 2_500,
  pull_request: 2_000,
};

/** Upper bound on the evidence text in one prompt (about 20k tokens). */
export const MAX_TOTAL_EVIDENCE_CHARS = 80_000;

export type EvidenceItem = {
  key: string;
  kind: EvidenceKind;
  /** Order in the prompt, 1-based; set by assembleEvidence. */
  rank: number;
  title: string;
  url: string | null;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  commitSha: string | null;
  number: number | null;
  excerpt: string;
  contentSha256: string;
  signals: EvidenceSignals;
  metadata: EvidenceMetadata;
  injectionFlags: string[];
};

export type EvidenceDraft = Omit<
  EvidenceItem,
  "rank" | "contentSha256" | "injectionFlags" | "excerpt"
> & {
  /** Raw text; sanitised, scanned and capped here. */
  text: string;
  /** Override for the excerpt limit (the investigated issue gets more room). */
  limit?: number;
};

function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\n[…truncated]`;
}

export function makeEvidence(draft: EvidenceDraft): EvidenceItem {
  const clean = sanitizeUntrusted(draft.text);
  const excerpt = cap(clean, draft.limit ?? EXCERPT_LIMITS[draft.kind]);
  const { text: _text, limit: _limit, ...rest } = draft;
  return {
    ...rest,
    title: sanitizeUntrusted(draft.title).slice(0, 300),
    rank: 0,
    excerpt,
    contentSha256: createHash("sha256").update(excerpt).digest("hex"),
    injectionFlags: detectInjection(clean),
  };
}

/** Code with line numbers, so the model can cite exact lines. */
export function numberLines(content: string, startLine: number): string {
  const lines = content.split("\n");
  const width = String(startLine + lines.length - 1).length;
  return lines
    .map((line, index) => `${String(startLine + index).padStart(width, " ")} | ${line}`)
    .join("\n");
}

/**
 * Orders the evidence (the investigated issue and its comments first, then
 * each group in the caller's ranked order), drops duplicate keys, keeps the
 * total within the prompt budget and assigns ranks. Lower-ranked items are
 * dropped first when the budget runs out; the investigated issue never is.
 */
export function assembleEvidence(
  groups: readonly (readonly EvidenceItem[])[],
  maxChars = MAX_TOTAL_EVIDENCE_CHARS,
): { items: EvidenceItem[]; dropped: number } {
  const seen = new Set<string>();
  const items: EvidenceItem[] = [];
  let used = 0;
  let dropped = 0;
  groups.forEach((group, groupIndex) => {
    for (const item of group) {
      if (seen.has(item.key)) continue;
      const size = item.excerpt.length + item.title.length + 80;
      if (groupIndex > 0 && used + size > maxChars) {
        dropped++;
        continue;
      }
      seen.add(item.key);
      used += size;
      items.push({ ...item, rank: items.length + 1 });
    }
  });
  return { items, dropped };
}
