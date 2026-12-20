import { describe, expect, it } from "vitest";

import {
  accuracyMetrics,
  ageBucketKey,
  ageDistribution,
  aiEvaluation,
  areaOfPath,
  bucketByWeek,
  clusterDuplicates,
  codeAreaCounts,
  componentCounts,
  computeInsights,
  countByCategory,
  countIssues,
  feedbackMetrics,
  investigationActivity,
  latestCompletedInvestigations,
  median,
  normalizeLabel,
  rate,
  recurringPatterns,
  similarLabels,
  componentTerms,
  errorTemplate,
  reopenTrend,
  startOfUtcWeek,
  weekStarts,
  type AccuracyReviewFact,
  type InvestigationFact,
  type IssueFact,
  type ReviewFact,
  type SuggestionFact,
} from "@/lib/insights/metrics";

const NOW = new Date("2026-12-20T12:00:00Z"); // a Sunday
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

let nextId = 1;
function issue(overrides: Partial<IssueFact> = {}): IssueFact {
  const id = overrides.id ?? nextId++;
  return {
    id,
    repositoryId: 1,
    number: id,
    title: `Issue ${id}`,
    state: "open",
    htmlUrl: `https://github.com/o/r/issues/${id}`,
    createdAt: daysAgo(3),
    closedAt: null,
    category: null,
    components: [],
    errorMessages: [],
    duplicateStatus: null,
    ...overrides,
  };
}

function investigation(overrides: Partial<InvestigationFact> = {}): InvestigationFact {
  return {
    id: nextId++,
    issueId: 1,
    status: "completed",
    createdAt: daysAgo(1),
    startedAt: daysAgo(1),
    finishedAt: new Date(daysAgo(1).getTime() + 10_000),
    evidenceSufficiency: "sufficient",
    confidence: "medium",
    relevantFilePaths: [],
    citationsChecked: 0,
    citationsRemoved: 0,
    ...overrides,
  };
}

