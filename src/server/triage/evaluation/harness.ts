import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { AiProviderError } from "@/server/ai/errors";

import {
  aiCalls,
  duplicateSuggestions,
  githubInstallations,
  issues,
  issueTriageRuns,
  repositories,
  type DuplicateSuggestionRow,
  type IssueTriageRunRow,
} from "@/server/db/schema";
import {
  classifyTriageStep,
  embedTriageStep,
  matchTriageStep,
  startTriageRun,
  type TriageDeps,
  type TriageStepOutcome,
} from "@/server/triage/engine";
import type { EvalDataset } from "@/server/triage/evaluation/dataset";
import {
  classificationMetrics,
  flagMetrics,
  goldPairsFromGroups,
  meanReciprocalRank,
  pairMetrics,
  recallAtK,
  type ClassificationMetrics,
  type Pair,
  type PairMetrics,
} from "@/server/triage/evaluation/metrics";
import { issueSnapshotFromGitHub, upsertIssue } from "@/server/triage/issues";
import { requestTriageRun } from "@/server/triage/runs";
import {
  CLASSIFY_PROMPT_VERSION,
  DUPLICATE_PROMPT_VERSION,
  RETRIEVAL_VERSION,
  TRIAGE_PIPELINE_VERSION,
} from "@/server/triage/versions";

/*
 * Runs the real triage pipeline (same engine steps, same SQL retrieval,
 * same prompts and ranking) over a labelled dataset and scores it. Each
 * issue is triaged against the issues opened before it, as if it had just
 * been filed. Results are written to the database like any run, then read
 * back and compared with the labels.
 */

/** GitHub IDs far above real ones, so evaluation rows never collide. */
const EVAL_GITHUB_ID_BASE = 9_000_000_000_000;

export type EvalHarnessOptions = {
  deps: TriageDeps;
  dataset: EvalDataset;
  /** Provider label for the report, e.g. "gemini" or "offline". */
  providerLabel: string;
  /** Waits out a provider pause. Return false to give up instead. */
  waitUntil?: (until: Date) => Promise<boolean>;
  /** Called after each issue, for progress output. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Re-runs a step that threw a retryable provider error (overload, timeout,
   * rate limit) this many times, as the durable workflow's step retries do
   * in production. Default 0. Waits `stepRetryDelayMs` between tries.
   */
  stepRetries?: number;
  stepRetryDelayMs?: number;
  /** Called before each step retry, for the report. */
  onStepRetry?: () => void;
};

export type ThresholdPoint = { threshold: number } & PairMetrics;

export type EvalReport = {
  dataset: { name: string; version: number; issues: number; goldPairs: number };
  provider: string;
  models: { classify: string; duplicate: string; embedding: string };
  versions: {
    pipeline: string;
    classifyPrompt: string;
    duplicatePrompt: string;
    retrieval: string;
  };
  candidateLimit: number;
  createdAt: string;
  duplicates: {
    /** Pairs the pipeline marked "duplicate". */
    strict: PairMetrics;
    /** Pairs marked "duplicate" or "related", against duplicate labels. */
    lenient: PairMetrics;
    retrievalRecallAtK: number | null;
    retrievalRecallAt3: number | null;
    finalRankingMrr: number | null;
    hardNegativesPredictedDuplicate: number;
    hardNegativesRetrieved: number;
    hardNegativePairs: number;
    relatedPredictedDuplicate: number;
    relatedPairs: number;
    /** Queries with no earlier duplicate that still got a "duplicate" suggestion. */
    queriesWithoutDuplicateFlagged: number;
    queriesWithoutDuplicate: number;
  };
  /** Similarity-only baseline: top-1 retrieved candidate above a cosine threshold. */
  similarityBaseline: ThresholdPoint[];
  insufficientEvidence: ReturnType<typeof flagMetrics>;
  classification: ClassificationMetrics;
  /**
   * Every judged pair and every labelled pair, by gold type (rows) and the
   * pipeline's verdict (columns). "not_retrieved" counts labelled pairs whose
   * earlier issue never reached the judge.
   */
  verdictConfusion: Record<PairGoldType, Record<PairOutcome, number>>;
  /** Strict "duplicate" verdict against duplicate labels, over judged pairs. */
  binaryConfusion: {
    truePositives: number;
    falsePositives: number;
    falseNegatives: number;
    trueNegatives: number;
  };
  judgedPairs: number;
  usage: {
    providerRequests: number;
    cachedAnswers: number;
    errors: number;
    inputTokens: number;
    outputTokens: number;
    /** Steps re-run after the gateway's own retries gave up (workflow-style retries). */
    stepRetries: number;
    /** Calls by purpose, outcome and error code, from ai_calls. */
    breakdown: UsageRow[];
  };
  failures: { issue: number; error: string }[];
};

