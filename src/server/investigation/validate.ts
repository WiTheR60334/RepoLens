import "server-only";

import type {
  CitationIssueKind,
  CitationValidation,
  EvidenceBasis,
  EvidenceKind,
  EvidenceSufficiency,
  InvestigationReport,
  MissingReference,
  ReportConfidence,
} from "@/server/db/schema";

import type { EvidenceItem } from "./evidence";
import { missingReferenceLimitation, type IndexSummary } from "./references";
import type { ModelReport } from "./report-schema";
import { CITATION_VALIDATOR_VERSION } from "./versions";

/*
 * Server-side citation checks. The model's answer is never stored or shown
 * as it is: every evidence ID must name an item that was actually retrieved
 * and shown to the model, of the right kind; every file path and line range
 * must lie inside a code excerpt the model saw; commits and pull requests
 * are taken from the evidence, never from the model's text; and free text is
 * scanned for commit SHAs, issue or PR numbers, file locations, evidence
 * IDs and links that do not appear in the evidence, which are replaced with
 * a visible marker. Facts without a surviving citation are dropped;
 * hypotheses without one are kept but marked unsupported. Confidence is
 * then adjusted by code for evidence sufficiency and what was removed.
 *
 * citations-v2 adds:
 *  - a citation of a narrower line range (FILE-a.ts#L12-L14) is accepted
 *    when it lies wholly inside the lines of a code excerpt that was shown,
 *    and is mapped to that excerpt's ID; "shown" means the numbered lines
 *    actually in the excerpt, so lines cut off by truncation do not count;
 *  - every fact, component and hypothesis gets a basis from the kinds of
 *    its valid citations: repository (code, commit or PR), related issues,
 *    or the issue report alone. The investigated issue and its comments
 *    are the reporter's claims, not independent proof;
 *  - a hypothesis is verified only when code, a commit or a PR supports it
 *    and it names nothing the index lacks; confidence is capped at medium,
 *    and "sufficient" evidence lowered to "partial", when the main
 *    hypothesis is not verified;
 *  - names from the issue that the index does not contain are reported as
 *    "not found in the indexed repository", never as proven absent.
 *
 * Pure function: no database, no model. Unit-tested in
 * tests/unit/investigation-validate.test.ts.
 */

export type ValidationContext = {
  evidence: readonly EvidenceItem[];
  /** Number of the investigated issue. */
  targetNumber: number;
  /** Limitations known before the model ran (history unavailable, ...). */
  retrievalLimitations: readonly string[];
  /** Names from the issue that the repository index does not contain. */
  missingReferences?: readonly MissingReference[];
  /** What was searched for those names, for the limitation text. */
  index?: IndexSummary | null;
};

export type ValidationResult = {
  report: InvestigationReport;
  validation: CitationValidation;
  citedKeys: Set<string>;
};

export const UNVERIFIED_MARKERS = {
  commit: "[unverified commit removed]",
  reference: "[unverified reference removed]",
  location: "[unverified file location removed]",
  evidence: "[unknown evidence ID removed]",
  link: "[link removed]",
} as const;

const CONFIDENCE_LEVELS: readonly ReportConfidence[] = ["low", "medium", "high"];
const lower = (confidence: ReportConfidence): ReportConfidence =>
  CONFIDENCE_LEVELS[Math.max(0, CONFIDENCE_LEVELS.indexOf(confidence) - 1)]!;
const atMost = (confidence: ReportConfidence, cap: ReportConfidence): ReportConfidence =>
  CONFIDENCE_LEVELS.indexOf(confidence) > CONFIDENCE_LEVELS.indexOf(cap)
    ? cap
    : confidence;

