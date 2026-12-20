import { describe, expect, it } from "vitest";

import { modelReportSchema } from "@/server/investigation/report-schema";
import {
  cleanEvidenceId,
  insufficientEvidenceReport,
  UNVERIFIED_MARKERS,
  validateReport,
} from "@/server/investigation/validate";

import { sampleEvidence, SHA, validModelReport } from "../helpers/investigation-fixtures";

const context = () => ({
  evidence: sampleEvidence(),
  targetNumber: 42,
  retrievalLimitations: [],
});

describe("validateReport: correct citations", () => {
  it("keeps a fully cited report unchanged and records nothing removed", () => {
    const { report, validation, citedKeys } = validateReport(
      validModelReport(),
      context(),
    );
    expect(validation.removed).toBe(0);
    expect(validation.issues).toEqual([]);
    expect(validation.valid).toBe(validation.checked);
    expect(report.facts).toHaveLength(1);
    expect(report.hypotheses[0]).toMatchObject({ supported: true, likelihood: "high" });
    expect(report.relevantFiles).toEqual([
      {
        evidenceId: "FILE-src/users/cache.ts#L10-L50",
        path: "src/users/cache.ts",
        startLine: 28,
        endLine: 32,
        reason: "Returns the cached user first",
      },
    ]);
    expect(report.confidence).toBe("high");
    expect([...citedKeys]).toEqual(
      expect.arrayContaining(["ISSUE-42", "ISSUE-17", "PR-18", "COMMIT-1a2b3c4d5e6f"]),
    );
  });

  it("takes commit SHAs and PR numbers from the evidence, not from the model", () => {
    const { report } = validateReport(validModelReport(), context());
    expect(report.relatedChanges).toEqual([
      expect.objectContaining({
        kind: "commit",
        ref: SHA,
        evidenceId: "COMMIT-1a2b3c4d5e6f",
      }),
      expect.objectContaining({ kind: "pull_request", ref: "18", evidenceId: "PR-18" }),
    ]);
    expect(report.relatedIssues[0]).toMatchObject({ number: 17, evidenceId: "ISSUE-17" });
  });

  it("accepts IDs wrapped in brackets or quotes, and a full commit SHA", () => {
    expect(cleanEvidenceId("[ISSUE-17]")).toBe("ISSUE-17");
    expect(cleanEvidenceId("`PR-18`.")).toBe("PR-18");
    const { report, validation } = validateReport(
      validModelReport({
        related_changes: [
          { evidence_id: `COMMIT-${SHA}`, relationship: "context", explanation: "" },
        ],
        facts: [{ statement: "Issue text.", evidence_ids: ['"ISSUE-42"'] }],
      }),
      context(),
    );
    expect(validation.removed).toBe(0);
    expect(report.relatedChanges[0]?.evidenceId).toBe("COMMIT-1a2b3c4d5e6f");
  });
});

