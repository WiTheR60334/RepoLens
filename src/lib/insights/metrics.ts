/**
 * Stage 6: engineering intelligence metrics.
 *
 * Pure functions that turn rows read from the RepoLens database into the
 * numbers the Insights dashboard shows. Nothing here reads the database or
 * the clock: the loader passes the rows and `now` in, so every metric is
 * reproducible from stored data and unit-tested. A rate whose denominator is
 * zero is `null` ("no data yet"), never 0%.
 */

export const INSIGHT_CATEGORIES = [
  "bug",
  "feature_request",
  "documentation",
  "question",
  "other",
] as const;
export type InsightCategory = (typeof INSIGHT_CATEGORIES)[number];

/** One mirrored issue with the result of its latest completed triage. */
export type IssueFact = {
  id: number;
  repositoryId: number;
  number: number;
  title: string;
  state: "open" | "closed";
  htmlUrl: string;
  createdAt: Date;
  closedAt: Date | null;
  /** Null when the issue has no completed triage with a category. */
  category: InsightCategory | null;
  components: string[];
  errorMessages: string[];
  duplicateStatus: string | null;
};

/** A duplicate verdict from the latest completed triage run of `issueId`. */
export type SuggestionFact = {
  id: number;
  issueId: number;
  candidateIssueId: number;
  verdict: "duplicate" | "related" | "not_related" | "insufficient_evidence";
};

/** A person's decision on a pair, with the verdict of the suggestion reviewed. */
export type ReviewFact = {
  issueId: number;
  candidateIssueId: number;
  decision: "confirmed" | "rejected";
  /** Null when the reviewed suggestion was deleted. */
  suggestionVerdict: SuggestionFact["verdict"] | null;
};

/**
 * One reopen: a GitHub "reopened" issue event read by the history sync
 * (`source: "event"`), or an `issues.reopened` webhook delivery RepoLens
 * processed (`source: "webhook"`, the default).
 */
export type ReopenFact = {
  repositoryId: number;
  /** From the event or the stored payload; null if the payload was not kept. */
  issueNumber: number | null;
  /** When it happened (event) or was received (webhook). */
  receivedAt: Date;
  source?: "event" | "webhook";
};

/** A webhook and the event it reported are this close in time at most. */
export const REOPEN_MATCH_WINDOW_MS = 10 * 60 * 1000;

/**
 * Reopens counted once: GitHub's events are the record, and a webhook
 * delivery counts only when no event for the same issue is within
 * REOPEN_MATCH_WINDOW_MS of it (a reopen the history sync has not read yet).
 * Each event absorbs at most one webhook.
 */
export function mergeReopens(reopens: readonly ReopenFact[]): ReopenFact[] {
  const events = reopens.filter((fact) => fact.source === "event");
  const used = new Set<ReopenFact>();
  const kept: ReopenFact[] = [...events];
  const webhooks = reopens
    .filter((fact) => fact.source !== "event")
    .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  for (const webhook of webhooks) {
    const match =
      webhook.issueNumber === null
        ? undefined
        : events.find(
            (event) =>
              !used.has(event) &&
              event.repositoryId === webhook.repositoryId &&
              event.issueNumber === webhook.issueNumber &&
              Math.abs(event.receivedAt.getTime() - webhook.receivedAt.getTime()) <=
                REOPEN_MATCH_WINDOW_MS,
          );
    if (match) used.add(match);
    else kept.push(webhook);
  }
  return kept;
}

export type InvestigationFact = {
  id: number;
  issueId: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  evidenceSufficiency: "sufficient" | "partial" | "insufficient" | null;
  confidence: "low" | "medium" | "high" | null;
  /** Paths of `relevantFiles` in the validated report. */
  relevantFilePaths: string[];
  citationsChecked: number | null;
  citationsRemoved: number | null;
};

/** `ai_calls` grouped by purpose and status, summed in SQL. */
export type AiCallGroup = {
  purpose: string;
  status: "ok" | "cached" | "error";
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Sum and count of non-null latencies, so averages combine correctly. */
  latencyMsSum: number;
  latencyCount: number;
};

export type InsightsInput = {
  now: Date;
  issues: IssueFact[];
  suggestions: SuggestionFact[];
  reviews: ReviewFact[];
  reopens: ReopenFact[];
  investigations: InvestigationFact[];
  aiCalls: AiCallGroup[];
  /** Stage 7: people's accuracy reviews of classifications and investigations. */
  accuracyReviews?: AccuracyReviewFact[];
  /** Repositories in scope whose history (issue events) has been read at least once. */
  historyReadRepositories?: number;
  /** Repositories in scope. */
  repositoriesInScope?: number;
  /** Weeks shown in trend charts, ending with the week that contains `now`. */
  weeks?: number;
};