/** Strips wrapping the model sometimes adds around an ID: [ID], `ID`, "ID". */
export function cleanEvidenceId(raw: string): string {
  return raw
    .trim()
    .replace(/^[[`"'(]+/, "")
    .replace(/[\]`"').,;:]+$/, "")
    .trim();
}

/**
 * The lines of a code excerpt the model actually saw: the numbered lines in
 * the excerpt ("12 | code"), which can end before the item's endLine when
 * the excerpt was truncated.
 */
export function shownLines(item: EvidenceItem): { start: number; end: number } | null {
  if (item.kind !== "code" || item.startLine === null || item.endLine === null) {
    return null;
  }
  const numbers = [...item.excerpt.matchAll(/^ *(\d{1,7}) \| /gm)].map((m) =>
    Number(m[1]),
  );
  if (numbers.length === 0) return { start: item.startLine, end: item.endLine };
  return {
    start: Math.max(item.startLine, Math.min(...numbers)),
    end: Math.min(item.endLine, Math.max(...numbers)),
  };
}

const FILE_ID = /^FILE-(.+)#L(\d{1,7})-L(\d{1,7})$/;

type Resolution =
  | { item: EvidenceItem; narrowed: boolean }
  | { item: null; kind: CitationIssueKind; detail: string };

type Index = {
  byKey: Map<string, EvidenceItem>;
  commits: EvidenceItem[];
  code: EvidenceItem[];
  numbers: Set<number>;
  urls: Set<string>;
  /** All evidence text, for "does this appear in the evidence" checks. */
  corpus: string;
};

function buildIndex(evidence: readonly EvidenceItem[]): Index {
  const byKey = new Map<string, EvidenceItem>();
  const numbers = new Set<number>();
  const urls = new Set<string>();
  for (const item of evidence) {
    byKey.set(item.key, item);
    if (item.number !== null) numbers.add(item.number);
    if (item.url) urls.add(item.url);
  }
  return {
    byKey,
    commits: evidence.filter((item) => item.kind === "commit" && item.commitSha),
    code: evidence.filter((item) => item.kind === "code"),
    numbers,
    urls,
    corpus: evidence
      .map((item) => `${item.title}\n${item.excerpt}\n${item.path ?? ""}`)
      .join("\n"),
  };
}

class Checker {
  readonly issues: CitationValidation["issues"] = [];
  checked = 0;
  valid = 0;
  removed = 0;
  readonly cited = new Set<string>();

  narrowed = 0;

  constructor(
    readonly index: Index,
    readonly targetNumber: number,
  ) {}

  flag(location: string, kind: CitationIssueKind, detail: string) {
    this.issues.push({ location, kind, detail: detail.slice(0, 300) });
    this.removed++;
  }

  /**
   * Resolves one ID to an evidence item. Accepts a longer commit SHA, and a
   * FILE ID for a narrower line range inside a code excerpt that was shown.
   */
  resolveDetailed(raw: string): Resolution {
    const id = cleanEvidenceId(raw);
    const exact = this.index.byKey.get(id);
    if (exact) return { item: exact, narrowed: false };
    const commit = /^COMMIT-([0-9a-f]{7,40})$/i.exec(id);
    if (commit) {
      const sha = commit[1]!.toLowerCase();
      const matches = this.index.commits.filter(
        (item) =>
          item.commitSha!.toLowerCase().startsWith(sha) ||
          sha.startsWith(item.commitSha!.toLowerCase().slice(0, 12)),
      );
      if (matches.length === 1) return { item: matches[0]!, narrowed: false };
    }
    const file = FILE_ID.exec(id);
    if (file) {
      const path = file[1]!;
      const from = Number(file[2]);
      const to = Number(file[3]);
      const sameFile = this.index.code.filter((item) => item.path === path);
      if (sameFile.length === 0) {
        return {
          item: null,
          kind: "unknown_evidence",
          detail: `"${id}" is not in the evidence`,
        };
      }
      if (from < 1 || to < from) {
        return {
          item: null,
          kind: "invalid_line_range",
          detail: `"${id}" has an invalid line range`,
        };
      }
      const containing = sameFile.find((item) => {
        const shown = shownLines(item);
        return shown !== null && from >= shown.start && to <= shown.end;
      });
      if (containing) return { item: containing, narrowed: true };
      return {
        item: null,
        kind: "line_range_outside_evidence",
        detail: `"${id}" is outside the lines shown for ${path} (${sameFile
          .map((item) => {
            const shown = shownLines(item)!;
            return `${shown.start}-${shown.end}`;
          })
          .join(", ")})`,
      };
    }
    return {
      item: null,
      kind: "unknown_evidence",
      detail: `"${id}" is not in the evidence`,
    };
  }

  /** Resolves one ID to an evidence item, or null. */
  resolve(raw: string): EvidenceItem | null {
    return this.resolveDetailed(raw).item;
  }

  /** Validates a list of IDs; returns the valid, de-duplicated keys. */
  ids(
    raw: readonly string[],
    location: string,
    allowed?: readonly EvidenceKind[],
  ): string[] {
    const out: string[] = [];
    for (const id of raw) {
      this.checked++;
      const resolved = this.resolveDetailed(id);
      if (!resolved.item) {
        this.flag(location, resolved.kind, resolved.detail);
        continue;
      }
      const item = resolved.item;
      if (allowed && !allowed.includes(item.kind)) {
        this.flag(
          location,
          "wrong_evidence_kind",
          `${item.key} is ${item.kind}, expected ${allowed.join(" or ")}`,
        );
        continue;
      }
      if (out.includes(item.key)) continue;
      this.valid++;
      if (resolved.narrowed) this.narrowed++;
      out.push(item.key);
      this.cited.add(item.key);
    }
    return out;
  }

  /** Rewrites mentions in free text that cannot be traced to the evidence. */
  text(value: string, location: string): string {
    // Verified links and evidence IDs are parked behind placeholders so the
    // later passes do not read the paths and numbers inside them.
    const parked: string[] = [];
    const park = (token: string) => `\u0000${parked.push(token) - 1}\u0000`;
    let out = value.replace(/\u0000/g, "");

    // Links: only ones present in the evidence. Rendered as plain text anyway.
    out = out.replace(/\bhttps?:\/\/[^\s)<>"'\]]+/gi, (url) => {
      this.checked++;
      const bare = url.replace(/[.,;:]+$/, "");
      if (this.index.urls.has(bare) || this.index.corpus.includes(bare)) {
        this.valid++;
        return park(url);
      }
      this.flag(location, "unverified_mention", `link ${bare}`);
      return UNVERIFIED_MARKERS.link;
    });

    // Evidence IDs written into prose.
    out = out.replace(
      /\b(?:ISSUE|COMMENT|COMMIT|PR)-[0-9A-Za-z]+\b|\bFILE-[^\s,;)\]]+#L\d+-L\d+/g,
      (id) => {
        this.checked++;
        const resolved = this.resolveDetailed(id);
        if (resolved.item) {
          this.valid++;
          if (resolved.narrowed) this.narrowed++;
          this.cited.add(resolved.item.key);
          return park(id);
        }
        this.flag(location, resolved.kind, `${resolved.detail} (in text)`);
        return UNVERIFIED_MARKERS.evidence;
      },
    );

    // Commit SHAs: hex runs with letters and digits, 7 to 40 characters.
    out = out.replace(/\b[0-9a-f]{7,40}\b/gi, (token) => {
      if (!/[a-f]/i.test(token) || !/\d/.test(token)) return token;
      this.checked++;
      const sha = token.toLowerCase();
      const known =
        this.index.commits.some((item) =>
          item.commitSha!.toLowerCase().startsWith(sha),
        ) || this.index.corpus.toLowerCase().includes(sha);
      if (known) {
        this.valid++;
        return token;
      }
      this.flag(location, "unverified_mention", `commit ${token}`);
      return UNVERIFIED_MARKERS.commit;
    });

    // Issue and pull request numbers: #12, PR 12, pull request 12, issue 12.
    out = out.replace(
      /(?:\b(?:pull request|PR|issue)\s*#?|#)(\d{1,7})\b/gi,
      (mention, digits: string) => {
        this.checked++;
        const number = Number(digits);
        if (
          number === this.targetNumber ||
          this.index.numbers.has(number) ||
          new RegExp(`#${number}\\b`).test(this.index.corpus)
        ) {
          this.valid++;
          return mention;
        }
        this.flag(location, "unverified_mention", `reference ${mention.trim()}`);
        return UNVERIFIED_MARKERS.reference;
      },
    );

    // File locations: path.ext, optionally with :line or "line N".
    out = out.replace(
      /(?<![\w/.-])((?:[\w@-]+\/)*[\w@-]+(?:\.[\w-]+)*\.[A-Za-z]{1,10})(?::(\d{1,6})(?:-(\d{1,6}))?|,? lines? (\d{1,6})(?:\s*(?:-|to)\s*(\d{1,6}))?)?(?![\w/])/g,
      (mention, path: string, l1?: string, l2?: string, l3?: string, l4?: string) => {
        // Only things that look like repository paths: a slash, or a code
        // file name with a line number. A bare "Node.js" is a product name.
        const hasLine = (l1 ?? l3) !== undefined;
        if (!path.includes("/") && !(hasLine && CODE_FILE.test(path))) {
          return mention;
        }
        // Version numbers and domains are not paths.
        if (/^v?\d+(\.\d+)+$/.test(path) || /\.(com|org|io|net|dev)$/i.test(path)) {
          return mention;
        }
        this.checked++;
        const codeItems = this.index.code.filter(
          (item) => item.path === path || item.path!.endsWith(`/${path}`),
        );
        const pathKnown = codeItems.length > 0 || this.index.corpus.includes(path);
        if (!pathKnown) {
          this.flag(location, "unverified_mention", `file ${mention}`);
          return UNVERIFIED_MARKERS.location;
        }
        const start = l1 ?? l3;
        if (start === undefined) {
          this.valid++;
          return mention;
        }
        const from = Number(start);
        const to = Number(l2 ?? l4 ?? start);
        const inCode = codeItems.some((item) => {
          const shown = shownLines(item);
          return shown !== null && from >= shown.start && to <= shown.end && from <= to;
        });
        if (inCode || this.index.corpus.includes(mention.trim())) {
          this.valid++;
          return mention;
        }
        this.flag(
          location,
          "unverified_mention",
          `lines ${from}${to !== from ? `-${to}` : ""} of ${path} were not in the evidence`,
        );
        return UNVERIFIED_MARKERS.location;
      },
    );
    return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => parked[Number(i)] ?? "");
  }
}