describe("validateReport: incorrect citations", () => {
  it("drops evidence IDs that were never retrieved", () => {
    const { report, validation } = validateReport(
      validModelReport({
        facts: [
          { statement: "Real fact.", evidence_ids: ["ISSUE-42", "ISSUE-999"] },
          { statement: "Invented fact.", evidence_ids: ["COMMIT-deadbeefcafe"] },
        ],
      }),
      context(),
    );
    expect(report.facts).toEqual([
      { statement: "Real fact.", evidenceIds: ["ISSUE-42"], basis: "issue_report" },
    ]);
    expect(validation.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "unknown_evidence", location: "facts[0]" }),
        expect.objectContaining({ kind: "unknown_evidence", location: "facts[1]" }),
        expect.objectContaining({ kind: "uncited_fact", location: "facts[1]" }),
      ]),
    );
  });

  it("drops facts and components with no citation at all", () => {
    const { report, validation } = validateReport(
      validModelReport({
        facts: [{ statement: "Unbacked claim.", evidence_ids: [] }],
        components: [{ name: "Billing", reason: "guess", evidence_ids: [] }],
      }),
      context(),
    );
    expect(report.facts).toEqual([]);
    expect(report.components).toEqual([]);
    expect(validation.issues.filter((i) => i.kind === "uncited_fact")).toHaveLength(2);
  });

  it("marks a hypothesis without valid support as unsupported and low likelihood", () => {
    const { report } = validateReport(
      validModelReport({
        hypotheses: [
          {
            title: "Race in the session store",
            explanation: "Maybe.",
            likelihood: "high",
            supporting_evidence_ids: ["FILE-src/session.ts#L1-L20"],
            contradicting_evidence_ids: [],
            how_to_verify: "",
          },
        ],
      }),
      context(),
    );
    expect(report.hypotheses[0]).toMatchObject({
      supported: false,
      likelihood: "low",
      supportingEvidenceIds: [],
    });
  });

  it("rejects citations of the wrong kind", () => {
    const { report, validation } = validateReport(
      validModelReport({
        related_issues: [
          { evidence_id: "PR-18", relationship: "context", explanation: "" },
          {
            evidence_id: "ISSUE-42",
            relationship: "same_problem",
            explanation: "itself",
          },
        ],
        related_changes: [
          { evidence_id: "ISSUE-17", relationship: "context", explanation: "" },
        ],
      }),
      context(),
    );
    expect(report.relatedIssues).toEqual([]);
    expect(report.relatedChanges).toEqual([]);
    expect(
      validation.issues.filter((i) => i.kind === "wrong_evidence_kind"),
    ).toHaveLength(3);
  });

  it("rejects a file path that is not in the evidence", () => {
    const { report, validation } = validateReport(
      validModelReport({
        relevant_files: [
          {
            evidence_id: "FILE-src/users/cache.ts#L10-L50",
            path: "src/users/store.ts",
            start_line: 12,
            end_line: 14,
            reason: "",
          },
        ],
      }),
      context(),
    );
    expect(report.relevantFiles).toEqual([]);
    expect(validation.issues[0]).toMatchObject({ kind: "path_mismatch" });
  });

  it("rejects line ranges outside the excerpt the model saw", () => {
    const { report, validation } = validateReport(
      validModelReport({
        relevant_files: [
          {
            evidence_id: "FILE-src/users/cache.ts#L10-L50",
            path: "src/users/cache.ts",
            start_line: 45,
            end_line: 80,
            reason: "",
          },
          {
            evidence_id: "FILE-src/users/cache.ts#L10-L50",
            path: "src/users/cache.ts",
            start_line: 1,
            end_line: 5,
            reason: "",
          },
        ],
      }),
      context(),
    );
    expect(report.relevantFiles).toEqual([]);
    expect(validation.issues.map((i) => i.kind)).toEqual([
      "line_range_outside_evidence",
      "line_range_outside_evidence",
    ]);
  });

  it("rejects reversed, zero and fractional line numbers", () => {
    const { report, validation } = validateReport(
      validModelReport({
        relevant_files: [
          {
            evidence_id: "FILE-src/users/cache.ts#L10-L50",
            path: "src/users/cache.ts",
            start_line: 30,
            end_line: 20,
            reason: "",
          },
          {
            evidence_id: "FILE-src/users/cache.ts#L10-L50",
            path: "src/users/cache.ts",
            start_line: 0,
            end_line: 20,
            reason: "",
          },
        ],
      }),
      context(),
    );
    expect(report.relevantFiles).toEqual([]);
    expect(validation.issues.every((i) => i.kind === "invalid_line_range")).toBe(true);
    expect(
      modelReportSchema.safeParse({
        ...validModelReport(),
        relevant_files: [
          { evidence_id: "x", path: "a", start_line: 1.5, end_line: 2, reason: "" },
        ],
      }).success,
    ).toBe(false);
  });

  it("re-points a file range to the excerpt that contains it when the cited ID is wrong", () => {
    const { report } = validateReport(
      validModelReport({
        relevant_files: [
          {
            evidence_id: "FILE-src/users/cache.ts#L1-L9",
            path: "src/users/cache.ts",
            start_line: 20,
            end_line: 25,
            reason: "",
          },
        ],
      }),
      context(),
    );
    expect(report.relevantFiles[0]?.evidenceId).toBe("FILE-src/users/cache.ts#L10-L50");
  });

  it("removes duplicate file entries", () => {
    const entry = {
      evidence_id: "FILE-src/users/cache.ts#L10-L50",
      path: "src/users/cache.ts",
      start_line: 28,
      end_line: 32,
      reason: "",
    };
    const { report, validation } = validateReport(
      validModelReport({ relevant_files: [entry, entry] }),
      context(),
    );
    expect(report.relevantFiles).toHaveLength(1);
    expect(validation.issues[0]?.kind).toBe("duplicate_entry");
  });
});