/** One person's accuracy review of one AI result (ai_feedback). */
export type AccuracyReviewFact = {
  target: "classification" | "investigation";
  verdict: "accurate" | "partially_accurate" | "inaccurate";
  /** Prompt version of the reviewed result, from the stored snapshot. */
  promptVersion: string | null;
  correctedCategory: string | null;
  correctedPriority: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TREND_WEEKS = 12;

/** `part / whole`, or null when there is nothing to divide by. */
export function rate(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Lower case, trimmed, inner whitespace collapsed; "" for blank text. */
export function normalizeLabel(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

// ---------------------------------------------------------------------------
// Counts and categories

export type IssueTotals = {
  total: number;
  open: number;
  closed: number;
  triaged: number;
  untriaged: number;
};

export function countIssues(issues: readonly IssueFact[]): IssueTotals {
  let open = 0;
  let triaged = 0;
  for (const issue of issues) {
    if (issue.state === "open") open += 1;
    if (issue.category !== null) triaged += 1;
  }
  return {
    total: issues.length,
    open,
    closed: issues.length - open,
    triaged,
    untriaged: issues.length - triaged,
  };
}

export type CategoryCount = {
  category: InsightCategory;
  total: number;
  open: number;
};

/** Every category in a fixed order (so colours never move), zeros included. */
export function countByCategory(issues: readonly IssueFact[]): CategoryCount[] {
  const counts = new Map<InsightCategory, CategoryCount>(
    INSIGHT_CATEGORIES.map((category) => [category, { category, total: 0, open: 0 }]),
  );
  for (const issue of issues) {
    if (issue.category === null) continue;
    const entry = counts.get(issue.category);
    if (!entry) continue;
    entry.total += 1;
    if (issue.state === "open") entry.open += 1;
  }
  return [...counts.values()];
}

// ---------------------------------------------------------------------------
// Duplicate clusters

export type ClusterIssue = Pick<
  IssueFact,
  "id" | "repositoryId" | "number" | "title" | "state" | "htmlUrl"
>;

export type DuplicateCluster = {
  issues: ClusterIssue[];
  /** Links a person confirmed. */
  confirmedLinks: number;
  /** Links the model called "duplicate" that nobody has reviewed yet. */
  suggestedLinks: number;
  /** True when every link in the cluster was confirmed by a person. */
  confirmed: boolean;
  openCount: number;
};

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Groups issues into clusters of potential duplicates. A link is either a
 * person's confirmation, or a "duplicate" verdict from the latest triage that
 * no person rejected (a rejection of the pair in either direction removes
 * it). Clusters are the connected components of those links with two or
 * more issues, largest first. "related" verdicts are not links.
 */
export function clusterDuplicates(
  issues: readonly IssueFact[],
  suggestions: readonly SuggestionFact[],
  reviews: readonly ReviewFact[],
): DuplicateCluster[] {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const rejected = new Set<string>();
  const confirmed = new Set<string>();
  for (const review of reviews) {
    const key = pairKey(review.issueId, review.candidateIssueId);
    if (review.decision === "rejected") rejected.add(key);
    else confirmed.add(key);
  }
  // A rejection wins over a confirmation of the reverse pair: the person
  // said no, so the link is not shown as settled.
  for (const key of rejected) confirmed.delete(key);

  const links = new Map<string, "confirmed" | "suggested">();
  for (const key of confirmed) links.set(key, "confirmed");
  for (const suggestion of suggestions) {
    if (suggestion.verdict !== "duplicate") continue;
    const key = pairKey(suggestion.issueId, suggestion.candidateIssueId);
    if (rejected.has(key) || links.has(key)) continue;
    links.set(key, "suggested");
  }

  // Union-find over issue IDs that appear in a link and are in scope.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let node = x;
    while (node !== root) {
      const next = parent.get(node)!;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const inScope: [number, number, "confirmed" | "suggested"][] = [];
  for (const [key, kind] of links) {
    const [a, b] = key.split(":").map(Number) as [number, number];
    if (!byId.has(a) || !byId.has(b)) continue;
    inScope.push([a, b, kind]);
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  const groups = new Map<
    number,
    { ids: Set<number>; confirmed: number; suggested: number }
  >();
  for (const [a, b, kind] of inScope) {
    const root = find(a);
    const group = groups.get(root) ?? { ids: new Set(), confirmed: 0, suggested: 0 };
    group.ids.add(a);
    group.ids.add(b);
    if (kind === "confirmed") group.confirmed += 1;
    else group.suggested += 1;
    groups.set(root, group);
  }

  return [...groups.values()]
    .map((group) => {
      const members = [...group.ids]
        .map((id) => byId.get(id)!)
        .sort((x, y) => x.number - y.number)
        .map(({ id, repositoryId, number, title, state, htmlUrl }) => ({
          id,
          repositoryId,
          number,
          title,
          state,
          htmlUrl,
        }));
      return {
        issues: members,
        confirmedLinks: group.confirmed,
        suggestedLinks: group.suggested,
        confirmed: group.suggested === 0,
        openCount: members.filter((issue) => issue.state === "open").length,
      };
    })
    .sort(
      (x, y) =>
        y.issues.length - x.issues.length ||
        y.openCount - x.openCount ||
        x.issues[0]!.number - y.issues[0]!.number,
    );
}

// ---------------------------------------------------------------------------
// Issue age

export type AgeBucket = {
  key: string;
  label: string;
  /** Axis label. */
  shortLabel: string;
  minDays: number;
  maxDays: number | null;
};

/** Half-open ranges in days: [minDays, maxDays). */
export const AGE_BUCKETS: readonly AgeBucket[] = [
  { key: "lt1d", label: "Under 1 day", shortLabel: "<1 d", minDays: 0, maxDays: 1 },
  { key: "1to7d", label: "1–7 days", shortLabel: "1–7 d", minDays: 1, maxDays: 7 },
  { key: "7to30d", label: "7–30 days", shortLabel: "7–30 d", minDays: 7, maxDays: 30 },
  {
    key: "30to90d",
    label: "30–90 days",
    shortLabel: "30–90 d",
    minDays: 30,
    maxDays: 90,
  },
  {
    key: "90to365d",
    label: "90 days–1 year",
    shortLabel: "90 d–1 y",
    minDays: 90,
    maxDays: 365,
  },
  { key: "gt1y", label: "Over 1 year", shortLabel: ">1 y", minDays: 365, maxDays: null },
];

export function ageInDays(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / DAY_MS);
}

export function ageBucketKey(days: number): string {
  for (const bucket of AGE_BUCKETS) {
    if (days >= bucket.minDays && (bucket.maxDays === null || days < bucket.maxDays)) {
      return bucket.key;
    }
  }
  return AGE_BUCKETS[0]!.key;
}

export type AgeDistribution = {
  /** Open issues by how long they have been open. */
  buckets: { key: string; label: string; shortLabel: string; count: number }[];
  openCount: number;
  medianOpenAgeDays: number | null;
  oldestOpen:
    (Pick<IssueFact, "number" | "title" | "htmlUrl"> & { ageDays: number }) | null;
  /** Closed issues: days from creation to close. */
  medianDaysToClose: number | null;
};

export function ageDistribution(
  issues: readonly IssueFact[],
  now: Date,
): AgeDistribution {
  const counts = new Map(AGE_BUCKETS.map((bucket) => [bucket.key, 0]));
  const openAges: number[] = [];
  let oldest: AgeDistribution["oldestOpen"] = null;
  const closeTimes: number[] = [];
  for (const issue of issues) {
    if (issue.state === "open") {
      const days = ageInDays(issue.createdAt, now);
      openAges.push(days);
      const key = ageBucketKey(days);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (oldest === null || days > oldest.ageDays) {
        oldest = {
          number: issue.number,
          title: issue.title,
          htmlUrl: issue.htmlUrl,
          ageDays: days,
        };
      }
    } else if (issue.closedAt !== null) {
      closeTimes.push(ageInDays(issue.createdAt, issue.closedAt));
    }
  }
  return {
    buckets: AGE_BUCKETS.map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      shortLabel: bucket.shortLabel,
      count: counts.get(bucket.key) ?? 0,
    })),
    openCount: openAges.length,
    medianOpenAgeDays: median(openAges),
    oldestOpen: oldest,
    medianDaysToClose: median(closeTimes),
  };
}

// ---------------------------------------------------------------------------
// Weekly trends

/** Monday 00:00 UTC of the week containing `date`. */
export function startOfUtcWeek(date: Date): Date {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const offset = (day.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(day.getTime() - offset * DAY_MS);
}

/** Week starts, oldest first, ending with the week that contains `now`. */
export function weekStarts(now: Date, weeks: number): Date[] {
  const last = startOfUtcWeek(now).getTime();
  return Array.from(
    { length: weeks },
    (_, i) => new Date(last - (weeks - 1 - i) * 7 * DAY_MS),
  );
}

/** Counts dates per week; dates outside the window are ignored. */
export function bucketByWeek(dates: readonly Date[], starts: readonly Date[]): number[] {
  const counts = starts.map(() => 0);
  if (starts.length === 0) return counts;
  const first = starts[0]!.getTime();
  const end = starts[starts.length - 1]!.getTime() + 7 * DAY_MS;
  for (const date of dates) {
    const t = date.getTime();
    if (t < first || t >= end) continue;
    const index = Math.floor((t - first) / (7 * DAY_MS));
    counts[index]! += 1;
  }
  return counts;
}

export type WeeklyPoint = {
  /** ISO date (YYYY-MM-DD) of the week's Monday, UTC. */
  weekStart: string;
  opened: number;
  closed: number;
  reopened: number;
};

export type ReopenTrend = {
  weeks: WeeklyPoint[];
  /** All reopens in scope, any date (events, plus webhooks not yet matched by one). */
  reopenEvents: number;
  /** How many of them came from GitHub's issue events (the history sync). */
  reopensFromEvents: number;
  /** Repositories whose issue events have been read, of those in scope (computeInsights). */
  historyRead?: { repositories: number; total: number };
  /** Distinct issues reopened at least once. */
  reopenedIssues: number;
  /** Issues that were ever closed: closed now, or reopened since. */
  everClosedIssues: number;
  /** reopenedIssues / everClosedIssues. */
  reopenRate: number | null;
  /** The issues reopened most often. */
  mostReopened: {
    repositoryId: number;
    number: number;
    title: string | null;
    htmlUrl: string | null;
    reopens: number;
  }[];
};

export function reopenTrend(
  issues: readonly IssueFact[],
  reopens: readonly ReopenFact[],
  now: Date,
  weeks: number = DEFAULT_TREND_WEEKS,
): ReopenTrend {
  reopens = mergeReopens(reopens);
  const starts = weekStarts(now, weeks);
  const opened = bucketByWeek(
    issues.map((issue) => issue.createdAt),
    starts,
  );
  const closed = bucketByWeek(
    issues.flatMap((issue) =>
      issue.state === "closed" && issue.closedAt ? [issue.closedAt] : [],
    ),
    starts,
  );
  const reopened = bucketByWeek(
    reopens.map((event) => event.receivedAt),
    starts,
  );

  const byKey = new Map(
    issues.map((issue) => [`${issue.repositoryId}#${issue.number}`, issue]),
  );
  const perIssue = new Map<string, number>();
  for (const event of reopens) {
    if (event.issueNumber === null) continue;
    const key = `${event.repositoryId}#${event.issueNumber}`;
    perIssue.set(key, (perIssue.get(key) ?? 0) + 1);
  }
  const everClosed = new Set<string>(perIssue.keys());
  for (const issue of issues) {
    if (issue.state === "closed") everClosed.add(`${issue.repositoryId}#${issue.number}`);
  }
  const mostReopened = [...perIssue.entries()]
    .map(([key, count]) => {
      const issue = byKey.get(key);
      const [repositoryId, number] = key.split("#").map(Number) as [number, number];
      return {
        repositoryId,
        number,
        title: issue?.title ?? null,
        htmlUrl: issue?.htmlUrl ?? null,
        reopens: count,
      };
    })
    .sort((a, b) => b.reopens - a.reopens || a.number - b.number)
    .slice(0, 5);

  return {
    weeks: starts.map((start, i) => ({
      weekStart: start.toISOString().slice(0, 10),
      opened: opened[i]!,
      closed: closed[i]!,
      reopened: reopened[i]!,
    })),
    reopenEvents: reopens.length,
    reopensFromEvents: reopens.filter((event) => event.source === "event").length,
    reopenedIssues: perIssue.size,
    everClosedIssues: everClosed.size,
    reopenRate: rate(perIssue.size, everClosed.size),
    mostReopened,
  };
}

// ---------------------------------------------------------------------------
// Affected areas and recurring patterns

/** Oldest first, so a label is always shown as its first issue wrote it. */
function byCreation(issues: readonly IssueFact[]): IssueFact[] {
  return [...issues].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
  );
}

/**
 * The repository area of a file: its directory, cut to the first two
 * levels ("src/server/db/client.ts" → "src/server"). Files at the root are
 * the area "/".
 */
export function areaOfPath(path: string, depth = 2): string {
  const parts = path.replace(/^\/+/, "").split("/").filter(Boolean);
  const dirs = parts.slice(0, -1);
  if (dirs.length === 0) return "/";
  return dirs.slice(0, depth).join("/");
}

/** Only the latest completed investigation of each issue. */
export function latestCompletedInvestigations(
  investigations: readonly InvestigationFact[],
): InvestigationFact[] {
  const latest = new Map<number, InvestigationFact>();
  for (const run of investigations) {
    if (run.status !== "completed") continue;
    const current = latest.get(run.issueId);
    if (
      !current ||
      run.createdAt > current.createdAt ||
      (run.createdAt.getTime() === current.createdAt.getTime() && run.id > current.id)
    ) {
      latest.set(run.issueId, run);
    }
  }
  return [...latest.values()];
}

/** An issue by repository and number (numbers repeat across repositories). */
export type IssueRef = { repositoryId: number; number: number };

function issueRefs(members: readonly IssueFact[]): IssueRef[] {
  return members
    .map((issue) => ({ repositoryId: issue.repositoryId, number: issue.number }))
    .sort((a, b) => a.repositoryId - b.repositoryId || a.number - b.number);
}

export type AreaCount = {
  /** Display label (area path, or the component as first written). */
  label: string;
  /** Distinct issues. */
  issues: number;
  openIssues: number;
  issueRefs: IssueRef[];
};

function countLabels(
  issues: readonly IssueFact[],
  labelsOf: (issue: IssueFact) => string[],
): AreaCount[] {
  const groups = new Map<string, { label: string; ids: Set<number> }>();
  for (const issue of byCreation(issues)) {
    const seen = new Set<string>();
    for (const raw of labelsOf(issue)) {
      const key = normalizeLabel(raw);
      if (key === "" || seen.has(key)) continue;
      seen.add(key);
      const group = groups.get(key) ?? {
        label: raw.trim().replace(/\s+/g, " "),
        ids: new Set(),
      };
      group.ids.add(issue.id);
      groups.set(key, group);
    }
  }
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  return [...groups.values()]
    .map((group) => {
      const members = [...group.ids].map((id) => byId.get(id)!);
      return {
        label: group.label,
        issues: members.length,
        openIssues: members.filter((issue) => issue.state === "open").length,
        issueRefs: issueRefs(members),
      };
    })
    .sort(
      (a, b) =>
        b.issues - a.issues ||
        b.openIssues - a.openIssues ||
        a.label.localeCompare(b.label),
    );
}

/** Code areas cited by each issue's latest completed investigation. */
export function codeAreaCounts(
  issues: readonly IssueFact[],
  investigations: readonly InvestigationFact[],
): AreaCount[] {
  const areasByIssue = new Map<number, string[]>();
  for (const run of latestCompletedInvestigations(investigations)) {
    areasByIssue.set(
      run.issueId,
      run.relevantFilePaths.map((path) => areaOfPath(path)),
    );
  }
  return countLabels(issues, (issue) => areasByIssue.get(issue.id) ?? []);
}

/** Components named by each issue's latest completed triage. */
export function componentCounts(issues: readonly IssueFact[]): AreaCount[] {
  return countLabels(issues, (issue) => issue.components);
}

export type PatternKind = "component" | "error_message" | "code_area";

export type RecurringPattern = {
  kind: PatternKind;
  label: string;
  /** Other wordings grouped under the label (similar-wording grouping). */
  variants: string[];
  issues: number;
  openIssues: number;
  issueRefs: IssueRef[];
  firstSeen: string;
  lastSeen: string;
  /** An issue with this pattern was opened after another one was closed. */
  recurredAfterClose: boolean;
};

/** Words that carry no meaning in a component name. */
const PATTERN_STOP_WORDS = new Set(
  "a an and the of for in on to with by at from or is are be its this that".split(" "),
);

/**
 * The words of a component name, for similar-wording grouping: camelCase and
 * punctuation split, lower case, stop words dropped, a plural "s" removed
 * ("MatrixCells" → matrix, cell).
 */
export function componentTerms(label: string): string[] {
  const words =
    label
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  const terms = words
    .filter((word) => !PATTERN_STOP_WORDS.has(word))
    .map((word) =>
      word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
        ? word.slice(0, -1)
        : word,
    );
  return [...new Set(terms)].sort();
}

/**
 * An error message with its variable parts replaced: numbers, hex IDs and
 * quoted values. "Timeout after 3000ms" and "Timeout after 5000 ms" become
 * the same template; the words around them must still match exactly.
 */
export function errorTemplate(message: string): string {
  return normalizeLabel(
    message
      .replace(/(["'`]).*?\1/g, "<value>")
      .replace(/\b0x[0-9a-f]+\b|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi, "<id>")
      .replace(/\b\d+(?:\.\d+)?(?:\s*(?:ms|s|kb|mb|gb)\b|%)?/gi, "<n>"),
  );
}

/**
 * Whether two labels of the same kind name the same thing. Explainable rules
 * only, no model:
 *  - components: the same words after splitting and plurals, or all words
 *    of one (at least two) inside the other ("matrix cell" and "React matrix
 *    cell"). A single word never absorbs a longer name ("cell" stays apart
 *    from "matrix cell");
 *  - error messages: the same template once numbers, IDs and quoted values
 *    are replaced;
 *  - code areas: exact paths.
 */
export function similarLabels(kind: PatternKind, a: string, b: string): boolean {
  if (normalizeLabel(a) === normalizeLabel(b)) return true;
  if (kind === "code_area") return false;
  if (kind === "error_message") return errorTemplate(a) === errorTemplate(b);
  const ta = componentTerms(a);
  const tb = componentTerms(b);
  if (ta.length === 0 || tb.length === 0) return false;
  const [small, large] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (small.length === large.length) return small.every((term, i) => term === large[i]);
  return small.length >= 2 && small.every((term) => large.includes(term));
}

/**
 * Components, error messages and code areas that two or more distinct
 * issues share. Labels are grouped when similarLabels says they name the
 * same thing (connected groups, so "matrix cell", "React matrix cell" and
 * "MatrixCells" form one pattern); the pattern shows the wording most issues
 * used and lists the others as variants.
 */
export function recurringPatterns(
  issues: readonly IssueFact[],
  investigations: readonly InvestigationFact[],
  minIssues = 2,
): RecurringPattern[] {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const areasByIssue = new Map<number, string[]>();
  for (const run of latestCompletedInvestigations(investigations)) {
    areasByIssue.set(
      run.issueId,
      run.relevantFilePaths.map((path) => areaOfPath(path)),
    );
  }
  const sources: [PatternKind, (issue: IssueFact) => string[]][] = [
    ["component", (issue) => issue.components],
    ["error_message", (issue) => issue.errorMessages],
    ["code_area", (issue) => areasByIssue.get(issue.id) ?? []],
  ];
  const patterns: RecurringPattern[] = [];
  for (const [kind, labelsOf] of sources) {
    // Distinct wordings (after case and whitespace), oldest issue first.
    const wordings = new Map<string, { label: string; ids: Set<number> }>();
    for (const issue of byCreation(issues)) {
      for (const raw of labelsOf(issue)) {
        const key = normalizeLabel(raw);
        if (key === "") continue;
        const wording = wordings.get(key) ?? {
          label: raw.trim().replace(/\s+/g, " "),
          ids: new Set(),
        };
        wording.ids.add(issue.id);
        wordings.set(key, wording);
      }
    }
    // Union-find over wordings that name the same thing.
    const list = [...wordings.values()];
    const parent = list.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]!]!;
        i = parent[i]!;
      }
      return i;
    };
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (similarLabels(kind, list[i]!.label, list[j]!.label)) {
          parent[find(j)] = find(i);
        }
      }
    }
    const groups = new Map<number, (typeof list)[number][]>();
    list.forEach((wording, i) => {
      const root = find(i);
      groups.set(root, [...(groups.get(root) ?? []), wording]);
    });
    for (const members of groups.values()) {
      const ids = new Set(members.flatMap((wording) => [...wording.ids]));
      if (ids.size < minIssues) continue;
      // The wording most issues used; ties go to the first written.
      const main = members.reduce((best, wording) =>
        wording.ids.size > best.ids.size ? wording : best,
      );
      const issuesOf = [...ids]
        .map((id) => byId.get(id)!)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const recurredAfterClose = issuesOf.some(
        (closed) =>
          closed.closedAt !== null &&
          issuesOf.some(
            (later) => later.id !== closed.id && later.createdAt > closed.closedAt!,
          ),
      );
      patterns.push({
        kind,
        label: main.label,
        variants: members.filter((wording) => wording !== main).map((w) => w.label),
        issues: issuesOf.length,
        openIssues: issuesOf.filter((issue) => issue.state === "open").length,
        issueRefs: issueRefs(issuesOf),
        firstSeen: issuesOf[0]!.createdAt.toISOString(),
        lastSeen: issuesOf[issuesOf.length - 1]!.createdAt.toISOString(),
        recurredAfterClose,
      });
    }
  }
  return patterns.sort(
    (a, b) =>
      b.issues - a.issues ||
      Number(b.recurredAfterClose) - Number(a.recurredAfterClose) ||
      b.lastSeen.localeCompare(a.lastSeen) ||
      a.label.localeCompare(b.label),
  );
}

