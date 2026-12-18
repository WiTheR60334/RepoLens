import "server-only";

import type { RetrievalSignals } from "@/server/db/schema";

/*
 * Combines the retrieval lists into one candidate ranking with weighted
 * Reciprocal Rank Fusion (RRF), then adds small, bounded boosts from
 * metadata. Fusing ranks rather than raw scores avoids comparing cosine
 * similarities with full-text scores, which live on different scales.
 *
 * A high fused score only nominates a candidate for the model to judge. It
 * is never treated as proof of duplication.
 */

export type VectorHit = { issueId: number; similarity: number };
export type KeywordHit = { issueId: number; score: number };

export type CandidateMetadata = {
  issueId: number;
  labels: readonly string[];
  /** Components extracted by an earlier triage of the candidate, if any. */
  components: readonly string[];
};

export type FusionInput = {
  vector: readonly VectorHit[];
  keyword: readonly KeywordHit[];
  /** Candidates whose text contains one of the issue's error messages verbatim. */
  errorMatches: readonly number[];
  metadata: ReadonlyMap<number, CandidateMetadata>;
  issueLabels: readonly string[];
  issueComponents: readonly string[];
};

export type FusionOptions = {
  k: number;
  vectorWeight: number;
  keywordWeight: number;
  errorMatchWeight: number;
  /** Added per shared non-generic label, at most twice. */
  labelBoost: number;
  /** Added per shared component, at most twice. */
  componentBoost: number;
  limit: number;
};

export const DEFAULT_FUSION_OPTIONS: FusionOptions = {
  k: 60,
  vectorWeight: 1,
  keywordWeight: 1,
  errorMatchWeight: 1,
  labelBoost: 0.002,
  componentBoost: 0.004,
  limit: 8,
};

/** Labels nearly every issue of a kind carries; sharing them says nothing. */
const GENERIC_LABELS = new Set([
  "bug",
  "enhancement",
  "feature",
  "question",
  "documentation",
  "docs",
  "help wanted",
  "good first issue",
  "triage",
  "needs triage",
  "duplicate",
  "invalid",
  "wontfix",
]);

const lower = (values: readonly string[]) => values.map((v) => v.trim().toLowerCase());

function shared(a: readonly string[], b: readonly string[]): string[] {
  const right = new Set(lower(b));
  return [...new Set(lower(a))].filter((value) => value !== "" && right.has(value));
}

export type FusedCandidate = { issueId: number; signals: RetrievalSignals };

export function fuseCandidates(
  input: FusionInput,
  options: FusionOptions = DEFAULT_FUSION_OPTIONS,
): FusedCandidate[] {
  const byId = new Map<number, RetrievalSignals>();
  const entry = (issueId: number): RetrievalSignals => {
    let signals = byId.get(issueId);
    if (!signals) {
      signals = {
        vectorSimilarity: null,
        vectorRank: null,
        keywordRank: null,
        keywordScore: null,
        errorMessageMatch: false,
        sharedLabels: [],
        sharedComponents: [],
        fusedScore: 0,
      };
      byId.set(issueId, signals);
    }
    return signals;
  };

  input.vector.forEach((hit, index) => {
    const signals = entry(hit.issueId);
    if (signals.vectorRank !== null) return;
    signals.vectorRank = index + 1;
    signals.vectorSimilarity = hit.similarity;
    signals.fusedScore += options.vectorWeight / (options.k + index + 1);
  });
  input.keyword.forEach((hit, index) => {
    const signals = entry(hit.issueId);
    if (signals.keywordRank !== null) return;
    signals.keywordRank = index + 1;
    signals.keywordScore = hit.score;
    signals.fusedScore += options.keywordWeight / (options.k + index + 1);
  });
  for (const issueId of new Set(input.errorMatches)) {
    const signals = entry(issueId);
    signals.errorMessageMatch = true;
    signals.fusedScore += options.errorMatchWeight / (options.k + 1);
  }

  for (const [issueId, signals] of byId) {
    const meta = input.metadata.get(issueId);
    if (!meta) continue;
    signals.sharedLabels = shared(input.issueLabels, meta.labels).filter(
      (label) => !GENERIC_LABELS.has(label),
    );
    signals.sharedComponents = shared(input.issueComponents, meta.components);
    signals.fusedScore +=
      Math.min(2, signals.sharedLabels.length) * options.labelBoost +
      Math.min(2, signals.sharedComponents.length) * options.componentBoost;
  }

  return [...byId.entries()]
    .map(([issueId, signals]) => ({
      issueId,
      signals: { ...signals, fusedScore: Number(signals.fusedScore.toFixed(6)) },
    }))
    .sort(
      (a, b) =>
        b.signals.fusedScore - a.signals.fusedScore ||
        (b.signals.vectorSimilarity ?? -1) - (a.signals.vectorSimilarity ?? -1) ||
        a.issueId - b.issueId,
    )
    .slice(0, options.limit);
}