export const PAIR_GOLD_TYPES = [
  "duplicate",
  "related",
  "hard_negative",
  "unlabelled",
] as const;
export type PairGoldType = (typeof PAIR_GOLD_TYPES)[number];
export const PAIR_OUTCOMES = [
  "duplicate",
  "related",
  "not_related",
  "insufficient_evidence",
  "not_retrieved",
] as const;
export type PairOutcome = (typeof PAIR_OUTCOMES)[number];

export type UsageRow = {
  purpose: string;
  status: string;
  errorCode: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
};

/** Builds the verdict confusion matrix from judged pairs and labelled pairs. */
export function verdictConfusionMatrix(input: {
  judged: readonly { query: number; candidate: number; verdict: PairOutcome }[];
  duplicate: readonly (readonly [number, number])[];
  related: readonly (readonly [number, number])[];
  hardNegative: readonly (readonly [number, number])[];
}): Record<PairGoldType, Record<PairOutcome, number>> {
  const key = (a: number, b: number) => `${a}->${b}`;
  const goldType = new Map<string, PairGoldType>();
  for (const [a, b] of input.hardNegative) goldType.set(key(a, b), "hard_negative");
  for (const [a, b] of input.related) goldType.set(key(a, b), "related");
  for (const [a, b] of input.duplicate) goldType.set(key(a, b), "duplicate");
  const matrix = Object.fromEntries(
    PAIR_GOLD_TYPES.map((row) => [
      row,
      Object.fromEntries(PAIR_OUTCOMES.map((col) => [col, 0])),
    ]),
  ) as Record<PairGoldType, Record<PairOutcome, number>>;
  const seen = new Set<string>();
  for (const pair of input.judged) {
    const k = key(pair.query, pair.candidate);
    if (seen.has(k)) continue;
    seen.add(k);
    matrix[goldType.get(k) ?? "unlabelled"][pair.verdict]++;
  }
  for (const [k, type] of goldType) {
    if (!seen.has(k)) matrix[type].not_retrieved++;
  }
  return matrix;
}

async function seedRepository(deps: TriageDeps, dataset: EvalDataset): Promise<number> {
  const db = deps.db;
  await db.delete(repositories).where(eq(repositories.githubRepoId, EVAL_GITHUB_ID_BASE));
  await db
    .delete(githubInstallations)
    .where(eq(githubInstallations.githubInstallationId, EVAL_GITHUB_ID_BASE));
  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: EVAL_GITHUB_ID_BASE,
      accountId: EVAL_GITHUB_ID_BASE,
      accountLogin: "repolens-eval",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: EVAL_GITHUB_ID_BASE,
      installationId: installation!.id,
      ownerLogin: "repolens-eval",
      name: dataset.name,
      fullName: `repolens-eval/${dataset.name}`,
      visibility: "public",
      htmlUrl: `https://example.invalid/${dataset.name}`,
      selectedAt: new Date(),
    })
    .returning();
  for (const item of dataset.issues) {
    await upsertIssue(
      db,
      issueSnapshotFromGitHub(repo!.id, {
        id: EVAL_GITHUB_ID_BASE + item.number,
        number: item.number,
        title: item.title,
        body: item.body,
        state: item.state,
        state_reason: item.stateReason,
        labels: item.labels,
        user: { login: "reporter" },
        html_url: `https://example.invalid/${dataset.name}/issues/${item.number}`,
        comments: 0,
        created_at: item.createdAt,
        updated_at: item.createdAt,
        closed_at: null,
      }),
    );
  }
  return repo!.id;
}