// ---------------------------------------------------------------------------
// Investigations

export type InvestigationActivity = {
  total: number;
  byStatus: Record<InvestigationFact["status"], number>;
  issuesInvestigated: number;
  /** Investigations started per week (same weeks as the reopen trend). */
  weekly: { weekStart: string; started: number }[];
  /** Completed runs: seconds from start to finish. */
  medianDurationSeconds: number | null;
  /** Completed runs by evidence sufficiency. */
  sufficiency: Record<"sufficient" | "partial" | "insufficient", number>;
  /** Completed runs by confidence after validation. */
  confidence: Record<"low" | "medium" | "high", number>;
  lastStartedAt: string | null;
};

export function investigationActivity(
  investigations: readonly InvestigationFact[],
  now: Date,
  weeks: number = DEFAULT_TREND_WEEKS,
): InvestigationActivity {
  const byStatus = { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0 };
  const sufficiency = { sufficient: 0, partial: 0, insufficient: 0 };
  const confidence = { low: 0, medium: 0, high: 0 };
  const durations: number[] = [];
  const issues = new Set<number>();
  let last: Date | null = null;
  for (const run of investigations) {
    byStatus[run.status] += 1;
    if (last === null || run.createdAt > last) last = run.createdAt;
    if (run.status !== "completed") continue;
    issues.add(run.issueId);
    if (run.evidenceSufficiency) sufficiency[run.evidenceSufficiency] += 1;
    if (run.confidence) confidence[run.confidence] += 1;
    if (run.startedAt && run.finishedAt) {
      durations.push((run.finishedAt.getTime() - run.startedAt.getTime()) / 1000);
    }
  }
  const starts = weekStarts(now, weeks);
  const started = bucketByWeek(
    investigations.map((run) => run.createdAt),
    starts,
  );
  return {
    total: investigations.length,
    byStatus,
    issuesInvestigated: issues.size,
    weekly: starts.map((start, i) => ({
      weekStart: start.toISOString().slice(0, 10),
      started: started[i]!,
    })),
    medianDurationSeconds: median(durations),
    sufficiency,
    confidence,
    lastStartedAt: last?.toISOString() ?? null,
  };
}

