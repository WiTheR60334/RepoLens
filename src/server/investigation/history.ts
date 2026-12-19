import "server-only";

import { GitHubApiError, GitHubRateLimitError } from "@/server/github-api/errors";

import type { InvestigationQuery } from "./query";

/*
 * Commit, pull request and comment history for an investigation, read
 * from GitHub at investigation time through a small interface (so tests use
 * a fake). Nothing is written to GitHub. Candidates come from:
 *  - the issue's own timeline (pull requests and commits that reference or
 *    closed it);
 *  - the timelines of related issues that were closed as completed
 *    ("how was this fixed last time?");
 *  - commits that changed the files retrieved as relevant;
 *  - recent commits and pull requests, kept only when they match the issue.
 * Candidates are ranked in code with explicit, explainable signals, and
 * only the best few are fetched in detail. Being retrieved is a reason to
 * look, not proof; the model and the validator decide what is cited.
 */

export type IssueComment = {
  id: number;
  body: string;
  author: string | null;
  createdAt: string;
  htmlUrl: string;
};

export type CommitSummary = {
  sha: string;
  message: string;
  author: string | null;
  date: string | null;
  htmlUrl: string;
};

export type CommitFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
};

export type CommitDetail = CommitSummary & { files: CommitFile[] };

export type PullRequestSummary = {
  number: number;
  title: string;
  body: string;
  state: string;
  mergedAt: string | null;
  author: string | null;
  updatedAt: string | null;
  htmlUrl: string;
};

export type TimelineRef =
  | { kind: "pull_request"; number: number; event: string }
  | { kind: "commit"; sha: string; event: string };

export interface HistorySource {
  listIssueComments(issueNumber: number, perPage: number): Promise<IssueComment[]>;
  listTimeline(issueNumber: number): Promise<TimelineRef[]>;
  listCommits(options: { path?: string; perPage: number }): Promise<CommitSummary[]>;
  getCommit(sha: string): Promise<CommitDetail>;
  listPullRequests(perPage: number): Promise<PullRequestSummary[]>;
  getPullRequest(number: number): Promise<PullRequestSummary>;
  listPullRequestFiles(number: number, perPage: number): Promise<string[]>;
}

export type RankedCommit = {
  commit: CommitSummary | CommitDetail;
  score: number;
  reasons: string[];
};

export type RankedPullRequest = {
  pullRequest: PullRequestSummary;
  files: string[];
  score: number;
  reasons: string[];
};

export type GatheredHistory = {
  commits: RankedCommit[];
  pullRequests: RankedPullRequest[];
  /** Problems that did not stop the investigation, shown as limitations. */
  notes: string[];
};

export type HistoryLimits = {
  commits: number;
  pullRequests: number;
  /** Relevant files whose commit history is read. */
  pathHistories: number;
  /** Resolved related issues whose timelines are read. */
  resolvedTimelines: number;
};

export const DEFAULT_HISTORY_LIMITS: HistoryLimits = {
  commits: 6,
  pullRequests: 5,
  pathHistories: 3,
  resolvedTimelines: 3,
};

/** Rate limits stop the step (it waits); other API errors are noted and skipped. */
export async function optional<T>(
  notes: string[],
  what: string,
  call: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof GitHubRateLimitError) throw error;
    if (error instanceof GitHubApiError) {
      notes.push(`${what} could not be read from GitHub (HTTP ${error.status}).`);
      return fallback;
    }
    throw error;
  }
}

function wordSet(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).map((w) => w));
}

/** Query keywords found in a text, at most `max`. */
export function keywordOverlap(
  keywords: readonly string[],
  text: string,
  max = 6,
): string[] {
  const words = wordSet(text);
  return keywords.filter((keyword) => words.has(keyword)).slice(0, max);
}

