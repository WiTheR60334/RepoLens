import "server-only";

import { extractErrorLines } from "@/server/triage/normalize";

import { identifierWords } from "./chunking";

/*
 * Step 1 of an investigation: understand and normalise the issue without a
 * model call. The triage classification (when there is one) supplies the
 * summary, symptoms, components and error messages; the issue text and
 * comments supply file paths and line numbers from stack traces,
 * identifiers, issue references and commit SHAs. The result drives every
 * retrieval step.
 */

export type PathMention = { path: string; line: number | null };

export type InvestigationQuery = {
  number: number;
  title: string;
  body: string;
  comments: readonly string[];
  summary: string | null;
  symptoms: string[];
  components: string[];
  errorMessages: string[];
  pathMentions: PathMention[];
  identifiers: string[];
  issueRefs: number[];
  shaMentions: string[];
  /** Words for keyword search over issues, code, commits and pull requests. */
  keywords: string[];
  /**
   * Specific names the issue relies on (file paths, code identifiers in code
   * formatting or triage components), checked against the index so the
   * report can say when one is not found.
   */
  namedReferences: NamedReference[];
};

export type NamedReference = { kind: "path" | "identifier"; value: string };

const CODE_EXTENSIONS =
  "ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|rb|php|cs|cpp|cc|c|h|hpp|swift|scala|ex|exs|erl|clj|vue|svelte|sql|sh|yaml|yml|toml|json|md|css|scss|html|proto|gradle|tf|lua|dart|m|mm|r|jl|zig|elm|hs|ml";

const PATH_WITH_LINE = new RegExp(
  `(?:^|[\\s("'\`\\[=@])((?:\\.{0,2}/)?(?:[\\w@.-]+/)*[\\w@.-]+\\.(?:${CODE_EXTENSIONS})(?![\\w-]))(?::(\\d{1,6})(?::\\d{1,5})?|#L(\\d{1,6})|,? line (\\d{1,6}))?`,
  "gi",
);
/** Links to files on GitHub: .../blob/<ref>/<path>#L12 */
const GITHUB_BLOB = /\/blob\/[^/\s]+\/([^\s#?)]+)(?:#L(\d{1,6}))?/g;
const PY_TRACE = /File "([^"\n]+)", line (\d{1,6})/g;

export function extractPathMentions(text: string, limit = 20): PathMention[] {
  const found = new Map<string, PathMention>();
  const add = (rawPath: string, line: string | undefined) => {
    let path = rawPath.replace(/^\.{0,2}\//, "").replace(/^webpack:\/\/\//, "");
    path = path.replace(/^\/+/, "");
    if (path.length < 3 || path.length > 300 || /^https?:/i.test(rawPath)) return;
    if (/^\d+(\.\d+)+$/.test(path)) return; // version numbers such as 1.2.3
    const parsed = line ? Number(line) : null;
    const key = `${path}:${parsed ?? ""}`;
    if (!found.has(key)) found.set(key, { path, line: parsed });
  };
  for (const match of text.matchAll(PY_TRACE)) add(match[1]!, match[2]);
  for (const match of text.matchAll(GITHUB_BLOB)) add(match[1]!, match[2]);
  for (const match of text.matchAll(PATH_WITH_LINE)) {
    const path = match[1]!;
    if (/^[\w-]+\.(com|org|io|net|dev|app)\b/i.test(path)) continue;
    add(path, match[2] ?? match[3] ?? match[4]);
    if (found.size >= limit) break;
  }
  return [...found.values()].slice(0, limit);
}

const STOP = new Set(
  "the and for that this with from have has was were are but not you your when what which then than into onto over under after before while there their they them its it's can could would should will just also some any all only very more most such each other about issue bug error errors problem problems works working work does doesn't don't did get got set use used using like see seems seem expected actual steps reproduce version versions null undefined true false return returns new old".split(
    " ",
  ),
);

/** Code-looking identifiers: CamelCase, snake_case, dotted calls, foo(). */
export function extractIdentifiers(text: string, limit = 30): string[] {
  const out = new Set<string>();
  const patterns = [
    /`([A-Za-z_$][\w$.]{2,80})`/g,
    /\b([a-z]+[A-Z][A-Za-z0-9]+|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]+)\b/g,
    /\b([a-z][a-z0-9]*_[a-z0-9_]+)\b/g,
    /\b([A-Za-z_$][\w$]{2,60})\(/g,
    /\b([A-Z][A-Za-z]*(?:Error|Exception))\b/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      for (const part of match[1]!.split(".")) {
        if (part.length >= 3 && !STOP.has(part.toLowerCase())) out.add(part);
        if (out.size >= limit) return [...out];
      }
    }
  }
  return [...out];
}