// ---------------------------------------------------------------------------
// Human feedback and AI evaluation

export type FeedbackMetrics = {
  reviews: number;
  confirmed: number;
  rejected: number;
  /** Reviews whose suggestion still exists, so the model's verdict is known. */
  scored: number;
  /** The person and the model agreed: confirmed a "duplicate", or rejected anything else. */
  agreed: number;
  agreementRate: number | null;
  /** Of reviewed "duplicate" verdicts, the share a person confirmed. */
  duplicatePrecision: number | null;
  /** "duplicate" or "related" verdicts in latest runs with no decision yet. */
  awaitingReview: number;
};

export function feedbackMetrics(
  suggestions: readonly SuggestionFact[],
  reviews: readonly ReviewFact[],
): FeedbackMetrics {
  let confirmed = 0;
  let scored = 0;
  let agreed = 0;
  let reviewedDuplicates = 0;
  let confirmedDuplicates = 0;
  const reviewed = new Set<string>();
  for (const review of reviews) {
    reviewed.add(`${review.issueId}:${review.candidateIssueId}`);
    if (review.decision === "confirmed") confirmed += 1;
    if (review.suggestionVerdict === null) continue;
    scored += 1;
    const modelSaidDuplicate = review.suggestionVerdict === "duplicate";
    if (modelSaidDuplicate === (review.decision === "confirmed")) agreed += 1;
    if (modelSaidDuplicate) {
      reviewedDuplicates += 1;
      if (review.decision === "confirmed") confirmedDuplicates += 1;
    }
  }
  const awaitingReview = suggestions.filter(
    (s) =>
      (s.verdict === "duplicate" || s.verdict === "related") &&
      !reviewed.has(`${s.issueId}:${s.candidateIssueId}`),
  ).length;
  return {
    reviews: reviews.length,
    confirmed,
    rejected: reviews.length - confirmed,
    scored,
    agreed,
    agreementRate: rate(agreed, scored),
    duplicatePrecision: rate(confirmedDuplicates, reviewedDuplicates),
    awaitingReview,
  };
}