/** Issue numbers a text references with #N (including "fixes #N"). */
export function referencedNumbers(text: string): Set<number> {
  const out = new Set<number>();
  for (const match of text.matchAll(/(?:^|[^\w&])#(\d{1,7})\b/g))
    out.add(Number(match[1]));
  return out;
}

const CLOSING = /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\s*:?\s*#(\d{1,7})\b/gi;

export function closesNumbers(text: string): Set<number> {
  const out = new Set<number>();
  for (const match of text.matchAll(CLOSING)) out.add(Number(match[3]));
  return out;
}

type Signals = {
  query: InvestigationQuery;
  timelineCommits: Map<string, string>;
  resolvedCommits: Map<string, number>;
  pathCommits: Map<string, string[]>;
  relatedNumbers: ReadonlySet<number>;
};

export function scoreCommit(
  commit: CommitSummary,
  signals: Signals,
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const sha = commit.sha.toLowerCase();
  const target = signals.query.number;
  const timeline = signals.timelineCommits.get(sha);
  if (timeline) {
    score += 5;
    reasons.push(`linked from this issue's timeline (${timeline})`);
  }
  if (
    signals.query.shaMentions.some((mention) => sha.startsWith(mention.toLowerCase()))
  ) {
    score += 5;
    reasons.push("SHA mentioned in the issue");
  }
  const resolved = signals.resolvedCommits.get(sha);
  if (resolved !== undefined) {
    score += 3;
    reasons.push(`linked from resolved issue #${resolved}`);
  }
  const refs = referencedNumbers(commit.message);
  if (refs.has(target)) {
    score += 5;
    reasons.push(`message references #${target}`);
  }
  const related = [...refs].filter((n) => signals.relatedNumbers.has(n));
  if (related.length > 0) {
    score += 2;
    reasons.push(`message references related issue #${related[0]}`);
  }
  const paths = signals.pathCommits.get(sha) ?? [];
  if (paths.length > 0) {
    score += 2 * Math.min(2, paths.length);
    reasons.push(`changed ${paths.slice(0, 2).join(", ")}`);
  }
  const overlap = keywordOverlap(signals.query.keywords, commit.message);
  if (overlap.length > 0) {
    score += Math.min(3, overlap.length * 0.5);
    reasons.push(`shares terms: ${overlap.slice(0, 4).join(", ")}`);
  }
  return { score, reasons };
}

export function scorePullRequest(
  pr: PullRequestSummary,
  files: readonly string[],
  signals: {
    query: InvestigationQuery;
    timelinePrs: Map<number, string>;
    resolvedPrs: Map<number, number>;
    relevantPaths: ReadonlySet<string>;
    relatedNumbers: ReadonlySet<number>;
  },
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const target = signals.query.number;
  const text = `${pr.title}\n${pr.body}`;
  const timeline = signals.timelinePrs.get(pr.number);
  if (timeline) {
    score += 5;
    reasons.push(`linked from this issue's timeline (${timeline})`);
  }
  if (signals.query.issueRefs.includes(pr.number)) {
    score += 4;
    reasons.push("mentioned in the issue");
  }
  const resolved = signals.resolvedPrs.get(pr.number);
  if (resolved !== undefined) {
    score += 3;
    reasons.push(`linked from resolved issue #${resolved}`);
  }
  if (closesNumbers(text).has(target)) {
    score += 5;
    reasons.push(`says it closes #${target}`);
  } else if (referencedNumbers(text).has(target)) {
    score += 3;
    reasons.push(`references #${target}`);
  }
  const related = [...referencedNumbers(text)].filter((n) =>
    signals.relatedNumbers.has(n),
  );
  if (related.length > 0) {
    score += 2;
    reasons.push(`references related issue #${related[0]}`);
  }
  const touched = files.filter((file) => signals.relevantPaths.has(file));
  if (touched.length > 0) {
    score += 2 * Math.min(2, touched.length);
    reasons.push(`changed ${touched.slice(0, 2).join(", ")}`);
  }
  const overlap = keywordOverlap(signals.query.keywords, text);
  if (overlap.length > 0) {
    score += Math.min(3, overlap.length * 0.5);
    reasons.push(`shares terms: ${overlap.slice(0, 4).join(", ")}`);
  }
  return { score, reasons };
}

/** Minimum score for a candidate that is only keyword-similar. */
export const MIN_HISTORY_SCORE = 1.5;

export async function gatherHistory(
  source: HistorySource,
  query: InvestigationQuery,
  context: {
    relevantPaths: readonly string[];
    /** Related issues closed as completed, most relevant first. */
    resolvedIssueNumbers: readonly number[];
    relatedNumbers: readonly number[];
  },
  limits: HistoryLimits = DEFAULT_HISTORY_LIMITS,
): Promise<GatheredHistory> {
  const notes: string[] = [];
  const relatedNumbers = new Set(context.relatedNumbers);

  const timeline = await optional(
    notes,
    "The issue timeline",
    () => source.listTimeline(query.number),
    [],
  );
  const timelineCommits = new Map<string, string>();
  const timelinePrs = new Map<number, string>();
  for (const ref of timeline) {
    if (ref.kind === "commit") timelineCommits.set(ref.sha.toLowerCase(), ref.event);
    else if (ref.number !== query.number) timelinePrs.set(ref.number, ref.event);
  }

  const resolvedCommits = new Map<string, number>();
  const resolvedPrs = new Map<number, number>();
  for (const number of context.resolvedIssueNumbers.slice(0, limits.resolvedTimelines)) {
    const refs = await optional(
      notes,
      `The timeline of issue #${number}`,
      () => source.listTimeline(number),
      [],
    );
    for (const ref of refs) {
      if (ref.kind === "commit" && !resolvedCommits.has(ref.sha.toLowerCase())) {
        resolvedCommits.set(ref.sha.toLowerCase(), number);
      } else if (ref.kind === "pull_request" && !resolvedPrs.has(ref.number)) {
        resolvedPrs.set(ref.number, number);
      }
    }
  }

  // Commits: recent ones, plus those that changed the most relevant files.
  const commitPool = new Map<string, CommitSummary>();
  const pathCommits = new Map<string, string[]>();
  for (const commit of await optional(
    notes,
    "Recent commits",
    () => source.listCommits({ perPage: 100 }),
    [],
  )) {
    commitPool.set(commit.sha.toLowerCase(), commit);
  }
  for (const path of context.relevantPaths.slice(0, limits.pathHistories)) {
    const commits = await optional(
      notes,
      `The history of ${path}`,
      () => source.listCommits({ path, perPage: 10 }),
      [],
    );
    for (const commit of commits) {
      const sha = commit.sha.toLowerCase();
      commitPool.set(sha, commit);
      pathCommits.set(sha, [...(pathCommits.get(sha) ?? []), path]);
    }
  }
  const signals = {
    query,
    timelineCommits,
    resolvedCommits,
    pathCommits,
    relatedNumbers,
  };
  // Linked commits that are not among the recent ones are fetched directly.
  const linkedShas = [
    ...timelineCommits.keys(),
    ...resolvedCommits.keys(),
    ...query.shaMentions.map((sha) => sha.toLowerCase()),
  ].filter((sha) => ![...commitPool.keys()].some((known) => known.startsWith(sha)));
  const fetched = new Map<string, CommitDetail>();
  for (const sha of [...new Set(linkedShas)].slice(0, 4)) {
    const detail = await optional(
      notes,
      `Commit ${sha.slice(0, 12)}`,
      () => source.getCommit(sha),
      null,
    );
    if (detail) {
      commitPool.set(detail.sha.toLowerCase(), detail);
      fetched.set(detail.sha.toLowerCase(), detail);
    }
  }

  const rankedCommits = [...commitPool.values()]
    .map((commit) => ({ commit, ...scoreCommit(commit, signals) }))
    .filter((entry) => entry.score >= MIN_HISTORY_SCORE)
    .sort(
      (a, b) =>
        b.score - a.score || (b.commit.date ?? "").localeCompare(a.commit.date ?? ""),
    )
    .slice(0, limits.commits);
  for (const entry of rankedCommits) {
    const sha = entry.commit.sha.toLowerCase();
    const detail =
      fetched.get(sha) ??
      (await optional(
        notes,
        `Commit ${sha.slice(0, 12)}`,
        () => source.getCommit(sha),
        null,
      ));
    if (detail) entry.commit = detail;
  }

  // Pull requests: recent ones, plus any linked from timelines.
  const prPool = new Map<number, PullRequestSummary>();
  for (const pr of await optional(
    notes,
    "Recent pull requests",
    () => source.listPullRequests(100),
    [],
  )) {
    prPool.set(pr.number, pr);
  }
  const linkedPrs = [
    ...timelinePrs.keys(),
    ...resolvedPrs.keys(),
    ...query.issueRefs,
  ].filter((number) => !prPool.has(number));
  for (const number of [...new Set(linkedPrs)].slice(0, 4)) {
    let pr: PullRequestSummary | null = null;
    try {
      pr = await source.getPullRequest(number);
    } catch (error) {
      // An issue number mentioned in the text is often not a pull request.
      if (!(error instanceof GitHubApiError)) throw error;
      if (error.status !== 404) {
        notes.push(
          `Pull request #${number} could not be read from GitHub (HTTP ${error.status}).`,
        );
      }
    }
    if (pr) prPool.set(pr.number, pr);
  }
  const prSignals = {
    query,
    timelinePrs,
    resolvedPrs,
    relevantPaths: new Set(context.relevantPaths),
    relatedNumbers,
  };
  const prCandidates = [...prPool.values()]
    .map((pullRequest) => ({
      pullRequest,
      files: [] as string[],
      ...scorePullRequest(pullRequest, [], prSignals),
    }))
    .filter((entry) => entry.score > 0 || context.relevantPaths.length > 0)
    .sort((a, b) => b.score - a.score || b.pullRequest.number - a.pullRequest.number)
    .slice(0, limits.pullRequests + 3);
  // Changed files can only add evidence, so the top candidates are re-scored with them.
  for (const entry of prCandidates) {
    entry.files = await optional(
      notes,
      `Files of pull request #${entry.pullRequest.number}`,
      () => source.listPullRequestFiles(entry.pullRequest.number, 100),
      [],
    );
    Object.assign(entry, scorePullRequest(entry.pullRequest, entry.files, prSignals));
  }
  const rankedPrs = prCandidates
    .filter((entry) => entry.score >= MIN_HISTORY_SCORE)
    .sort((a, b) => b.score - a.score || b.pullRequest.number - a.pullRequest.number)
    .slice(0, limits.pullRequests);

  return {
    commits: rankedCommits,
    pullRequests: rankedPrs,
    notes: [...new Set(notes)],
  };
}
