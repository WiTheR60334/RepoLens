import { describe, expect, it } from "vitest";

import type { RetrievalSignals } from "@/server/db/schema";
import { fuseCandidates, DEFAULT_FUSION_OPTIONS } from "@/server/triage/fusion";
import {
  buildJudgePrompt,
  overallDuplicateStatus,
  rankJudgedCandidates,
  UNASSESSED_EXPLANATION,
  type JudgeCandidate,
  type Judgement,
} from "@/server/triage/judge";

const noMeta = new Map();

describe("fuseCandidates", () => {
  it("ranks an issue found by both searches above one found by either", () => {
    const fused = fuseCandidates({
      vector: [
        { issueId: 1, similarity: 0.9 },
        { issueId: 2, similarity: 0.8 },
      ],
      keyword: [
        { issueId: 3, score: 0.5 },
        { issueId: 2, score: 0.4 },
      ],
      errorMatches: [],
      metadata: noMeta,
      issueLabels: [],
      issueComponents: [],
    });
    expect(fused.map((c) => c.issueId)).toEqual([2, 1, 3]);
    expect(fused[0]!.signals).toMatchObject({
      vectorRank: 2,
      keywordRank: 2,
      vectorSimilarity: 0.8,
    });
  });

  it("boosts an exact error-message match", () => {
    const fused = fuseCandidates({
      vector: [
        { issueId: 1, similarity: 0.9 },
        { issueId: 2, similarity: 0.85 },
      ],
      keyword: [],
      errorMatches: [2],
      metadata: noMeta,
      issueLabels: [],
      issueComponents: [],
    });
    expect(fused[0]!.issueId).toBe(2);
    expect(fused[0]!.signals.errorMessageMatch).toBe(true);
  });

  it("gives small boosts for shared specific labels and components, not generic labels", () => {
    const metadata = new Map([
      [1, { issueId: 1, labels: ["bug"], components: [] }],
      [2, { issueId: 2, labels: ["bug", "dev-server"], components: ["file watcher"] }],
    ]);
    const fused = fuseCandidates({
      vector: [
        { issueId: 1, similarity: 0.9 },
        { issueId: 2, similarity: 0.89 },
      ],
      keyword: [],
      errorMatches: [],
      metadata,
      issueLabels: ["bug", "dev-server"],
      issueComponents: ["File watcher"],
    });
    expect(fused[0]!.issueId).toBe(2);
    expect(fused[0]!.signals.sharedLabels).toEqual(["dev-server"]);
    expect(fused[0]!.signals.sharedComponents).toEqual(["file watcher"]);
    expect(fused.find((c) => c.issueId === 1)!.signals.sharedLabels).toEqual([]);
  });

  it("returns at most the limit", () => {
    const vector = Array.from({ length: 30 }, (_, i) => ({
      issueId: i + 1,
      similarity: 0.5,
    }));
    expect(
      fuseCandidates(
        {
          vector,
          keyword: [],
          errorMatches: [],
          metadata: noMeta,
          issueLabels: [],
          issueComponents: [],
        },
        { ...DEFAULT_FUSION_OPTIONS, limit: 5 },
      ),
    ).toHaveLength(5);
  });
});

const signals = (fusedScore: number): RetrievalSignals => ({
  vectorSimilarity: 0.8,
  vectorRank: 1,
  keywordRank: null,
  keywordScore: null,
  errorMessageMatch: false,
  sharedLabels: [],
  sharedComponents: [],
  fusedScore,
});

const candidate = (issueId: number, fusedScore: number): JudgeCandidate => ({
  issueId,
  number: issueId,
  title: `Issue ${issueId}`,
  body: "body",
  labels: [],
  state: "open",
  stateReason: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  signals: signals(fusedScore),
});

const assessment = (
  id: string,
  verdict: Judgement["assessments"][number]["verdict"],
  confidence: Judgement["assessments"][number]["confidence"] = "high",
) => ({
  candidate_id: id,
  verdict,
  confidence,
  explanation: `${id} ${verdict}`,
  shared_signals: [],
  differences: [],
});