export type AccuracyByVersion = {
  promptVersion: string;
  reviews: number;
  accurate: number;
  accuracyRate: number | null;
};

export type AccuracySummary = {
  reviews: number;
  accurate: number;
  partial: number;
  inaccurate: number;
  /** Reviews that said "accurate", of all reviews. Partly accurate is not accurate. */
  accuracyRate: number | null;
  byPromptVersion: AccuracyByVersion[];
};

export type AccuracyMetrics = {
  classification: AccuracySummary & {
    /** Reviews that gave a different category or priority. */
    categoryCorrections: number;
    priorityCorrections: number;
  };
  investigation: AccuracySummary;
};

function summarize(reviews: readonly AccuracyReviewFact[]): AccuracySummary {
  const count = (verdict: AccuracyReviewFact["verdict"]) =>
    reviews.filter((review) => review.verdict === verdict).length;
  const versions = new Map<string, { reviews: number; accurate: number }>();
  for (const review of reviews) {
    const key = review.promptVersion ?? "unknown";
    const entry = versions.get(key) ?? { reviews: 0, accurate: 0 };
    entry.reviews += 1;
    if (review.verdict === "accurate") entry.accurate += 1;
    versions.set(key, entry);
  }
  const accurate = count("accurate");
  return {
    reviews: reviews.length,
    accurate,
    partial: count("partially_accurate"),
    inaccurate: count("inaccurate"),
    accuracyRate: rate(accurate, reviews.length),
    byPromptVersion: [...versions.entries()]
      .map(([promptVersion, v]) => ({
        promptVersion,
        reviews: v.reviews,
        accurate: v.accurate,
        accuracyRate: rate(v.accurate, v.reviews),
      }))
      .sort(
        (a, b) => b.reviews - a.reviews || a.promptVersion.localeCompare(b.promptVersion),
      ),
  };
}