describe("validateReport: invented references in free text", () => {
  it("removes commit SHAs that are not in the evidence and keeps known ones", () => {
    const { report, validation } = validateReport(
      validModelReport({
        problem_summary:
          "Regression from commit 9f8e7d6c5b4a, introduced after 1a2b3c4d5e6f.",
      }),
      context(),
    );
    expect(report.problemSummary).toBe(
      `Regression from commit ${UNVERIFIED_MARKERS.commit}, introduced after 1a2b3c4d5e6f.`,
    );
    expect(validation.issues).toEqual([
      expect.objectContaining({
        kind: "unverified_mention",
        location: "problem_summary",
      }),
    ]);
  });

  it("removes PR and issue numbers that are not in the evidence", () => {
    const { report } = validateReport(
      validModelReport({
        sufficiency_note:
          "See PR #77 and issue 12; #17 and PR #18 are real, #42 is this issue.",
      }),
      context(),
    );
    expect(report.sufficiencyNote).toBe(
      `See ${UNVERIFIED_MARKERS.reference} and ${UNVERIFIED_MARKERS.reference}; #17 and PR #18 are real, #42 is this issue.`,
    );
  });

  it("removes invented file paths and lines outside the excerpts, keeps real ones", () => {
    const { report } = validateReport(
      validModelReport({
        hypotheses: [
          {
            title: "Stale read",
            explanation:
              "src/users/cache.ts:30 returns early; src/users/cache.ts:400 and lib/db/pool.ts are not shown.",
            likelihood: "medium",
            supporting_evidence_ids: ["ISSUE-42"],
            contradicting_evidence_ids: [],
            how_to_verify: "Check src/users/service.ts.",
          },
        ],
      }),
      context(),
    );
    expect(report.hypotheses[0]?.explanation).toBe(
      `src/users/cache.ts:30 returns early; ${UNVERIFIED_MARKERS.location} and ${UNVERIFIED_MARKERS.location} are not shown.`,
    );
    expect(report.hypotheses[0]?.verification).toBe("Check src/users/service.ts.");
  });

  it("removes unknown evidence IDs and links written into prose", () => {
    const { report } = validateReport(
      validModelReport({
        next_steps: [
          {
            step: "Compare ISSUE-17 with ISSUE-555 and read https://evil.example/x?d=secret",
            rationale: "Also see https://github.com/acme/app/issues/42",
            evidence_ids: [],
          },
        ],
      }),
      context(),
    );
    expect(report.nextSteps[0]?.step).toBe(
      `Compare ISSUE-17 with ${UNVERIFIED_MARKERS.evidence} and read ${UNVERIFIED_MARKERS.link}`,
    );
    expect(report.nextSteps[0]?.rationale).toBe(
      "Also see https://github.com/acme/app/issues/42",
    );
  });

  it("does not treat product names or versions as file paths", () => {
    const { report, validation } = validateReport(
      validModelReport({
        problem_summary: "Happens on Node.js 24.1.0 with Next.js, e.g. in v1.2.3.",
      }),
      context(),
    );
    expect(report.problemSummary).toBe(
      "Happens on Node.js 24.1.0 with Next.js, e.g. in v1.2.3.",
    );
    expect(validation.removed).toBe(0);
  });

  it("keeps a reference that appears in the evidence text (quoted from the issue)", () => {
    const { report, validation } = validateReport(
      validModelReport({ problem_summary: "Issue #17 says it was fixed by #18." }),
      context(),
    );
    expect(report.problemSummary).toBe("Issue #17 says it was fixed by #18.");
    expect(validation.removed).toBe(0);
  });
});

describe("validateReport: sufficiency and confidence", () => {
  it("lowers confidence when many citations were wrong", () => {
    const { report } = validateReport(
      validModelReport({
        facts: [
          { statement: "a", evidence_ids: ["ISSUE-1"] },
          { statement: "b", evidence_ids: ["ISSUE-2"] },
          { statement: "c", evidence_ids: ["ISSUE-3"] },
          { statement: "d", evidence_ids: ["ISSUE-42"] },
        ],
      }),
      context(),
    );
    expect(report.modelConfidence).toBe("high");
    expect(report.confidence).toBe("medium");
    expect(report.limitations.join(" ")).toMatch(/could not be verified/);
  });

  it("caps confidence at low when the model says evidence is insufficient", () => {
    const { report } = validateReport(
      validModelReport({ evidence_sufficiency: "insufficient", confidence: "high" }),
      context(),
    );
    expect(report.confidence).toBe("low");
  });

  it("forces insufficient when only the issue itself was retrieved", () => {
    const only = sampleEvidence().filter((item) => item.key === "ISSUE-42");
    const { report } = validateReport(
      validModelReport({ relevant_files: [], related_issues: [], related_changes: [] }),
      { evidence: only, targetNumber: 42, retrievalLimitations: [] },
    );
    expect(report.evidenceSufficiency).toBe("insufficient");
    expect(report.confidence).toBe("low");
    expect(report.limitations[0]).toMatch(/issue text alone/);
  });

  it("says when evidence contained AI-directed text, and carries retrieval limitations", () => {
    const evidence = sampleEvidence();
    evidence[0] = { ...evidence[0]!, injectionFlags: ["override_instructions"] };
    const { report } = validateReport(validModelReport(), {
      evidence,
      targetNumber: 42,
      retrievalLimitations: ["Commits could not be read."],
    });
    expect(report.limitations[0]).toBe("Commits could not be read.");
    expect(report.limitations.join(" ")).toMatch(
      /ISSUE-42\) contained text that looks like instructions/,
    );
  });

  it("builds an insufficient-evidence report without a model", () => {
    const { report, validation } = insufficientEvidenceReport({
      evidence: [],
      targetNumber: 9,
      retrievalLimitations: ["No code indexed."],
      title: "It broke",
    });
    expect(report).toMatchObject({
      evidenceSufficiency: "insufficient",
      confidence: "low",
      hypotheses: [],
    });
    expect(report.limitations).toContain("No code indexed.");
    expect(validation.checked).toBe(0);
  });
});