describe("helpers", () => {
  it("rate is null without a denominator", () => {
    expect(rate(1, 0)).toBeNull();
    expect(rate(1, 4)).toBe(0.25);
    expect(rate(0, 4)).toBe(0);
  });

  it("median of odd, even and empty lists", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("normalizeLabel folds case and whitespace", () => {
    expect(normalizeLabel("  React   Matrix Cell ")).toBe("react matrix cell");
    expect(normalizeLabel("   ")).toBe("");
  });
});

describe("countIssues and countByCategory", () => {
  const issues = [
    issue({ state: "open", category: "bug" }),
    issue({ state: "closed", closedAt: daysAgo(1), category: "bug" }),
    issue({ state: "open", category: "documentation" }),
    issue({ state: "open", category: null }),
  ];

  it("counts open, closed and triaged issues", () => {
    expect(countIssues(issues)).toEqual({
      total: 4,
      open: 3,
      closed: 1,
      triaged: 3,
      untriaged: 1,
    });
  });

  it("lists every category in a fixed order, zeros included", () => {
    expect(countByCategory(issues)).toEqual([
      { category: "bug", total: 2, open: 1 },
      { category: "feature_request", total: 0, open: 0 },
      { category: "documentation", total: 1, open: 1 },
      { category: "question", total: 0, open: 0 },
      { category: "other", total: 0, open: 0 },
    ]);
  });

  it("handles no issues", () => {
    expect(countIssues([])).toEqual({
      total: 0,
      open: 0,
      closed: 0,
      triaged: 0,
      untriaged: 0,
    });
    expect(countByCategory([]).every((c) => c.total === 0)).toBe(true);
  });
});

describe("clusterDuplicates", () => {
  const a = issue({ id: 101, number: 1 });
  const b = issue({ id: 102, number: 2 });
  const c = issue({ id: 103, number: 3, state: "closed", closedAt: daysAgo(1) });
  const d = issue({ id: 104, number: 4 });
  const e = issue({ id: 105, number: 5 });
  const all = [a, b, c, d, e];
  const suggestion = (
    issueId: number,
    candidateIssueId: number,
    verdict: SuggestionFact["verdict"] = "duplicate",
  ): SuggestionFact => ({ id: nextId++, issueId, candidateIssueId, verdict });
  const review = (
    issueId: number,
    candidateIssueId: number,
    decision: ReviewFact["decision"],
  ): ReviewFact => ({
    issueId,
    candidateIssueId,
    decision,
    suggestionVerdict: "duplicate",
  });

  it("joins chained duplicate links into one cluster", () => {
    const clusters = clusterDuplicates(
      all,
      [suggestion(102, 101), suggestion(103, 102)],
      [],
    );
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.issues.map((i) => i.number)).toEqual([1, 2, 3]);
    expect(clusters[0]!.suggestedLinks).toBe(2);
    expect(clusters[0]!.confirmed).toBe(false);
    expect(clusters[0]!.openCount).toBe(2);
  });

  it("ignores related, not related and insufficient evidence verdicts", () => {
    expect(
      clusterDuplicates(
        all,
        [
          suggestion(102, 101, "related"),
          suggestion(103, 101, "not_related"),
          suggestion(104, 101, "insufficient_evidence"),
        ],
        [],
      ),
    ).toEqual([]);
  });

  it("a person's rejection removes the model's link, in either direction", () => {
    expect(
      clusterDuplicates(all, [suggestion(102, 101)], [review(101, 102, "rejected")]),
    ).toEqual([]);
  });

  it("a confirmation links issues even when the model did not", () => {
    const clusters = clusterDuplicates(all, [], [review(105, 104, "confirmed")]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      confirmedLinks: 1,
      suggestedLinks: 0,
      confirmed: true,
    });
  });

  it("counts a confirmed pair once even if the model also suggested it", () => {
    const clusters = clusterDuplicates(
      all,
      [suggestion(102, 101)],
      [review(102, 101, "confirmed")],
    );
    expect(clusters[0]).toMatchObject({ confirmedLinks: 1, suggestedLinks: 0 });
  });

  it("sorts larger clusters first and skips issues outside the scope", () => {
    const clusters = clusterDuplicates(
      all,
      [
        suggestion(105, 104),
        suggestion(102, 101),
        suggestion(103, 101),
        suggestion(999, 101),
      ],
      [],
    );
    expect(clusters.map((cl) => cl.issues.map((i) => i.number))).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
  });
});

describe("ageDistribution", () => {
  it("puts boundary ages in the upper bucket", () => {
    expect(ageBucketKey(0)).toBe("lt1d");
    expect(ageBucketKey(0.99)).toBe("lt1d");
    expect(ageBucketKey(1)).toBe("1to7d");
    expect(ageBucketKey(7)).toBe("7to30d");
    expect(ageBucketKey(30)).toBe("30to90d");
    expect(ageBucketKey(90)).toBe("90to365d");
    expect(ageBucketKey(365)).toBe("gt1y");
    expect(ageBucketKey(4000)).toBe("gt1y");
  });

  it("buckets open issues and measures closed ones separately", () => {
    const result = ageDistribution(
      [
        issue({ number: 1, createdAt: daysAgo(0.5) }),
        issue({ number: 2, createdAt: daysAgo(2) }),
        issue({ number: 3, createdAt: daysAgo(400) }),
        issue({
          number: 4,
          state: "closed",
          createdAt: daysAgo(10),
          closedAt: daysAgo(6),
        }),
        issue({
          number: 5,
          state: "closed",
          createdAt: daysAgo(10),
          closedAt: daysAgo(8),
        }),
      ],
      NOW,
    );
    expect(Object.fromEntries(result.buckets.map((b) => [b.key, b.count]))).toEqual({
      lt1d: 1,
      "1to7d": 1,
      "7to30d": 0,
      "30to90d": 0,
      "90to365d": 0,
      gt1y: 1,
    });
    expect(result.openCount).toBe(3);
    expect(result.medianOpenAgeDays).toBe(2);
    expect(result.oldestOpen).toMatchObject({ number: 3, ageDays: 400 });
    expect(result.medianDaysToClose).toBe(3);
  });

  it("never reports a negative age for clock skew", () => {
    const result = ageDistribution(
      [issue({ createdAt: new Date(NOW.getTime() + DAY) })],
      NOW,
    );
    expect(result.medianOpenAgeDays).toBe(0);
  });
});