/** How accurate people found classifications and investigation reports. */
export function accuracyMetrics(reviews: readonly AccuracyReviewFact[]): AccuracyMetrics {
  const classification = reviews.filter((review) => review.target === "classification");
  return {
    classification: {
      ...summarize(classification),
      categoryCorrections: classification.filter((r) => r.correctedCategory !== null)
        .length,
      priorityCorrections: classification.filter((r) => r.correctedPriority !== null)
        .length,
    },
    investigation: summarize(
      reviews.filter((review) => review.target === "investigation"),
    ),
  };
}

export type AiUsageByPurpose = {
  purpose: string;
  calls: number;
  ok: number;
  cached: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  avgLatencyMs: number | null;
};

export type AiEvaluation = {
  calls: number;
  ok: number;
  cached: number;
  errors: number;
  /** errors / all calls. */
  errorRate: number | null;
  /** cached / answered calls (ok + cached). */
  cacheHitRate: number | null;
  inputTokens: number;
  outputTokens: number;
  /** Average latency of model requests that succeeded. */
  avgLatencyMs: number | null;
  byPurpose: AiUsageByPurpose[];
  /** Citation validation over completed investigations. */
  citationsChecked: number;
  citationsRemoved: number;
  citationRemovalRate: number | null;
  /** Triage runs whose overall duplicate finding was insufficient evidence. */
  triageInsufficientRate: number | null;
  /** Completed investigations with insufficient evidence. */
  investigationInsufficientRate: number | null;
};

