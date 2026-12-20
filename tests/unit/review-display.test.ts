import { describe, expect, it } from "vitest";

import {
  commentNoticeCode,
  describeActivity,
  describeCommentStatus,
  formatTimestamp,
  reviewNotice,
} from "@/lib/review-display";

describe("describeCommentStatus", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  const stale = 120_000;

  it("labels each status", () => {
    expect(
      describeCommentStatus(
        { status: "pending", errorCode: null, publishStartedAt: null },
        now,
        stale,
      ).label,
    ).toBe("Awaiting approval");
    expect(
      describeCommentStatus(
        { status: "published", errorCode: null, publishStartedAt: null },
        now,
        stale,
      ),
    ).toEqual({ label: "Posted on GitHub", tone: "positive" });
    expect(
      describeCommentStatus(
        { status: "failed", errorCode: "permission_denied", publishStartedAt: null },
        now,
        stale,
      ),
    ).toEqual({ label: "Not posted", tone: "negative" });
  });

  it("says when the outcome is unknown, including a stuck attempt", () => {
    expect(
      describeCommentStatus(
        { status: "failed", errorCode: "outcome_unknown", publishStartedAt: null },
        now,
        stale,
      ).label,
    ).toBe("Outcome unknown");
    expect(
      describeCommentStatus(
        {
          status: "publishing",
          errorCode: null,
          publishStartedAt: new Date(now.getTime() - stale - 1),
        },
        now,
        stale,
      ).label,
    ).toBe("Outcome unknown: approve again to check");
    expect(
      describeCommentStatus(
        {
          status: "publishing",
          errorCode: null,
          publishStartedAt: new Date(now.getTime() - 1_000),
        },
        now,
        stale,
      ).label,
    ).toBe("Posting…");
  });
});

describe("describeActivity", () => {
  it("describes review actions with their details", () => {
    expect(
      describeActivity({
        action: "classification.reviewed",
        metadata: { verdict: "inaccurate" },
      }),
    ).toBe("reviewed the classification (Inaccurate)");
    expect(
      describeActivity({
        action: "duplicate.confirmed",
        metadata: { candidateIssueNumber: 4 },
      }),
    ).toBe("confirmed a duplicate (#4)");
    expect(
      describeActivity({
        action: "comment.publish_failed",
        metadata: { kind: "duplicate_notice", errorCode: "rate_limited" },
      }),
    ).toBe(
      "tried to post a comment; GitHub did not accept it (Duplicate notice, rate limited)",
    );
    expect(
      describeActivity({
        action: "reanalysis.requested",
        metadata: { target: "triage", reason: "new_information" },
      }),
    ).toBe("requested a reanalysis (triage, There is new information)");
    expect(
      describeActivity({
        action: "comment.published",
        metadata: { kind: "investigation_summary", foundExisting: true },
      }),
    ).toBe(
      "posted a comment on GitHub (Investigation summary, found the earlier attempt on GitHub)",
    );
  });

  it("falls back to the raw action for unknown ones", () => {
    expect(describeActivity({ action: "something.else", metadata: {} })).toBe(
      "something.else",
    );
  });
});

describe("reviewNotice", () => {
  it("shows only known codes", () => {
    expect(reviewNotice("comment_published")).toEqual({
      tone: "positive",
      message: "Comment posted on GitHub.",
    });
    expect(reviewNotice("<script>")).toBeNull();
    expect(reviewNotice(["comment_published"])).toBeNull();
    expect(reviewNotice(undefined)).toBeNull();
  });

  it("has a notice for every outcome the comment, feedback and reanalysis actions produce", () => {
    const commentOutcomes = [
      // draft
      "drafted",
      "exists",
      "not_available",
      "not_found",
      // edit
      "edited",
      "unchanged",
      "comment_changed",
      "invalid_body",
      "not_editable",
      // reject
      "rejected",
      "already_rejected",
      "already_published",
      "publishing",
      // approve
      "published",
      "failed",
      "already_publishing",
      "duplicate_comment",
      "retry_later",
      "repository_unavailable",
      "not_configured",
    ];
    const missing = [
      ...commentOutcomes.map(commentNoticeCode),
      ...["recorded", "updated", "unchanged", "not_available"].map(
        (o) => `feedback_${o}`,
      ),
      ...["queued", "already_active", "not_configured"].map((o) => `reanalysis_${o}`),
      "failed",
    ].filter((code) => reviewNotice(code) === null);
    expect(missing).toEqual([]);
    expect(commentNoticeCode("comment_changed")).toBe("comment_changed");
  });
});

describe("formatTimestamp", () => {
  it("formats in UTC to the minute", () => {
    expect(formatTimestamp(new Date("2026-12-20T05:07:59Z"))).toBe(
      "2026-12-20 05:07 UTC",
    );
  });
});