describe("rankJudgedCandidates", () => {
  const candidates = [candidate(10, 0.03), candidate(20, 0.02), candidate(30, 0.01)];

  it("orders by verdict, then confidence, then retrieval score", () => {
    const ranked = rankJudgedCandidates(candidates, {
      assessments: [
        assessment("C1", "not_related"),
        assessment("C2", "related", "medium"),
        assessment("C3", "duplicate"),
      ],
    });
    expect(ranked.map((s) => [s.candidateIssueId, s.verdict, s.rank])).toEqual([
      [30, "duplicate", 1],
      [20, "related", 2],
      [10, "not_related", 3],
    ]);
  });

  it("marks candidates the model skipped as insufficient evidence", () => {
    const ranked = rankJudgedCandidates(candidates, {
      assessments: [assessment("C1", "related")],
    });
    const skipped = ranked.filter((s) => s.verdict === "insufficient_evidence");
    expect(skipped.map((s) => s.candidateIssueId).sort()).toEqual([20, 30]);
    expect(skipped[0]!.explanation).toBe(UNASSESSED_EXPLANATION);
  });

  it("ignores unknown candidate IDs and repeated answers", () => {
    const ranked = rankJudgedCandidates(candidates, {
      assessments: [
        assessment("C9", "duplicate"),
        assessment("candidate 2", "duplicate"),
        assessment("C", "duplicate"),
        assessment("C1", "not_related"),
        assessment("C1", "duplicate"),
      ],
    });
    expect(ranked.find((s) => s.candidateIssueId === 10)!.verdict).toBe("not_related");
    expect(ranked.some((s) => s.verdict === "duplicate")).toBe(false);
  });

  it("downgrades a low-confidence duplicate to related", () => {
    const ranked = rankJudgedCandidates([candidate(10, 0.03)], {
      assessments: [assessment("C1", "duplicate", "low")],
    });
    expect(ranked[0]!.verdict).toBe("related");
  });

  it("with no judgement, every candidate is insufficient evidence", () => {
    const ranked = rankJudgedCandidates(candidates, null, "unusable answer");
    expect(ranked.every((s) => s.verdict === "insufficient_evidence")).toBe(true);
    expect(ranked.map((s) => s.candidateIssueId)).toEqual([10, 20, 30]);
  });
});

describe("overallDuplicateStatus", () => {
  const v = (...verdicts: string[]) => verdicts.map((verdict) => ({ verdict })) as never;
  it.each([
    [v("duplicate", "related"), true, "likely_duplicate"],
    [v("related", "not_related"), true, "possibly_related"],
    [v("not_related"), true, "no_duplicates"],
    [v(), true, "no_duplicates"],
    [v(), null, "no_duplicates"],
    [v(), false, "insufficient_evidence"],
    [v("not_related"), false, "insufficient_evidence"],
    [v("insufficient_evidence", "insufficient_evidence"), true, "insufficient_evidence"],
    [v("duplicate"), false, "likely_duplicate"],
  ])("%j with detail=%s → %s", (suggestions, detail, expected) => {
    expect(overallDuplicateStatus(suggestions, detail as boolean | null)).toBe(expected);
  });
});

describe("buildJudgePrompt", () => {
  it("numbers candidates and wraps every issue text as untrusted data", () => {
    const prompt = buildJudgePrompt(
      { number: 5, title: "New", body: "new body", labels: [] },
      [
        candidate(10, 0.1),
        { ...candidate(20, 0.1), state: "closed", stateReason: "duplicate" },
      ],
    );
    expect(prompt).toContain("<new_issue>");
    expect(prompt).toContain("C1: issue #10, open");
    expect(prompt).toContain("C2: issue #20, closed (duplicate)");
    expect(prompt).toContain("<candidate_C2>");
    // Retrieval scores are not shown to the model, so it judges the texts.
    expect(prompt).not.toContain("0.8");
  });
});
