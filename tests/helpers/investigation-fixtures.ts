import type { EvidenceItem } from "@/server/investigation/evidence";
import {
  assembleEvidence,
  codeKey,
  commitKey,
  issueKey,
  makeEvidence,
  numberLines,
  pullRequestKey,
} from "@/server/investigation/evidence";
import type { ModelReport } from "@/server/investigation/report-schema";

export const SHA = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

const base = {
  url: null,
  path: null,
  startLine: null,
  endLine: null,
  commitSha: null,
  number: null,
  signals: { reasons: [], score: null },
  metadata: {},
};

/** A small, realistic evidence set: the issue, a related issue, code, a commit and a PR. */
export function sampleEvidence(): EvidenceItem[] {
  const code = Array.from({ length: 41 }, (_, i) =>
    i === 20 ? "  return cache.get(key) ?? fetchUser(id);" : `  line ${i + 10};`,
  ).join("\n");
  return assembleEvidence([
    [
      makeEvidence({
        ...base,
        key: issueKey(42),
        kind: "issue",
        title: "Issue #42: Users see stale profile after update",
        number: 42,
        url: "https://github.com/acme/app/issues/42",
        text: "After updating the profile the old name is shown. Stack: at getUser (src/users/cache.ts:30:5)",
      }),
    ],
    [
      makeEvidence({
        ...base,
        key: codeKey("src/users/cache.ts", 10, 50),
        kind: "code",
        title: "src/users/cache.ts lines 10-50",
        path: "src/users/cache.ts",
        startLine: 10,
        endLine: 50,
        commitSha: SHA,
        url: `https://github.com/acme/app/blob/${SHA}/src/users/cache.ts#L10-L50`,
        text: numberLines(code, 10),
      }),
      makeEvidence({
        ...base,
        key: codeKey("src/users/service.ts", 1, 30),
        kind: "code",
        title: "src/users/service.ts lines 1-30",
        path: "src/users/service.ts",
        startLine: 1,
        endLine: 30,
        commitSha: SHA,
        text: numberLines("export function updateUser() {}\n", 1),
      }),
    ],
    [
      makeEvidence({
        ...base,
        key: issueKey(17),
        kind: "issue",
        title: "Issue #17: Cached avatar not refreshed",
        number: 17,
        metadata: { state: "closed", stateReason: "completed" },
        text: "Avatar cache never invalidated. Fixed by #18.",
      }),
    ],
    [
      makeEvidence({
        ...base,
        key: commitKey(SHA),
        kind: "commit",
        title: `Commit ${SHA.slice(0, 12)}: Add user cache`,
        commitSha: SHA,
        text: "Add user cache\n\nChanged files:\n- src/users/cache.ts",
      }),
    ],
    [
      makeEvidence({
        ...base,
        key: pullRequestKey(18),
        kind: "pull_request",
        title: "Pull request #18: Invalidate avatar cache",
        number: 18,
        text: "Fixes #17",
      }),
    ],
  ]).items;
}

/** A model answer that cites only real evidence correctly. */
export function validModelReport(overrides: Partial<ModelReport> = {}): ModelReport {
  return {
    problem_summary:
      "Profile updates are not reflected because the user cache is not invalidated.",
    evidence_sufficiency: "sufficient",
    sufficiency_note: "",
    components: [
      {
        name: "User cache",
        reason: "Serves profile reads",
        evidence_ids: ["FILE-src/users/cache.ts#L10-L50"],
      },
    ],
    facts: [
      {
        statement: "The stack trace points at src/users/cache.ts:30.",
        evidence_ids: ["ISSUE-42"],
      },
    ],
    hypotheses: [
      {
        title: "Cache not invalidated on update",
        explanation:
          "Reads return cache.get(key) first, and updateUser does not clear it.",
        likelihood: "high",
        supporting_evidence_ids: ["FILE-src/users/cache.ts#L10-L50", "ISSUE-17"],
        contradicting_evidence_ids: [],
        how_to_verify: "Update a user and read it back with the cache disabled.",
      },
    ],
    relevant_files: [
      {
        evidence_id: "FILE-src/users/cache.ts#L10-L50",
        path: "src/users/cache.ts",
        start_line: 28,
        end_line: 32,
        reason: "Returns the cached user first",
      },
    ],
    related_issues: [
      {
        evidence_id: "ISSUE-17",
        relationship: "previous_fix",
        explanation: "Same cache bug for avatars, fixed in PR-18.",
      },
    ],
    related_changes: [
      {
        evidence_id: "COMMIT-1a2b3c4d5e6f",
        relationship: "possible_cause",
        explanation: "Introduced the cache.",
      },
      {
        evidence_id: "PR-18",
        relationship: "possible_fix",
        explanation: "Shows how invalidation was added for avatars.",
      },
    ],
    next_steps: [
      {
        step: "Add cache invalidation to updateUser.",
        rationale: "Mirrors PR #18.",
        evidence_ids: ["PR-18"],
      },
    ],
    confidence: "high",
    limitations: [],
    ...overrides,
  };
}
