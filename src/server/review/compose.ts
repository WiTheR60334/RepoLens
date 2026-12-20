import "server-only";

import { createHash, randomBytes } from "node:crypto";

import type { CommentKind, EvidenceKind, InvestigationReport } from "@/server/db/schema";

/*
 * Drafts of the comments RepoLens can propose. Pure functions: the text is
 * built from AI output that is already stored and validated (an
 * investigation report whose citations were checked, a triage run's
 * missing-information list, a duplicate suggestion a person confirmed). No
 * model is called to write a comment.
 *
 * Text that came from a model or from GitHub is sanitised: @mentions are
 * put in code spans so a draft never notifies anyone, HTML comments are
 * removed, and lengths are capped. A person's own edits are posted as typed.
 */

/** GitHub accepts 65,536 characters; the marker and some margin are kept free. */
export const MAX_COMMENT_LENGTH = 60_000;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function newMarker(): string {
  return randomBytes(12).toString("hex");
}

/** The hidden line appended to a posted comment, used to find it again. */
export function markerLine(marker: string): string {
  return `<!-- repolens:comment ${marker} -->`;
}

export function withMarker(body: string, marker: string): string {
  return `${body.trimEnd()}\n\n${markerLine(marker)}`;
}

/** Line endings normalised and surrounding whitespace trimmed, as stored. */
export function normalizeBody(body: string): string {
  return body.replace(/\r\n?/g, "\n").trim();
}

