import { describe, expect, it } from "vitest";

import { describeIndexStatus, type IndexRunView } from "@/lib/index-status-display";

const run = (overrides: Partial<IndexRunView>): IndexRunView => ({
  status: "completed",
  phase: "done",
  filesToFetch: 0,
  filesIndexed: 0,
  filesSkipped: 0,
  filesFailed: 0,
  filesUnchanged: 0,
  filesAdded: 0,
  filesModified: 0,
  filesDeleted: 0,
  filesOverLimit: 0,
  targetCommitSha: "abcdef1234567890",
  rateLimitedUntil: null,
  errorCode: null,
  finishedAt: null,
  ...overrides,
});
const stored = { indexedFiles: 12, skippedFiles: 1 };

describe("describeIndexStatus", () => {
  it("describes a repository that was never indexed", () => {
    expect(describeIndexStatus(null, stored)).toMatchObject({
      label: "Not indexed yet",
      active: false,
    });
  });

  it("shows progress while fetching", () => {
    expect(
      describeIndexStatus(
        run({
          status: "running",
          phase: "fetching",
          filesToFetch: 40,
          filesIndexed: 9,
          filesSkipped: 1,
        }),
        stored,
      ),
    ).toMatchObject({ label: "Indexing 10/40 files", active: true, tone: "progress" });
  });

  it("explains a rate-limit wait", () => {
    const now = new Date("2026-12-18T06:00:00Z");
    const display = describeIndexStatus(
      run({
        status: "running",
        phase: "fetching",
        rateLimitedUntil: new Date("2026-12-18T06:45:00Z"),
      }),
      stored,
      now,
    );
    expect(display.label).toBe("Waiting for GitHub rate limit");
    expect(display.detail).toContain("06:45 UTC");
  });

  it("summarizes a completed run, including an unchanged one", () => {
    expect(describeIndexStatus(run({}), stored)).toMatchObject({
      label: "Indexed abcdef1 · 12 files",
      detail: "no changes",
      tone: "positive",
    });
    expect(
      describeIndexStatus(
        run({ filesAdded: 2, filesModified: 1, filesFailed: 1 }),
        stored,
      ),
    ).toMatchObject({
      detail: "2 added, 1 changed, 0 removed · 1 failed",
      tone: "negative",
    });
  });

  it("explains known failures without leaking raw errors", () => {
    expect(
      describeIndexStatus(run({ status: "failed", errorCode: "not_public" }), stored),
    ).toMatchObject({
      label: "Indexing failed",
      detail: "the repository is no longer public",
    });
    expect(
      describeIndexStatus(run({ status: "failed", errorCode: "unexpected" }), stored)
        .detail,
    ).toBe("an unexpected error; try again");
  });
});