/** Citation kinds that are independent of what the reporter says. */
const INDEPENDENT_KINDS: ReadonlySet<EvidenceKind> = new Set([
  "code",
  "commit",
  "pull_request",
]);

/** True when text mentions a name as a whole word (paths as a substring). */
function mentions(text: string, name: string): boolean {
  if (name.includes("/")) return text.includes(name);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w$])${escaped}($|[^\\w$])`, "i").test(text);
}

const CODE_FILE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|cc|c|h|hpp|swift|scala|vue|svelte|sql|sh|ya?ml|toml|json|md)$/i;

export function validateReport(
  output: ModelReport,
  context: ValidationContext,
): ValidationResult {
  const index = buildIndex(context.evidence);
  const check = new Checker(index, context.targetNumber);
  const targetKey = `ISSUE-${context.targetNumber}`;
  const missing = context.missingReferences ?? [];

  /** Basis of a set of valid citation keys; see EvidenceBasis. */
  const basisOf = (keys: readonly string[]): EvidenceBasis => {
    const items = keys.flatMap((key) => {
      const item = index.byKey.get(key);
      return item ? [item] : [];
    });
    if (items.some((item) => INDEPENDENT_KINDS.has(item.kind))) return "repository";
    if (items.some((item) => item.kind === "issue" && item.key !== targetKey)) {
      return "related_issues";
    }
    return "issue_report";
  };
  /** Missing names that a piece of text mentions. */
  const missingIn = (text: string): string[] =>
    missing.filter((ref) => mentions(text, ref.value)).map((ref) => ref.value);

  const components = output.components.flatMap((component, i) => {
    const location = `components[${i}]`;
    const evidenceIds = check.ids(component.evidence_ids, location);
    if (evidenceIds.length === 0) {
      check.flag(
        location,
        "uncited_fact",
        `component "${component.name}" has no valid citation`,
      );
      return [];
    }
    const notFound = missingIn(component.name).length > 0;
    return [
      {
        name: check.text(component.name, location),
        reason: check.text(component.reason, location),
        evidenceIds,
        basis: basisOf(evidenceIds),
        ...(notFound ? { notFoundInRepository: true } : {}),
      },
    ];
  });

  const facts = output.facts.flatMap((fact, i) => {
    const location = `facts[${i}]`;
    const evidenceIds = check.ids(fact.evidence_ids, location);
    if (evidenceIds.length === 0) {
      check.flag(location, "uncited_fact", "a fact without a valid citation was removed");
      return [];
    }
    return [
      {
        statement: check.text(fact.statement, location),
        evidenceIds,
        basis: basisOf(evidenceIds),
      },
    ];
  });

  const hypotheses = output.hypotheses.map((hypothesis, i) => {
    const location = `hypotheses[${i}]`;
    const supportingEvidenceIds = check.ids(hypothesis.supporting_evidence_ids, location);
    const contradictingEvidenceIds = check.ids(
      hypothesis.contradicting_evidence_ids,
      location,
    );
    const supported = supportingEvidenceIds.length > 0;
    if (!supported) {
      check.flag(location, "unsupported_hypothesis", "no supporting citation survived");
    }
    const support = supported ? basisOf(supportingEvidenceIds) : ("none" as const);
    const unverifiedReferences = missingIn(
      `${hypothesis.title}\n${hypothesis.explanation}`,
    );
    return {
      title: check.text(hypothesis.title, location),
      explanation: check.text(hypothesis.explanation, location),
      likelihood: supported ? hypothesis.likelihood : ("low" as const),
      supportingEvidenceIds,
      contradictingEvidenceIds,
      verification: check.text(hypothesis.how_to_verify, location),
      supported,
      support,
      verified: support === "repository" && unverifiedReferences.length === 0,
      unverifiedReferences,
    };
  });

  const fileKeys = new Set<string>();
  const relevantFiles = output.relevant_files.flatMap((file, i) => {
    const location = `relevant_files[${i}]`;
    check.checked++;
    const path = file.path.trim().replace(/^\.?\//, "");
    const start = file.start_line;
    const end = file.end_line;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      check.flag(location, "invalid_line_range", `${path} lines ${start}-${end}`);
      return [];
    }
    const cited = check.resolve(file.evidence_id);
    const sameFile = index.code.filter((item) => item.path === path);
    if (sameFile.length === 0) {
      check.flag(
        location,
        cited?.kind === "code" ? "path_mismatch" : "unknown_evidence",
        `${path} is not a file in the evidence`,
      );
      return [];
    }
    const contains = (item: EvidenceItem) => {
      const shown = shownLines(item);
      return shown !== null && start >= shown.start && end <= shown.end;
    };
    const containing =
      cited && cited.kind === "code" && cited.path === path && contains(cited)
        ? cited
        : sameFile.find(contains);
    if (!containing) {
      check.flag(
        location,
        "line_range_outside_evidence",
        `${path} lines ${start}-${end} are outside the excerpts shown (${sameFile
          .map((item) => {
            const shown = shownLines(item)!;
            return `${shown.start}-${shown.end}`;
          })
          .join(", ")})`,
      );
      return [];
    }
    const dedupe = `${path}:${start}-${end}`;
    if (fileKeys.has(dedupe)) {
      check.flag(location, "duplicate_entry", dedupe);
      return [];
    }
    fileKeys.add(dedupe);
    check.valid++;
    check.cited.add(containing.key);
    return [
      {
        evidenceId: containing.key,
        path,
        startLine: start,
        endLine: end,
        reason: check.text(file.reason, location),
      },
    ];
  });

  const issueKeys = new Set<string>();
  const relatedIssues = output.related_issues.flatMap((entry, i) => {
    const location = `related_issues[${i}]`;
    const [key] = check.ids([entry.evidence_id], location, ["issue"]);
    if (!key) return [];
    if (key === targetKey) {
      check.flag(
        location,
        "wrong_evidence_kind",
        "the investigated issue is not a related issue",
      );
      return [];
    }
    if (issueKeys.has(key)) return [];
    issueKeys.add(key);
    return [
      {
        evidenceId: key,
        number: index.byKey.get(key)!.number!,
        relationship: entry.relationship,
        explanation: check.text(entry.explanation, location),
      },
    ];
  });

  const changeKeys = new Set<string>();
  const relatedChanges = output.related_changes.flatMap((entry, i) => {
    const location = `related_changes[${i}]`;
    const [key] = check.ids([entry.evidence_id], location, ["commit", "pull_request"]);
    if (!key || changeKeys.has(key)) return [];
    changeKeys.add(key);
    const item = index.byKey.get(key)!;
    return [
      {
        evidenceId: key,
        kind: item.kind === "commit" ? ("commit" as const) : ("pull_request" as const),
        ref: item.kind === "commit" ? item.commitSha! : String(item.number),
        relationship: entry.relationship,
        explanation: check.text(entry.explanation, location),
      },
    ];
  });

  const nextSteps = output.next_steps.map((step, i) => {
    const location = `next_steps[${i}]`;
    return {
      step: check.text(step.step, location),
      rationale: check.text(step.rationale, location),
      evidenceIds: check.ids(step.evidence_ids, location),
    };
  });

  const problemSummary = check.text(output.problem_summary, "problem_summary");
  const sufficiencyNote = check.text(output.sufficiency_note, "sufficiency_note");
  const modelLimitations = output.limitations.map((limitation, i) =>
    check.text(limitation, `limitations[${i}]`),
  );

  // Evidence sufficiency: the model's view, capped by what was retrieved.
  const supporting = context.evidence.filter(
    (item) => item.key !== targetKey && item.kind !== "comment",
  );
  let evidenceSufficiency: EvidenceSufficiency = output.evidence_sufficiency;
  if (supporting.length === 0) evidenceSufficiency = "insufficient";
  else if (
    evidenceSufficiency === "sufficient" &&
    !context.evidence.some((item) => item.kind === "code")
  ) {
    evidenceSufficiency = "partial";
  }

  const limitations = [...context.retrievalLimitations, ...modelLimitations];
  if (supporting.length === 0) {
    limitations.unshift(
      "No related code, issues, commits or pull requests were found, so this report rests on the issue text alone.",
    );
  }
  const flagged = context.evidence.filter((item) => item.injectionFlags.length > 0);
  if (flagged.length > 0) {
    limitations.push(
      `${flagged.length} evidence item${flagged.length === 1 ? "" : "s"} (${flagged
        .slice(0, 5)
        .map((item) => item.key)
        .join(
          ", ",
        )}) contained text that looks like instructions to an AI. It was treated as data and not followed.`,
    );
  }
  const missingNote = missingReferenceLimitation(missing, context.index ?? null);
  if (missingNote) limitations.push(missingNote);
  for (const hypothesis of hypotheses) {
    if (!hypothesis.supported || hypothesis.verified) continue;
    const reasons = [
      ...(hypothesis.support === "issue_report"
        ? ["it rests only on the issue report"]
        : hypothesis.support === "related_issues"
          ? ["it rests on issue reports, with no supporting code, commit or pull request"]
          : []),
      ...(hypothesis.unverifiedReferences.length > 0
        ? [
            `it names ${hypothesis.unverifiedReferences.map((name) => `"${name}"`).join(", ")}, which ${hypothesis.unverifiedReferences.length > 1 ? "were" : "was"} not found in the indexed repository`,
          ]
        : []),
    ];
    limitations.push(
      `Hypothesis "${hypothesis.title}" is unverified: ${reasons.join(", and ")}.`,
    );
  }
  if (check.removed > 0) {
    limitations.push(
      `RepoLens removed or marked ${check.removed} citation${check.removed === 1 ? "" : "s"} or claim${check.removed === 1 ? "" : "s"} that could not be verified against the evidence.`,
    );
  }

  // The main hypothesis: the most likely supported one, first on ties.
  const main = hypotheses
    .filter((h) => h.supported)
    .sort(
      (a, b) =>
        CONFIDENCE_LEVELS.indexOf(b.likelihood) - CONFIDENCE_LEVELS.indexOf(a.likelihood),
    )[0];
  const mainVerified = main?.verified === true;
  if (evidenceSufficiency === "sufficient" && !mainVerified) {
    evidenceSufficiency = "partial";
  }

  let confidence = output.confidence;
  if (evidenceSufficiency === "insufficient") confidence = "low";
  if (evidenceSufficiency === "partial") confidence = atMost(confidence, "medium");
  if (!hypotheses.some((h) => h.supported) && facts.length === 0) confidence = "low";
  if (check.checked > 0 && check.removed / check.checked > 0.25)
    confidence = lower(confidence);
  if (!mainVerified && CONFIDENCE_LEVELS.indexOf(output.confidence) > 1) {
    limitations.push(
      main
        ? `Confidence is capped at medium: the main hypothesis ("${main.title}") has no independent support from code, commits or pull requests${main.unverifiedReferences.length > 0 ? " in the indexed repository" : ""}.`
        : "Confidence is capped at medium: no root-cause hypothesis is supported by code, commits or pull requests.",
    );
  }

  return {
    report: {
      problemSummary,
      evidenceSufficiency,
      sufficiencyNote,
      components,
      facts,
      hypotheses,
      relevantFiles,
      relatedIssues,
      relatedChanges,
      nextSteps,
      confidence,
      modelConfidence: output.confidence,
      limitations: [...new Set(limitations)],
      missingReferences: [...missing],
    },
    validation: {
      validatorVersion: CITATION_VALIDATOR_VERSION,
      checked: check.checked,
      valid: check.valid,
      removed: check.removed,
      narrowed: check.narrowed,
      issues: check.issues.slice(0, 100),
    },
    citedKeys: check.cited,
  };
}

/**
 * The report stored when there is nothing to send the model: the issue
 * alone, with no related code, issues or history. Saying so is more useful
 * than a guess.
 */
export function insufficientEvidenceReport(
  context: ValidationContext & { title: string },
): ValidationResult {
  return {
    report: {
      problemSummary: `RepoLens could not investigate "${context.title}" further: no related source code, issues, commits or pull requests were found for it.`,
      evidenceSufficiency: "insufficient",
      sufficiencyNote:
        "Retrieval found nothing beyond the issue itself, so no root cause can be suggested from evidence.",
      components: [],
      facts: [],
      hypotheses: [],
      relevantFiles: [],
      relatedIssues: [],
      relatedChanges: [],
      nextSteps: [
        {
          step: "Add detail to the issue: exact error messages or stack traces, file or function names, steps to reproduce, and versions.",
          rationale: "These are what RepoLens searches the code and history with.",
          evidenceIds: [`ISSUE-${context.targetNumber}`],
        },
        {
          step: "Make sure the repository has been indexed recently, then investigate again.",
          rationale: "Source code can only be cited after indexing.",
          evidenceIds: [],
        },
      ],
      confidence: "low",
      modelConfidence: "low",
      limitations: [
        "No model was called: there was no evidence to reason about beyond the issue text.",
        ...context.retrievalLimitations,
        ...[
          missingReferenceLimitation(
            context.missingReferences ?? [],
            context.index ?? null,
          ),
        ].filter((note): note is string => note !== null),
      ],
      missingReferences: [...(context.missingReferences ?? [])],
    },
    validation: {
      validatorVersion: CITATION_VALIDATOR_VERSION,
      checked: 0,
      valid: 0,
      removed: 0,
      narrowed: 0,
      issues: [],
    },
    citedKeys: new Set([`ISSUE-${context.targetNumber}`]),
  };
}
