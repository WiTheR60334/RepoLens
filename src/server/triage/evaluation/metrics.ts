import "server-only";

/*
 * Metrics for duplicate detection and classification, computed from
 * labelled data only. Pairs are directed from a query issue to an EARLIER
 * issue it duplicates, matching how triage works: a new issue is compared
 * with the issues that existed before it.
 */

export type Pair = readonly [query: number, earlier: number];

const key = ([a, b]: Pair) => `${a}->${b}`;

export type PairMetrics = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  /** null when nothing was predicted (precision is undefined, not 0 or 1). */
  precision: number | null;
  /** null when there are no gold pairs. */
  recall: number | null;
  f1: number | null;
};

const ratio = (num: number, den: number) => (den === 0 ? null : num / den);

export function pairMetrics(
  predicted: readonly Pair[],
  gold: readonly Pair[],
): PairMetrics {
  const goldKeys = new Set(gold.map(key));
  const predictedKeys = new Set(predicted.map(key));
  let tp = 0;
  for (const k of predictedKeys) if (goldKeys.has(k)) tp++;
  const fp = predictedKeys.size - tp;
  const fn = goldKeys.size - tp;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 =
    precision === null || recall === null
      ? null
      : precision + recall === 0
        ? 0
        : (2 * precision * recall) / (precision + recall);
  return {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision,
    recall,
    f1,
  };
}

/**
 * Retrieval recall@k: the share of gold pairs whose earlier issue appears
 * among the first k candidates retrieved for the query issue.
 */
export function recallAtK(
  candidatesByQuery: ReadonlyMap<number, readonly number[]>,
  gold: readonly Pair[],
  k: number,
): number | null {
  if (gold.length === 0) return null;
  let hits = 0;
  for (const [query, earlier] of gold) {
    if ((candidatesByQuery.get(query) ?? []).slice(0, k).includes(earlier)) hits++;
  }
  return hits / gold.length;
}

/** Mean reciprocal rank of the first gold duplicate, over queries that have one. */
export function meanReciprocalRank(
  rankingByQuery: ReadonlyMap<number, readonly number[]>,
  gold: readonly Pair[],
): number | null {
  const goldByQuery = new Map<number, Set<number>>();
  for (const [query, earlier] of gold) {
    const set = goldByQuery.get(query) ?? new Set<number>();
    set.add(earlier);
    goldByQuery.set(query, set);
  }
  if (goldByQuery.size === 0) return null;
  let total = 0;
  for (const [query, expected] of goldByQuery) {
    const ranking = rankingByQuery.get(query) ?? [];
    const index = ranking.findIndex((issue) => expected.has(issue));
    total += index === -1 ? 0 : 1 / (index + 1);
  }
  return total / goldByQuery.size;
}

export type ClassificationMetrics = {
  total: number;
  correct: number;
  accuracy: number | null;
  /** confusion[gold][predicted] = count; "none" when no prediction was made. */
  confusion: Record<string, Record<string, number>>;
  perCategory: Record<string, { precision: number | null; recall: number | null }>;
};

export function classificationMetrics(
  rows: readonly { gold: string; predicted: string | null }[],
): ClassificationMetrics {
  const confusion: Record<string, Record<string, number>> = {};
  let correct = 0;
  for (const { gold, predicted } of rows) {
    const p = predicted ?? "none";
    confusion[gold] ??= {};
    confusion[gold][p] = (confusion[gold][p] ?? 0) + 1;
    if (p === gold) correct++;
  }
  const categories = new Set([
    ...rows.map((r) => r.gold),
    ...rows.flatMap((r) => (r.predicted ? [r.predicted] : [])),
  ]);
  const perCategory: ClassificationMetrics["perCategory"] = {};
  for (const category of categories) {
    const tp = rows.filter((r) => r.gold === category && r.predicted === category).length;
    const predictedCount = rows.filter((r) => r.predicted === category).length;
    const goldCount = rows.filter((r) => r.gold === category).length;
    perCategory[category] = {
      precision: ratio(tp, predictedCount),
      recall: ratio(tp, goldCount),
    };
  }
  return {
    total: rows.length,
    correct,
    accuracy: ratio(correct, rows.length),
    confusion,
    perCategory,
  };
}

/**
 * Gold duplicate pairs from groups: every issue points to each earlier issue
 * in its group. `createdOrder` maps issue number to creation order.
 */
export function goldPairsFromGroups(
  groups: readonly (readonly number[])[],
  createdOrder: ReadonlyMap<number, number>,
): Pair[] {
  const pairs: Pair[] = [];
  for (const group of groups) {
    for (const query of group) {
      for (const earlier of group) {
        if (query === earlier) continue;
        const q = createdOrder.get(query);
        const e = createdOrder.get(earlier);
        if (q !== undefined && e !== undefined && e < q) pairs.push([query, earlier]);
      }
    }
  }
  return pairs;
}

/** Precision and recall for a binary flag (e.g. "insufficient evidence"). */
export function flagMetrics(rows: readonly { gold: boolean; predicted: boolean }[]) {
  const tp = rows.filter((r) => r.gold && r.predicted).length;
  const fp = rows.filter((r) => !r.gold && r.predicted).length;
  const fn = rows.filter((r) => r.gold && !r.predicted).length;
  return {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
}