const PURPOSE_ORDER = ["classify", "judge_duplicates", "embed", "investigate"];

export function aiEvaluation(
  groups: readonly AiCallGroup[],
  issues: readonly IssueFact[],
  investigations: readonly InvestigationFact[],
): AiEvaluation {
  const purposes = new Map<
    string,
    AiUsageByPurpose & { latencySum: number; latencyCount: number }
  >();
  let okLatencySum = 0;
  let okLatencyCount = 0;
  for (const group of groups) {
    const entry = purposes.get(group.purpose) ?? {
      purpose: group.purpose,
      calls: 0,
      ok: 0,
      cached: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      avgLatencyMs: null,
      latencySum: 0,
      latencyCount: 0,
    };
    entry.calls += group.calls;
    if (group.status === "ok") {
      entry.ok += group.calls;
      entry.latencySum += group.latencyMsSum;
      entry.latencyCount += group.latencyCount;
      okLatencySum += group.latencyMsSum;
      okLatencyCount += group.latencyCount;
    } else if (group.status === "cached") entry.cached += group.calls;
    else entry.errors += group.calls;
    entry.inputTokens += group.inputTokens;
    entry.outputTokens += group.outputTokens;
    purposes.set(group.purpose, entry);
  }
  const byPurpose = [...purposes.values()]
    .map(({ latencySum, latencyCount, ...rest }) => ({
      ...rest,
      avgLatencyMs: latencyCount > 0 ? latencySum / latencyCount : null,
    }))
    .sort((a, b) => {
      const ia = PURPOSE_ORDER.indexOf(a.purpose);
      const ib = PURPOSE_ORDER.indexOf(b.purpose);
      return (
        (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) ||
        a.purpose.localeCompare(b.purpose)
      );
    });
  const sum = (pick: (p: AiUsageByPurpose) => number) =>
    byPurpose.reduce((total, p) => total + pick(p), 0);
  const calls = sum((p) => p.calls);
  const ok = sum((p) => p.ok);
  const cached = sum((p) => p.cached);
  const errors = sum((p) => p.errors);

  let checked = 0;
  let removed = 0;
  let completed = 0;
  let insufficient = 0;
  for (const run of investigations) {
    if (run.status !== "completed") continue;
    completed += 1;
    if (run.evidenceSufficiency === "insufficient") insufficient += 1;
    checked += run.citationsChecked ?? 0;
    removed += run.citationsRemoved ?? 0;
  }
  const withFinding = issues.filter((issue) => issue.duplicateStatus !== null);
  const triageInsufficient = withFinding.filter(
    (issue) => issue.duplicateStatus === "insufficient_evidence",
  ).length;

  return {
    calls,
    ok,
    cached,
    errors,
    errorRate: rate(errors, calls),
    cacheHitRate: rate(cached, ok + cached),
    inputTokens: sum((p) => p.inputTokens),
    outputTokens: sum((p) => p.outputTokens),
    avgLatencyMs: okLatencyCount > 0 ? okLatencySum / okLatencyCount : null,
    byPurpose,
    citationsChecked: checked,
    citationsRemoved: removed,
    citationRemovalRate: rate(removed, checked),
    triageInsufficientRate: rate(triageInsufficient, withFinding.length),
    investigationInsufficientRate: rate(insufficient, completed),
  };
}

