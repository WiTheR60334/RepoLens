import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { evalDatasetSchema, validateDataset } from "@/server/triage/evaluation/dataset";
import {
  classificationMetrics,
  flagMetrics,
  goldPairsFromGroups,
  meanReciprocalRank,
  pairMetrics,
  recallAtK,
} from "@/server/triage/evaluation/metrics";

describe("pairMetrics", () => {
  it("computes precision, recall and F1 over directed pairs", () => {
    const m = pairMetrics(
      [
        [3, 1],
        [4, 2],
        [5, 1],
      ],
      [
        [3, 1],
        [4, 1],
      ],
    );
    expect(m).toMatchObject({ truePositives: 1, falsePositives: 2, falseNegatives: 1 });
    expect(m.precision).toBeCloseTo(1 / 3);
    expect(m.recall).toBeCloseTo(1 / 2);
    expect(m.f1).toBeCloseTo(0.4);
  });

  it("reports undefined precision when nothing is predicted, instead of 0 or 100%", () => {
    expect(pairMetrics([], [[2, 1]])).toMatchObject({
      precision: null,
      recall: 0,
      f1: null,
    });
  });

  it("counts a repeated prediction once", () => {
    expect(
      pairMetrics(
        [
          [2, 1],
          [2, 1],
        ],
        [[2, 1]],
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 0 });
  });

  it("F1 is 0 when everything predicted is wrong", () => {
    expect(pairMetrics([[3, 2]], [[2, 1]]).f1).toBe(0);
  });
});

describe("goldPairsFromGroups", () => {
  it("points each issue at every earlier issue of its group", () => {
    const order = new Map([
      [7, 0],
      [3, 1],
      [9, 2],
    ]);
    expect(goldPairsFromGroups([[3, 7, 9]], order)).toEqual(
      expect.arrayContaining([
        [3, 7],
        [9, 7],
        [9, 3],
      ]),
    );
    expect(goldPairsFromGroups([[3, 7, 9]], order)).toHaveLength(3);
  });
});

describe("ranking metrics", () => {
  const gold = [
    [5, 1],
    [6, 2],
  ] as const;
  const candidates = new Map([
    [5, [9, 1, 4]],
    [6, [8, 7, 3, 2]],
  ]);

  it("recall@k counts gold earlier issues within the first k candidates", () => {
    expect(recallAtK(candidates, gold, 2)).toBe(0.5);
    expect(recallAtK(candidates, gold, 4)).toBe(1);
    expect(recallAtK(candidates, [], 4)).toBeNull();
  });

  it("MRR uses the first gold hit per query", () => {
    expect(meanReciprocalRank(candidates, gold)).toBeCloseTo((1 / 2 + 1 / 4) / 2);
  });
});

describe("classification and flag metrics", () => {
  it("builds accuracy, confusion and per-category scores", () => {
    const m = classificationMetrics([
      { gold: "bug", predicted: "bug" },
      { gold: "bug", predicted: "question" },
      { gold: "question", predicted: "question" },
      { gold: "other", predicted: null },
    ]);
    expect(m.accuracy).toBe(0.5);
    expect(m.confusion.bug).toEqual({ bug: 1, question: 1 });
    expect(m.confusion.other).toEqual({ none: 1 });
    expect(m.perCategory.question).toEqual({ precision: 0.5, recall: 1 });
  });

  it("scores a binary flag", () => {
    expect(
      flagMetrics([
        { gold: true, predicted: true },
        { gold: true, predicted: false },
        { gold: false, predicted: true },
        { gold: false, predicted: false },
      ]),
    ).toMatchObject({ precision: 0.5, recall: 0.5 });
  });
});

describe("evaluation dataset duplicates-v1", () => {
  const dataset = evalDatasetSchema.parse(
    JSON.parse(
      readFileSync(
        new URL("../../eval/datasets/duplicates-v1.json", import.meta.url),
        "utf8",
      ),
    ),
  );

  it("has consistent labels", () => {
    expect(validateDataset(dataset)).toEqual([]);
  });

  it("covers every category, duplicates, hard negatives and vague issues", () => {
    const categories = new Set(dataset.issues.map((issue) => issue.category));
    expect([...categories].sort()).toEqual([
      "bug",
      "documentation",
      "feature_request",
      "other",
      "question",
    ]);
    const order = new Map(dataset.issues.map((issue, i) => [issue.number, i]));
    expect(
      goldPairsFromGroups(dataset.duplicateGroups, order).length,
    ).toBeGreaterThanOrEqual(15);
    expect(dataset.hardNegativePairs.length).toBeGreaterThanOrEqual(10);
    expect(dataset.issues.filter((issue) => issue.vague).length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("catches inconsistent labels", () => {
    expect(
      validateDataset({
        ...dataset,
        duplicateGroups: [...dataset.duplicateGroups, [3, 999]],
        hardNegativePairs: [[31, 14]],
      }),
    ).toEqual(
      expect.arrayContaining([
        "group 10 names unknown issue #999",
        "issue #3 is in two duplicate groups",
        "hard negative pair 31-14 is also a duplicate pair",
      ]),
    );
  });
});

describe("verdictConfusionMatrix", () => {
  it("counts judged pairs by label and verdict, and unretrieved labelled pairs", async () => {
    const { verdictConfusionMatrix } = await import("@/server/triage/evaluation/harness");
    const matrix = verdictConfusionMatrix({
      judged: [
        { query: 5, candidate: 1, verdict: "duplicate" },
        { query: 5, candidate: 1, verdict: "related" }, // repeated pair: first answer counts
        { query: 6, candidate: 2, verdict: "related" },
        { query: 7, candidate: 3, verdict: "not_related" },
        { query: 8, candidate: 4, verdict: "insufficient_evidence" },
      ],
      duplicate: [
        [5, 1],
        [9, 1],
      ],
      related: [[6, 2]],
      hardNegative: [[7, 3]],
    });
    expect(matrix.duplicate).toMatchObject({ duplicate: 1, not_retrieved: 1 });
    expect(matrix.related).toMatchObject({ related: 1, not_retrieved: 0 });
    expect(matrix.hard_negative).toMatchObject({ not_related: 1 });
    expect(matrix.unlabelled).toMatchObject({
      insufficient_evidence: 1,
      not_retrieved: 0,
    });
  });
});