/**
 * True for identifiers specific enough that not finding them in the code
 * means something: camelCase or PascalCase with two or more words, or
 * snake_case. Plain words ("Authorization", "cache") are not checked.
 */
export function isSpecificIdentifier(value: string): boolean {
  if (value.length < 5 || value.length > 80) return false;
  if (!/^[A-Za-z_$][\w$]*$/.test(value)) return false;
  return (
    /[a-z0-9][A-Z]/.test(value) || (/[a-z]_[a-z]/i.test(value) && !/^_|_$/.test(value))
  );
}

const INLINE_CODE = /`([^`\n]{1,200})`/g;

/**
 * Named references to check against the index: file paths mentioned in the
 * issue, and specific identifiers written in code formatting (`...`) or
 * named as triage components. Prose words are left out on purpose: a
 * product name in a title is not a reference into the code.
 */
export function extractNamedReferences(
  input: {
    texts: readonly string[];
    components: readonly string[];
    pathMentions: readonly PathMention[];
  },
  limit = 12,
): NamedReference[] {
  const out = new Map<string, NamedReference>();
  const add = (kind: NamedReference["kind"], value: string) => {
    const key = `${kind}:${value.toLowerCase()}`;
    if (out.size < limit && !out.has(key)) out.set(key, { kind, value });
  };
  for (const mention of input.pathMentions) {
    if (mention.path.includes("/") || /\.[a-z]{1,10}$/i.test(mention.path)) {
      add("path", mention.path);
    }
  }
  for (const component of input.components) {
    const value = component.trim();
    if (isSpecificIdentifier(value)) add("identifier", value);
  }
  for (const text of input.texts) {
    for (const span of text.matchAll(INLINE_CODE)) {
      for (const token of span[1]!.match(/[A-Za-z_$][\w$]*/g) ?? []) {
        if (isSpecificIdentifier(token)) add("identifier", token);
      }
    }
  }
  return [...out.values()];
}

export function extractIssueRefs(text: string, self: number): number[] {
  const refs = new Set<number>();
  for (const match of text.matchAll(/(?:^|[\s(,])#(\d{1,7})\b/g)) {
    const n = Number(match[1]);
    if (n !== self && n > 0) refs.add(n);
  }
  return [...refs].slice(0, 20);
}

export function extractShaMentions(text: string): string[] {
  const shas = new Set<string>();
  for (const match of text.matchAll(/\b([0-9a-f]{7,40})\b/g)) {
    const sha = match[1]!;
    if (/[a-f]/.test(sha) && /\d/.test(sha)) shas.add(sha);
  }
  return [...shas].slice(0, 10);
}

export function keywordsOf(texts: readonly string[], limit = 40): string[] {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const raw of text.match(/[A-Za-z][A-Za-z0-9_]{2,40}/g) ?? []) {
      for (const word of [raw.toLowerCase(), ...identifierWords(raw)]) {
        if (word.length < 3 || STOP.has(word)) continue;
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}

export function buildInvestigationQuery(input: {
  number: number;
  title: string;
  body: string;
  comments: readonly string[];
  triage: {
    summary: string | null;
    symptoms: string[] | null;
    components: string[] | null;
    errorMessages: string[] | null;
  } | null;
}): InvestigationQuery {
  const allText = [input.title, input.body, ...input.comments].join("\n");
  const errorMessages = [
    ...new Set([
      ...(input.triage?.errorMessages ?? []),
      ...extractErrorLines(input.body),
      ...input.comments.flatMap((comment) => extractErrorLines(comment, 2)),
    ]),
  ].slice(0, 8);
  const identifiers = extractIdentifiers(allText);
  const pathMentions = extractPathMentions(allText);
  const components = input.triage?.components ?? [];
  const symptoms = input.triage?.symptoms ?? [];
  // Title, extracted fields and identifiers count twice, so they lead.
  const focused = [
    input.title,
    input.title,
    input.triage?.summary ?? "",
    ...symptoms,
    ...components,
    ...components,
    ...errorMessages,
    ...identifiers,
    ...identifiers,
  ];
  return {
    number: input.number,
    title: input.title,
    body: input.body,
    comments: input.comments,
    summary: input.triage?.summary ?? null,
    symptoms,
    components,
    errorMessages,
    pathMentions,
    identifiers,
    issueRefs: extractIssueRefs(allText, input.number),
    shaMentions: extractShaMentions(allText),
    keywords: keywordsOf([...focused, input.body]),
    namedReferences: extractNamedReferences({
      texts: [input.body, ...input.comments],
      components,
      pathMentions,
    }),
  };
}