describe("weekly buckets", () => {
  it("weeks start on Monday 00:00 UTC", () => {
    expect(startOfUtcWeek(NOW).toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(startOfUtcWeek(new Date("2026-12-14T00:00:00Z")).toISOString()).toBe(
      "2026-12-14T00:00:00.000Z",
    );
  });

  it("lists weeks oldest first ending with the current one", () => {
    const starts = weekStarts(NOW, 3).map((d) => d.toISOString().slice(0, 10));
    expect(starts).toEqual(["2026-11-30", "2026-12-07", "2026-12-14"]);
  });

  it("drops dates outside the window", () => {
    const starts = weekStarts(NOW, 2);
    expect(
      bucketByWeek(
        [
          new Date("2026-12-06T23:59:59Z"), // before the window
          new Date("2026-12-07T00:00:00Z"),
          new Date("2026-12-20T23:59:59Z"),
          new Date("2026-12-21T00:00:00Z"), // after it
        ],
        starts,
      ),
    ).toEqual([1, 1]);
  });
});

describe("reopenTrend", () => {
  const issues = [
    issue({ id: 1, number: 1, createdAt: daysAgo(2) }),
    issue({
      id: 2,
      number: 2,
      state: "closed",
      createdAt: daysAgo(9),
      closedAt: daysAgo(3),
    }),
    issue({
      id: 3,
      number: 3,
      state: "closed",
      createdAt: daysAgo(9),
      closedAt: daysAgo(8),
    }),
  ];

  it("counts opened, closed and reopened per week", () => {
    const trend = reopenTrend(
      issues,
      [
        { repositoryId: 1, issueNumber: 1, receivedAt: daysAgo(1) },
        { repositoryId: 1, issueNumber: 1, receivedAt: daysAgo(1.5) },
        { repositoryId: 1, issueNumber: 3, receivedAt: daysAgo(7.5) },
      ],
      NOW,
      2,
    );
    expect(trend.weeks).toEqual([
      { weekStart: "2026-12-07", opened: 2, closed: 1, reopened: 1 },
      { weekStart: "2026-12-14", opened: 1, closed: 1, reopened: 2 },
    ]);
    expect(trend.reopenEvents).toBe(3);
    expect(trend.reopenedIssues).toBe(2);
    // #2 and #3 are closed, #1 was closed before it was reopened.
    expect(trend.everClosedIssues).toBe(3);
    expect(trend.reopenRate).toBeCloseTo(2 / 3);
    expect(trend.mostReopened[0]).toMatchObject({
      number: 1,
      reopens: 2,
      title: "Issue 1",
    });
  });

  it("keeps issue numbers of different repositories apart", () => {
    const trend = reopenTrend(
      [
        issue({ id: 10, repositoryId: 1, number: 7 }),
        issue({ id: 11, repositoryId: 2, number: 7 }),
      ],
      [
        { repositoryId: 1, issueNumber: 7, receivedAt: daysAgo(1) },
        { repositoryId: 2, issueNumber: 7, receivedAt: daysAgo(1) },
      ],
      NOW,
    );
    expect(trend.reopenedIssues).toBe(2);
  });

  it("has no rate when nothing was ever closed", () => {
    const trend = reopenTrend([issue()], [], NOW);
    expect(trend.reopenRate).toBeNull();
    expect(trend.weeks).toHaveLength(12);
  });
});

describe("areas and recurring patterns", () => {
  it("areaOfPath keeps two directory levels", () => {
    expect(areaOfPath("api-contract/conformance/cors.conf.js")).toBe(
      "api-contract/conformance",
    );
    expect(areaOfPath("src/server/db/client.ts")).toBe("src/server");
    expect(areaOfPath("react-lab1/README.md")).toBe("react-lab1");
    expect(areaOfPath("README.md")).toBe("/");
    expect(areaOfPath("/lib/a.ts")).toBe("lib");
  });

  it("uses only the latest completed investigation of each issue", () => {
    const runs = [
      investigation({
        id: 1,
        issueId: 1,
        createdAt: daysAgo(3),
        relevantFilePaths: ["old/a.ts"],
      }),
      investigation({
        id: 2,
        issueId: 1,
        createdAt: daysAgo(2),
        relevantFilePaths: ["new/a.ts"],
      }),
      investigation({ id: 3, issueId: 1, createdAt: daysAgo(1), status: "failed" }),
    ];
    expect(latestCompletedInvestigations(runs).map((r) => r.id)).toEqual([2]);
    const areas = codeAreaCounts([issue({ id: 1 })], runs);
    expect(areas.map((a) => a.label)).toEqual(["new"]);
  });

  it("counts each issue once per area", () => {
    const issues = [
      issue({ id: 1, number: 1 }),
      issue({ id: 2, number: 2, state: "closed" }),
    ];
    const runs = [
      investigation({ issueId: 1, relevantFilePaths: ["src/a/x.ts", "src/a/y.ts"] }),
      investigation({ issueId: 2, relevantFilePaths: ["src/a/z.ts", "docs/README.md"] }),
    ];
    expect(codeAreaCounts(issues, runs)).toEqual([
      {
        label: "src/a",
        issues: 2,
        openIssues: 1,
        issueRefs: [
          { repositoryId: 1, number: 1 },
          { repositoryId: 1, number: 2 },
        ],
      },
      {
        label: "docs",
        issues: 1,
        openIssues: 0,
        issueRefs: [{ repositoryId: 1, number: 2 }],
      },
    ]);
  });

  it("merges components that differ only in case or spacing", () => {
    const counts = componentCounts([
      issue({ number: 1, components: ["Matrix Cell", "matrix  cell"] }),
      issue({ number: 2, components: ["matrix cell"] }),
      issue({ number: 3, components: ["README"] }),
    ]);
    expect(counts[0]).toMatchObject({ label: "Matrix Cell", issues: 2 });
    expect(counts[1]).toMatchObject({ label: "README", issues: 1 });
  });

  it("reports patterns shared by two or more issues, and whether one came back", () => {
    const issues = [
      issue({
        id: 1,
        number: 1,
        state: "closed",
        createdAt: daysAgo(30),
        closedAt: daysAgo(20),
        components: ["CORS config"],
        errorMessages: ["TypeError: x is undefined"],
      }),
      issue({ id: 2, number: 2, createdAt: daysAgo(5), components: ["cors config"] }),
      issue({
        id: 3,
        number: 3,
        createdAt: daysAgo(4),
        errorMessages: ["TypeError: x is undefined"],
      }),
      issue({ id: 4, number: 4, createdAt: daysAgo(3), components: ["README"] }),
    ];
    const patterns = recurringPatterns(issues, [
      investigation({ issueId: 2, relevantFilePaths: ["api/cors.ts"] }),
      investigation({ issueId: 3, relevantFilePaths: ["api/server.ts"] }),
    ]);
    expect(
      patterns.map((p) => [p.kind, p.label, p.issues, p.recurredAfterClose]),
    ).toEqual([
      // Same size and both came back: the most recently seen comes first.
      ["error_message", "TypeError: x is undefined", 2, true],
      ["component", "CORS config", 2, true],
      ["code_area", "api", 2, false],
    ]);
    expect(patterns[1]!.firstSeen).toBe(daysAgo(30).toISOString());
    expect(patterns[1]!.lastSeen).toBe(daysAgo(5).toISOString());
    expect(patterns[1]!.openIssues).toBe(1);
  });

  it("groups similar wordings of a component and lists the variants", () => {
    const patterns = recurringPatterns(
      [
        issue({ id: 1, number: 1, createdAt: daysAgo(9), components: ["matrix cell"] }),
        issue({
          id: 2,
          number: 2,
          createdAt: daysAgo(8),
          components: ["React matrix cell"],
        }),
        issue({ id: 3, number: 3, createdAt: daysAgo(7), components: ["MatrixCells"] }),
        issue({ id: 4, number: 4, createdAt: daysAgo(6), components: ["matrix cell"] }),
      ],
      [],
    );
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({
      kind: "component",
      // The wording most issues used.
      label: "matrix cell",
      variants: ["React matrix cell", "MatrixCells"],
      issues: 4,
    });
  });

  it("groups error messages that differ only in numbers, IDs and quoted values", () => {
    const patterns = recurringPatterns(
      [
        issue({ id: 1, number: 1, errorMessages: ["Timeout after 3000ms on 'GET /a'"] }),
        issue({
          id: 2,
          number: 2,
          errorMessages: ["Timeout after 5000 ms on 'POST /b'"],
        }),
        issue({ id: 3, number: 3, errorMessages: ["Timeout after 30 seconds"] }),
      ],
      [],
    );
    expect(patterns).toEqual([
      expect.objectContaining({
        kind: "error_message",
        label: "Timeout after 3000ms on 'GET /a'",
        variants: ["Timeout after 5000 ms on 'POST /b'"],
        issues: 2,
      }),
    ]);
  });

  it("does not group names that only overlap, or a single word into a longer name", () => {
    const patterns = recurringPatterns(
      [
        issue({ components: ["React number matrix", "cell", "click handler"] }),
        issue({ components: ["React matrix cell", "keyboard handler"] }),
      ],
      [],
    );
    expect(patterns).toEqual([]);
  });

  it("keeps code areas exact", () => {
    expect(similarLabels("code_area", "src/ui", "src/ui/components")).toBe(false);
    expect(similarLabels("component", "CORS config", "cors-configs")).toBe(true);
    expect(componentTerms("The MatrixCells of the grid")).toEqual([
      "cell",
      "grid",
      "matrix",
    ]);
    expect(errorTemplate('Cannot read "id" of undefined at 0x1f2e')).toBe(
      "cannot read <value> of undefined at <id>",
    );
  });
});

describe("investigationActivity", () => {
  it("counts runs by status, outcome and week", () => {
    const runs = [
      investigation({
        issueId: 1,
        createdAt: daysAgo(1),
        startedAt: daysAgo(1),
        finishedAt: new Date(daysAgo(1).getTime() + 8000),
        evidenceSufficiency: "sufficient",
        confidence: "high",
      }),
      investigation({
        issueId: 1,
        createdAt: daysAgo(2),
        startedAt: daysAgo(2),
        finishedAt: new Date(daysAgo(2).getTime() + 12000),
        evidenceSufficiency: "partial",
        confidence: "low",
      }),
      investigation({
        issueId: 2,
        createdAt: daysAgo(9),
        status: "failed",
        evidenceSufficiency: null,
        confidence: null,
      }),
      investigation({
        issueId: 3,
        createdAt: daysAgo(100),
        status: "running",
        startedAt: daysAgo(100),
        finishedAt: null,
        evidenceSufficiency: null,
        confidence: null,
      }),
    ];
    const activity = investigationActivity(runs, NOW, 2);
    expect(activity.total).toBe(4);
    expect(activity.byStatus).toEqual({
      queued: 0,
      running: 1,
      completed: 2,
      failed: 1,
      cancelled: 0,
    });
    expect(activity.issuesInvestigated).toBe(1);
    expect(activity.weekly).toEqual([
      { weekStart: "2026-12-07", started: 1 },
      { weekStart: "2026-12-14", started: 2 },
    ]);
    expect(activity.medianDurationSeconds).toBe(10);
    expect(activity.sufficiency).toEqual({ sufficient: 1, partial: 1, insufficient: 0 });
    expect(activity.confidence).toEqual({ low: 1, medium: 0, high: 1 });
    expect(activity.lastStartedAt).toBe(daysAgo(1).toISOString());
  });
});

describe("feedbackMetrics", () => {
  it("compares people's decisions with the model's verdicts", () => {
    const suggestions: SuggestionFact[] = [
      { id: 1, issueId: 3, candidateIssueId: 2, verdict: "duplicate" },
      { id: 2, issueId: 4, candidateIssueId: 2, verdict: "related" },
      { id: 3, issueId: 5, candidateIssueId: 2, verdict: "duplicate" },
      { id: 4, issueId: 6, candidateIssueId: 2, verdict: "not_related" },
    ];
    const reviews: ReviewFact[] = [
      {
        issueId: 3,
        candidateIssueId: 2,
        decision: "confirmed",
        suggestionVerdict: "duplicate",
      },
      {
        issueId: 7,
        candidateIssueId: 2,
        decision: "rejected",
        suggestionVerdict: "duplicate",
      },
      {
        issueId: 8,
        candidateIssueId: 2,
        decision: "confirmed",
        suggestionVerdict: "related",
      },
      {
        issueId: 9,
        candidateIssueId: 2,
        decision: "rejected",
        suggestionVerdict: "not_related",
      },
      {
        issueId: 10,
        candidateIssueId: 2,
        decision: "confirmed",
        suggestionVerdict: null,
      },
    ];
    expect(feedbackMetrics(suggestions, reviews)).toEqual({
      reviews: 5,
      confirmed: 3,
      rejected: 2,
      scored: 4,
      agreed: 2,
      agreementRate: 0.5,
      duplicatePrecision: 0.5,
      // #4 (related) and #5 (duplicate) have no decision.
      awaitingReview: 2,
    });
  });

  it("has no rates without reviews", () => {
    const result = feedbackMetrics([], []);
    expect(result.agreementRate).toBeNull();
    expect(result.duplicatePrecision).toBeNull();
  });
});

describe("aiEvaluation", () => {
  it("sums calls, tokens and latency across groups", () => {
    const result = aiEvaluation(
      [
        {
          purpose: "investigate",
          status: "ok",
          calls: 2,
          inputTokens: 2000,
          outputTokens: 400,
          latencyMsSum: 6000,
          latencyCount: 2,
        },
        {
          purpose: "classify",
          status: "ok",
          calls: 3,
          inputTokens: 900,
          outputTokens: 300,
          latencyMsSum: 3000,
          latencyCount: 3,
        },
        {
          purpose: "classify",
          status: "cached",
          calls: 1,
          inputTokens: 0,
          outputTokens: 0,
          latencyMsSum: 0,
          latencyCount: 0,
        },
        {
          purpose: "classify",
          status: "error",
          calls: 2,
          inputTokens: 0,
          outputTokens: 0,
          latencyMsSum: 500,
          latencyCount: 1,
        },
      ],
      [
        issue({ duplicateStatus: "insufficient_evidence" }),
        issue({ duplicateStatus: "no_duplicates" }),
        issue({ duplicateStatus: null }),
      ],
      [
        investigation({
          citationsChecked: 10,
          citationsRemoved: 2,
          evidenceSufficiency: "insufficient",
        }),
        investigation({ citationsChecked: 6, citationsRemoved: 0 }),
        investigation({ status: "failed", citationsChecked: 50, citationsRemoved: 50 }),
      ],
    );
    expect(result).toMatchObject({
      calls: 8,
      ok: 5,
      cached: 1,
      errors: 2,
      errorRate: 0.25,
      cacheHitRate: 1 / 6,
      inputTokens: 2900,
      outputTokens: 700,
      avgLatencyMs: 9000 / 5,
      citationsChecked: 16,
      citationsRemoved: 2,
      citationRemovalRate: 2 / 16,
      triageInsufficientRate: 0.5,
      investigationInsufficientRate: 0.5,
    });
    expect(result.byPurpose.map((p) => p.purpose)).toEqual(["classify", "investigate"]);
    expect(result.byPurpose[0]).toMatchObject({
      calls: 6,
      ok: 3,
      cached: 1,
      errors: 2,
      avgLatencyMs: 1000,
    });
  });

  it("reports no rates when nothing was called", () => {
    const result = aiEvaluation([], [], []);
    expect(result.errorRate).toBeNull();
    expect(result.cacheHitRate).toBeNull();
    expect(result.avgLatencyMs).toBeNull();
    expect(result.citationRemovalRate).toBeNull();
  });
});

describe("computeInsights", () => {
  it("returns an empty but complete snapshot for no data", () => {
    const snapshot = computeInsights({
      now: NOW,
      issues: [],
      suggestions: [],
      reviews: [],
      reopens: [],
      investigations: [],
      aiCalls: [],
    });
    expect(snapshot.totals.total).toBe(0);
    expect(snapshot.clusters).toEqual([]);
    expect(snapshot.patterns).toEqual([]);
    expect(snapshot.reopens.weeks).toHaveLength(12);
    expect(snapshot.investigations.weekly).toHaveLength(12);
    expect(snapshot.generatedAt).toBe(NOW.toISOString());
  });
});

describe("accuracyMetrics (Stage 7)", () => {
  const review = (
    target: AccuracyReviewFact["target"],
    verdict: AccuracyReviewFact["verdict"],
    promptVersion: string | null,
    corrected: { category?: string; priority?: string } = {},
  ): AccuracyReviewFact => ({
    target,
    verdict,
    promptVersion,
    correctedCategory: corrected.category ?? null,
    correctedPriority: corrected.priority ?? null,
  });

  it("is empty with no reviews, with no rate rather than 0%", () => {
    const metrics = accuracyMetrics([]);
    expect(metrics.classification).toMatchObject({ reviews: 0, accuracyRate: null });
    expect(metrics.investigation.byPromptVersion).toEqual([]);
  });

  it("counts verdicts per target and prompt version; partly accurate is not accurate", () => {
    const metrics = accuracyMetrics([
      review("classification", "accurate", "classify-v1"),
      review("classification", "partially_accurate", "classify-v1", { priority: "high" }),
      review("classification", "inaccurate", "classify-v2", { category: "question" }),
      review("investigation", "accurate", "investigate-v2"),
      review("investigation", "inaccurate", null),
    ]);
    expect(metrics.classification).toMatchObject({
      reviews: 3,
      accurate: 1,
      partial: 1,
      inaccurate: 1,
      categoryCorrections: 1,
      priorityCorrections: 1,
    });
    expect(metrics.classification.accuracyRate).toBeCloseTo(1 / 3);
    expect(metrics.classification.byPromptVersion).toEqual([
      { promptVersion: "classify-v1", reviews: 2, accurate: 1, accuracyRate: 0.5 },
      { promptVersion: "classify-v2", reviews: 1, accurate: 0, accuracyRate: 0 },
    ]);
    expect(metrics.investigation.byPromptVersion).toEqual([
      { promptVersion: "investigate-v2", reviews: 1, accurate: 1, accuracyRate: 1 },
      { promptVersion: "unknown", reviews: 1, accurate: 0, accuracyRate: 0 },
    ]);
  });
});