async function runOne(options: EvalHarnessOptions, runId: number): Promise<void> {
  const owner = `eval-${runId}`;
  const steps: ((
    deps: TriageDeps,
    id: number,
    owner: string,
  ) => Promise<TriageStepOutcome>)[] = [
    startTriageRun,
    embedTriageStep,
    classifyTriageStep,
    matchTriageStep,
  ];
  let stepRetries = 0;
  for (const step of steps) {
    for (let guard = 0; guard < 100; guard++) {
      let outcome: TriageStepOutcome;
      try {
        outcome = await step(options.deps, runId, owner);
      } catch (error) {
        const retryable = error instanceof AiProviderError && error.retryable;
        if (!retryable || stepRetries >= (options.stepRetries ?? 0)) throw error;
        stepRetries++;
        options.onStepRetry?.();
        await new Promise((resolve) =>
          setTimeout(resolve, options.stepRetryDelayMs ?? 0),
        );
        continue;
      }
      if (outcome.state === "stopped") throw new Error(`run stopped: ${outcome.reason}`);
      if (outcome.state === "waiting") {
        const ok = (await options.waitUntil?.(new Date(outcome.until))) ?? false;
        if (!ok)
          throw new Error(
            `provider asked to wait until ${outcome.until} (${outcome.reason})`,
          );
        continue;
      }
      if (outcome.state === "continue") continue;
      break;
    }
  }
}