const MENTION =
  /(^|[^\w`/.@-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9_.-]+)?)/g;

/** Model or issue text made safe to post: no pings, no hidden HTML, one paragraph. */
export function sanitizeGenerated(text: string, max = 1_500): string {
  const cleaned = text
    .replace(/<!--[\s\S]*?(-->|$)/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(MENTION, (_match, before: string, name: string) => `${before}\`@${name}\``);
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

/** One line of text for a list item or heading. */
function inline(text: string, max = 400): string {
  return sanitizeGenerated(text.replace(/\s*\n+\s*/g, " "), max);
}

export type EvidenceLink = {
  evidenceKey: string;
  kind: EvidenceKind;
  url: string | null;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  commitSha: string | null;
  number: number | null;
};

const FILE_RANGE = /^FILE-(.+)#L(\d+)-L(\d+)$/;

function fileLink(path: string, start: number, end: number, url: string | null): string {
  const label = `\`${path.replaceAll("`", "")}\` L${start}-L${end}`;
  if (!url) return label;
  const base = url.replace(/#L\d+(-L\d+)?$/, "");
  return `[${label}](${base}#L${start}-L${end})`;
}

/** A citation as Markdown, or null when the evidence is not known. */
export function evidenceReference(
  id: string,
  evidence: ReadonlyMap<string, EvidenceLink>,
): string | null {
  const exact = evidence.get(id);
  if (exact) {
    switch (exact.kind) {
      case "code":
        return exact.path && exact.startLine !== null && exact.endLine !== null
          ? fileLink(exact.path, exact.startLine, exact.endLine, exact.url)
          : null;
      case "commit":
        return exact.commitSha
          ? exact.url
            ? `[${exact.commitSha.slice(0, 7)}](${exact.url})`
            : exact.commitSha.slice(0, 7)
          : null;
      case "pull_request":
      case "issue":
        return exact.number !== null ? `#${exact.number}` : null;
      case "comment":
        return exact.url ? `[comment](${exact.url})` : null;
    }
  }
  // A narrower range inside an excerpt that was shown (citations-v2).
  const range = FILE_RANGE.exec(id);
  if (range) {
    const [, path, start, end] = range;
    const parent = [...evidence.values()].find(
      (item) =>
        item.kind === "code" &&
        item.path === path &&
        item.startLine !== null &&
        item.endLine !== null &&
        item.startLine <= Number(start) &&
        Number(end) <= item.endLine,
    );
    if (parent) return fileLink(path!, Number(start), Number(end), parent.url);
  }
  return null;
}

function references(
  ids: readonly string[],
  evidence: ReadonlyMap<string, EvidenceLink>,
  max = 4,
): string {
  const refs = [
    ...new Set(
      ids
        .map((id) => evidenceReference(id, evidence))
        .filter((ref): ref is string => ref !== null),
    ),
  ];
  return refs.slice(0, max).join(", ");
}

const LIKELIHOOD: Record<string, string> = {
  low: "low likelihood",
  medium: "medium likelihood",
  high: "high likelihood",
};

const ISSUE_RELATIONSHIP: Record<string, string> = {
  same_problem: "same problem",
  similar_symptoms: "similar symptoms",
  previous_fix: "earlier fix",
  context: "context",
};

const CHANGE_RELATIONSHIP: Record<string, string> = {
  possible_cause: "possible cause",
  possible_fix: "possible fix",
  touched_area: "touched this area",
  context: "context",
};

export const COMMENT_FOOTERS: Record<CommentKind, string> = {
  investigation_summary:
    "<sub>Drafted by RepoLens from an automated analysis of this issue, the repository's code and its history, and reviewed by a maintainer before posting. Possible causes are not confirmed.</sub>",
  missing_information:
    "<sub>Drafted by RepoLens from an automated triage of this issue and reviewed by a maintainer before posting.</sub>",
  duplicate_notice:
    "<sub>Suggested by RepoLens and confirmed by a maintainer before posting.</sub>",
};

/** A summary of a completed investigation, with links to the cited evidence. */
export function composeInvestigationComment(
  report: InvestigationReport,
  evidenceRows: readonly EvidenceLink[],
): string {
  const evidence = new Map(evidenceRows.map((row) => [row.evidenceKey, row]));
  const parts: string[] = [
    "### RepoLens investigation",
    "",
    sanitizeGenerated(report.problemSummary),
  ];

  const hypotheses = report.hypotheses.filter((h) => h.supported).slice(0, 3);
  parts.push("", "**Possible causes (not confirmed)**", "");
  if (hypotheses.length === 0) {
    parts.push("No cause could be supported by the evidence yet.");
  } else {
    hypotheses.forEach((h, i) => {
      const refs = references(h.supportingEvidenceIds, evidence);
      parts.push(
        `${i + 1}. **${inline(h.title, 200)}** (${LIKELIHOOD[h.likelihood] ?? h.likelihood}): ${inline(h.explanation, 800)}${refs ? ` Evidence: ${refs}.` : ""}`,
      );
    });
  }

  const files = report.relevantFiles.slice(0, 5);
  if (files.length > 0) {
    parts.push("", "**Relevant code**", "");
    for (const file of files) {
      const parent = evidence.get(file.evidenceId);
      const link = fileLink(file.path, file.startLine, file.endLine, parent?.url ?? null);
      parts.push(`- ${link}${file.reason ? `: ${inline(file.reason, 300)}` : ""}`);
    }
  }

  const related = [
    ...report.relatedIssues.map(
      (entry) =>
        `- #${entry.number} (${ISSUE_RELATIONSHIP[entry.relationship] ?? entry.relationship})${entry.explanation ? `: ${inline(entry.explanation, 300)}` : ""}`,
    ),
    ...report.relatedChanges.map((entry) => {
      const ref =
        entry.kind === "commit"
          ? (evidenceReference(entry.evidenceId, evidence) ?? entry.ref.slice(0, 7))
          : `#${entry.ref}`;
      return `- ${ref} (${CHANGE_RELATIONSHIP[entry.relationship] ?? entry.relationship})${entry.explanation ? `: ${inline(entry.explanation, 300)}` : ""}`;
    }),
  ].slice(0, 6);
  if (related.length > 0)
    parts.push("", "**Related issues and changes**", "", ...related);

  const steps = report.nextSteps.slice(0, 5);
  if (steps.length > 0) {
    parts.push("", "**Suggested next steps**", "");
    steps.forEach((step, i) => parts.push(`${i + 1}. ${inline(step.step, 400)}`));
  }

  parts.push(
    "",
    `Evidence: ${report.evidenceSufficiency} · Confidence: ${report.confidence}`,
    "",
    COMMENT_FOOTERS.investigation_summary,
  );
  return clip(parts.join("\n"));
}

/** Asks the reporter for what triage found missing. */
export function composeMissingInformationComment(missing: readonly string[]): string {
  const items = [
    ...new Set(missing.map((item) => inline(item, 300)).filter(Boolean)),
  ].slice(0, 8);
  return clip(
    [
      "Thanks for the report! To help look into this, could you add:",
      "",
      ...items.map((item) => `- ${item}`),
      "",
      COMMENT_FOOTERS.missing_information,
    ].join("\n"),
  );
}

/** Points to the issue a person confirmed this one duplicates. */
export function composeDuplicateComment(candidate: {
  number: number;
  title: string;
  state: string;
  explanation: string | null;
}): string {
  const state = candidate.state === "closed" ? " (closed)" : "";
  return clip(
    [
      `This looks like a duplicate of #${candidate.number}${state}: ${inline(candidate.title, 200)}`,
      ...(candidate.explanation
        ? ["", sanitizeGenerated(candidate.explanation, 800)]
        : []),
      "",
      "If this is a different problem, please describe what differs.",
      "",
      COMMENT_FOOTERS.duplicate_notice,
    ].join("\n"),
  );
}

function clip(body: string): string {
  const normalized = normalizeBody(body);
  return normalized.length > MAX_COMMENT_LENGTH
    ? normalized.slice(0, MAX_COMMENT_LENGTH)
    : normalized;
}