// ---------------------------------------------------------------------------
// Everything together

export type InsightsSnapshot = {
  generatedAt: string;
  totals: IssueTotals;
  categories: CategoryCount[];
  clusters: DuplicateCluster[];
  age: AgeDistribution;
  reopens: ReopenTrend;
  codeAreas: AreaCount[];
  components: AreaCount[];
  patterns: RecurringPattern[];
  investigations: InvestigationActivity;
  feedback: FeedbackMetrics;
  accuracy: AccuracyMetrics;
  ai: AiEvaluation;
};

export function computeInsights(input: InsightsInput): InsightsSnapshot {
  const weeks = input.weeks ?? DEFAULT_TREND_WEEKS;
  return {
    generatedAt: input.now.toISOString(),
    totals: countIssues(input.issues),
    categories: countByCategory(input.issues),
    clusters: clusterDuplicates(input.issues, input.suggestions, input.reviews),
    age: ageDistribution(input.issues, input.now),
    reopens: {
      ...reopenTrend(input.issues, input.reopens, input.now, weeks),
      historyRead: {
        repositories: input.historyReadRepositories ?? 0,
        total: input.repositoriesInScope ?? 0,
      },
    },
    codeAreas: codeAreaCounts(input.issues, input.investigations),
    components: componentCounts(input.issues),
    patterns: recurringPatterns(input.issues, input.investigations),
    investigations: investigationActivity(input.investigations, input.now, weeks),
    feedback: feedbackMetrics(input.suggestions, input.reviews),
    accuracy: accuracyMetrics(input.accuracyReviews ?? []),
    ai: aiEvaluation(input.aiCalls, input.issues, input.investigations),
  };
}