export async function runDuplicateEvaluation(
  options: EvalHarnessOptions,
): Promise<EvalReport> {
  const { deps, dataset } = options;
  const db = deps.db;
  const startedAt = new Date();
  const repositoryId = await seedRepository(deps, dataset);
  const rows = await db
    .select({ id: issues.id, number: issues.number })
    .from(issues)
    .where(eq(issues.repositoryId, repositoryId));
  const idByNumber = new Map(rows.map((r) => [r.number, r.id]));
  const numberById = new Map(rows.map((r) => [r.id, r.number]));
  const ordered = [...dataset.issues].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
  );

  const failures: EvalReport["failures"] = [];
  let stepRetryCount = 0;
  const harnessOptions: EvalHarnessOptions = {
    ...options,
    onStepRetry: () => {
      stepRetryCount++;
      options.onStepRetry?.();
    },
  };
  const runIds = new Map<number, number>();
  for (const [index, item] of ordered.entries()) {
    const issueId = idByNumber.get(item.number)!;
    const request = await requestTriageRun(db, {
      issueId,
      trigger: "manual",
      force: true,
    });
    if (request.outcome === "issue_missing") throw new Error("seeded issue missing");
    runIds.set(item.number, request.run.id);
    try {
      await runOne(harnessOptions, request.run.id);
    } catch (error) {
      failures.push({
        issue: item.number,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    options.onProgress?.(index + 1, ordered.length);
  }

  const runs = await db
    .select()
    .from(issueTriageRuns)
    .where(inArray(issueTriageRuns.id, [...runIds.values()]));
  const runByNumber = new Map<number, IssueTriageRunRow>();
  for (const run of runs) runByNumber.set(numberById.get(run.issueId)!, run);
  const suggestions = await db
    .select()
    .from(duplicateSuggestions)
    .where(inArray(duplicateSuggestions.triageRunId, [...runIds.values()]))
    .orderBy(asc(duplicateSuggestions.rank));
  const byQuery = new Map<number, DuplicateSuggestionRow[]>();
  for (const s of suggestions) {
    const query = numberById.get(s.issueId)!;
    byQuery.set(query, [...(byQuery.get(query) ?? []), s]);
  }

  const order = new Map(ordered.map((item, index) => [item.number, index]));
  const gold = goldPairsFromGroups(dataset.duplicateGroups, order);
  const directed = (pairs: readonly (readonly [number, number])[]): Pair[] =>
    pairs.map(([a, b]) => ((order.get(a) ?? 0) > (order.get(b) ?? 0) ? [a, b] : [b, a]));
  const related = directed(dataset.relatedPairs);
  const hardNegatives = directed(dataset.hardNegativePairs);
  const pairKey = ([a, b]: Pair) => `${a}->${b}`;

  const predictedStrict: Pair[] = [];
  const judged: { query: number; candidate: number; verdict: PairOutcome }[] = [];
  const predictedLenient: Pair[] = [];
  const retrievalOrder = new Map<number, number[]>();
  const finalOrder = new Map<number, number[]>();
  for (const [query, list] of byQuery) {
    finalOrder.set(
      query,
      list.map((s) => numberById.get(s.candidateIssueId)!),
    );
    retrievalOrder.set(
      query,
      [...list]
        .sort((a, b) => b.retrieval.fusedScore - a.retrieval.fusedScore)
        .map((s) => numberById.get(s.candidateIssueId)!),
    );
    for (const s of list) {
      const p: Pair = [query, numberById.get(s.candidateIssueId)!];
      judged.push({ query: p[0], candidate: p[1], verdict: s.verdict });
      if (s.verdict === "duplicate") predictedStrict.push(p);
      if (s.verdict === "duplicate" || s.verdict === "related") predictedLenient.push(p);
    }
  }
  const strictKeys = new Set(predictedStrict.map(pairKey));
  const retrievedKeys = new Set(
    [...retrievalOrder].flatMap(([q, list]) => list.map((c) => `${q}->${c}`)),
  );
  const queriesWithGold = new Set(gold.map(([q]) => q));
  const queriesWithout = ordered.filter((i) => !queriesWithGold.has(i.number));

  // Similarity-only baseline: the top retrieved candidate is called a
  // duplicate when its cosine similarity reaches the threshold.
  const topByQuery = [...retrievalOrder.keys()].flatMap((query) => {
    const list = byQuery.get(query) ?? [];
    const top = [...list].sort(
      (a, b) => b.retrieval.fusedScore - a.retrieval.fusedScore,
    )[0];
    return top && top.vectorSimilarity !== null
      ? [
          {
            query,
            candidate: numberById.get(top.candidateIssueId)!,
            similarity: top.vectorSimilarity,
          },
        ]
      : [];
  });
  const thresholds = [
    ...new Set(topByQuery.map((t) => Number(t.similarity.toFixed(2)))),
  ].sort((a, b) => a - b);
  const sweep = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, ...thresholds];
  const similarityBaseline = [...new Set(sweep)]
    .sort((a, b) => a - b)
    .map((threshold) => ({
      threshold,
      ...pairMetrics(
        topByQuery
          .filter((t) => t.similarity >= threshold)
          .map((t) => [t.query, t.candidate] as Pair),
        gold,
      ),
    }));

  const usageRows: UsageRow[] = await db
    .select({
      purpose: aiCalls.purpose,
      status: aiCalls.status,
      errorCode: aiCalls.errorCode,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${aiCalls.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${aiCalls.outputTokens}), 0)::int`,
    })
    .from(aiCalls)
    .where(
      and(
        eq(aiCalls.repositoryId, repositoryId),
        sql`${aiCalls.createdAt} >= ${startedAt}`,
      ),
    )
    .groupBy(aiCalls.purpose, aiCalls.status, aiCalls.errorCode)
    .orderBy(aiCalls.purpose, aiCalls.status, aiCalls.errorCode);
  const sumOf = (pick: (row: UsageRow) => number, status?: string) =>
    usageRows
      .filter((row) => status === undefined || row.status === status)
      .reduce((total, row) => total + pick(row), 0);
  const goldKeys = new Set(gold.map(pairKey));
  const binaryConfusion = {
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    trueNegatives: 0,
  };
  const judgedKeys = new Set<string>();
  for (const pair of judged) {
    const k = pairKey([pair.query, pair.candidate]);
    if (judgedKeys.has(k)) continue;
    judgedKeys.add(k);
    const isGold = goldKeys.has(k);
    const isDuplicate = pair.verdict === "duplicate";
    if (isGold && isDuplicate) binaryConfusion.truePositives++;
    else if (!isGold && isDuplicate) binaryConfusion.falsePositives++;
    else if (isGold) binaryConfusion.falseNegatives++;
    else binaryConfusion.trueNegatives++;
  }
  // Gold pairs never judged are missed too.
  binaryConfusion.falseNegatives += gold.filter(
    (p) => !judgedKeys.has(pairKey(p)),
  ).length;

  return {
    dataset: {
      name: dataset.name,
      version: dataset.version,
      issues: dataset.issues.length,
      goldPairs: gold.length,
    },
    provider: options.providerLabel,
    models: {
      classify: deps.models.classifyModel,
      duplicate: deps.models.duplicateModel,
      embedding: deps.models.embeddingModel,
    },
    versions: {
      pipeline: TRIAGE_PIPELINE_VERSION,
      classifyPrompt: CLASSIFY_PROMPT_VERSION,
      duplicatePrompt: DUPLICATE_PROMPT_VERSION,
      retrieval: RETRIEVAL_VERSION,
    },
    candidateLimit: deps.candidateLimit,
    createdAt: startedAt.toISOString(),
    duplicates: {
      strict: pairMetrics(predictedStrict, gold),
      lenient: pairMetrics(predictedLenient, gold),
      retrievalRecallAtK: recallAtK(retrievalOrder, gold, deps.candidateLimit),
      retrievalRecallAt3: recallAtK(retrievalOrder, gold, 3),
      finalRankingMrr: meanReciprocalRank(finalOrder, gold),
      hardNegativesPredictedDuplicate: hardNegatives.filter((p) =>
        strictKeys.has(pairKey(p)),
      ).length,
      hardNegativesRetrieved: hardNegatives.filter((p) => retrievedKeys.has(pairKey(p)))
        .length,
      hardNegativePairs: hardNegatives.length,
      relatedPredictedDuplicate: related.filter((p) => strictKeys.has(pairKey(p))).length,
      relatedPairs: related.length,
      queriesWithoutDuplicateFlagged: queriesWithout.filter((i) =>
        predictedStrict.some(([q]) => q === i.number),
      ).length,
      queriesWithoutDuplicate: queriesWithout.length,
    },
    similarityBaseline,
    insufficientEvidence: flagMetrics(
      ordered.map((item) => {
        const run = runByNumber.get(item.number);
        return {
          gold: item.vague,
          predicted:
            run?.duplicateStatus === "insufficient_evidence" ||
            run?.hasSufficientDetail === false,
        };
      }),
    ),
    classification: classificationMetrics(
      ordered.map((item) => ({
        gold: item.category,
        predicted: runByNumber.get(item.number)?.category ?? null,
      })),
    ),
    verdictConfusion: verdictConfusionMatrix({
      judged,
      duplicate: gold,
      related,
      hardNegative: hardNegatives,
    }),
    binaryConfusion,
    judgedPairs: judgedKeys.size,
    usage: {
      providerRequests: sumOf((row) => row.calls, "ok"),
      cachedAnswers: sumOf((row) => row.calls, "cached"),
      errors: sumOf((row) => row.calls, "error"),
      inputTokens: sumOf((row) => row.inputTokens),
      outputTokens: sumOf((row) => row.outputTokens),
      stepRetries: stepRetryCount,
      breakdown: usageRows,
    },
    failures,
  };
}

const pct = (value: number | null) =>
  value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;

/** The report as Markdown, for eval/reports/ and pull requests. */
export function renderReportMarkdown(report: EvalReport): string {
  const d = report.duplicates;
  const lines = [
    `# Duplicate detection evaluation: ${report.dataset.name} v${report.dataset.version}`,
    "",
    `- Provider: **${report.provider}**; models: classify \`${report.models.classify}\`, duplicates \`${report.models.duplicate}\`, embeddings \`${report.models.embedding}\``,
    `- Pipeline \`${report.versions.pipeline}\`; candidates judged per issue: ${report.candidateLimit}`,
    `- ${report.dataset.issues} issues, ${report.dataset.goldPairs} labelled duplicate pairs; run ${report.createdAt}`,
    `- Model requests: ${report.usage.providerRequests} succeeded, ${report.usage.errors} failed attempts (retried or recorded as failures below), ${report.usage.cachedAnswers} cached answers; tokens: ${report.usage.inputTokens} in, ${report.usage.outputTokens} out`,
    `- Step retries after the gateway gave up (as the workflow would): ${report.usage.stepRetries}; issues that still failed: ${report.failures.length}`,
    `- Pairs judged: ${report.judgedPairs}`,
    "",
    "## Duplicate detection (pair level)",
    "",
    "| Measure | Precision | Recall | F1 | TP | FP | FN |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    `| Verdict "duplicate" | ${pct(d.strict.precision)} | ${pct(d.strict.recall)} | ${pct(d.strict.f1)} | ${d.strict.truePositives} | ${d.strict.falsePositives} | ${d.strict.falseNegatives} |`,
    `| "duplicate" or "related" | ${pct(d.lenient.precision)} | ${pct(d.lenient.recall)} | ${pct(d.lenient.f1)} | ${d.lenient.truePositives} | ${d.lenient.falsePositives} | ${d.lenient.falseNegatives} |`,
    "",
    `- Retrieval recall@${report.candidateLimit} (gold duplicate among candidates sent to the judge): ${pct(d.retrievalRecallAtK)}; recall@3: ${pct(d.retrievalRecallAt3)}`,
    `- MRR of the final ranking: ${d.finalRankingMrr === null ? "n/a" : d.finalRankingMrr.toFixed(3)}`,
    `- Hard negatives: ${d.hardNegativesRetrieved}/${d.hardNegativePairs} retrieved as candidates, ${d.hardNegativesPredictedDuplicate} wrongly called duplicates`,
    `- Related (not duplicate) pairs wrongly called duplicates: ${d.relatedPredictedDuplicate}/${d.relatedPairs}`,
    `- Issues with no earlier duplicate that still got a duplicate suggestion: ${d.queriesWithoutDuplicateFlagged}/${d.queriesWithoutDuplicate}`,
    "",
    "### Confusion matrix: labelled pair type × verdict",
    "",
    'Rows are the dataset\'s label for an (issue, earlier issue) pair; unlabelled rows are other pairs the retriever sent to the judge. "Not retrieved" means the earlier issue never reached the judge.',
    "",
    `| Label | ${PAIR_OUTCOMES.map((o) => o.replaceAll("_", " ")).join(" | ")} |`,
    `| --- | ${PAIR_OUTCOMES.map(() => "---").join(" | ")} |`,
    ...PAIR_GOLD_TYPES.map(
      (row) =>
        `| ${row.replaceAll("_", " ")} | ${PAIR_OUTCOMES.map((col) => (row === "unlabelled" && col === "not_retrieved" ? "n/a" : report.verdictConfusion[row][col])).join(" | ")} |`,
    ),
    "",
    `Binary ("duplicate" verdict vs duplicate label, over judged pairs plus unretrieved gold pairs): TP ${report.binaryConfusion.truePositives}, FP ${report.binaryConfusion.falsePositives}, FN ${report.binaryConfusion.falseNegatives}, TN ${report.binaryConfusion.trueNegatives}.`,
    "",
    "## Similarity-only baseline",
    "",
    "Top retrieved candidate called a duplicate when cosine similarity ≥ threshold, with no model judgement. Thresholds are swept on this same data, so the best row is optimistic.",
    "",
    "| Threshold | Precision | Recall | F1 |",
    "| --- | --- | --- | --- |",
    ...report.similarityBaseline
      .filter((_, i, all) => all.length <= 12 || i % Math.ceil(all.length / 12) === 0)
      .map(
        (t) =>
          `| ${t.threshold.toFixed(2)} | ${pct(t.precision)} | ${pct(t.recall)} | ${pct(t.f1)} |`,
      ),
    "",
    "## Insufficient evidence",
    "",
    `Vague issues flagged: precision ${pct(report.insufficientEvidence.precision)}, recall ${pct(report.insufficientEvidence.recall)} (TP ${report.insufficientEvidence.truePositives}, FP ${report.insufficientEvidence.falsePositives}, FN ${report.insufficientEvidence.falseNegatives})`,
    "",
    "## Classification",
    "",
    `Accuracy ${pct(report.classification.accuracy)} (${report.classification.correct}/${report.classification.total})`,
    "",
    "| Category | Precision | Recall |",
    "| --- | --- | --- |",
    ...Object.entries(report.classification.perCategory).map(
      ([category, m]) => `| ${category} | ${pct(m.precision)} | ${pct(m.recall)} |`,
    ),
  ];
  if (report.usage.breakdown.length > 0) {
    lines.push(
      "",
      "## Model calls",
      "",
      "Every attempt is logged in ai_calls; a failed attempt that was retried appears as an error row followed by an ok row.",
      "",
      "| Purpose | Outcome | Error | Calls | Input tokens | Output tokens |",
      "| --- | --- | --- | --- | --- | --- |",
      ...report.usage.breakdown.map(
        (row) =>
          `| ${row.purpose} | ${row.status} | ${row.errorCode ?? ""} | ${row.calls} | ${row.inputTokens} | ${row.outputTokens} |`,
      ),
    );
  }
  if (report.failures.length > 0) {
    lines.push(
      "",
      "## Failures",
      "",
      ...report.failures.map((f) => `- #${f.issue}: ${f.error}`),
    );
  }
  return `${lines.join("\n")}\n`;
}
