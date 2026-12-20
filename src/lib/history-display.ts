/**
 * Labels for linked commits and pull requests on the issue page.
 * Client-safe: plain values in, strings out.
 */

export const LINK_RELATION_LABELS: Record<string, string> = {
  closed_by: "Closed the issue",
  referenced_by: "Commit message mentions the issue",
  fixes: "Says it fixes the issue",
  mentions: "Mentions the issue",
};

/** How RepoLens knows about a link. */
export const LINK_ORIGIN_LABELS: Record<string, string> = {
  github: "GitHub event",
  extracted: "Read in the pull request text",
};

export const PULL_STATE_LABELS: Record<string, string> = {
  open: "Open",
  closed: "Closed without merging",
  merged: "Merged",
};

/** "Reopened 2 times" style summary of an issue's close/reopen history. */
export function reopenSummary(events: readonly { event: string }[]): string | null {
  const reopens = events.filter((event) => event.event === "reopened").length;
  const closes = events.filter((event) => event.event === "closed").length;
  if (reopens === 0 && closes === 0) return null;
  const parts = [
    `Closed ${closes} ${closes === 1 ? "time" : "times"}`,
    `reopened ${reopens} ${reopens === 1 ? "time" : "times"}`,
  ];
  return `${parts.join(", ")} (GitHub issue events).`;
}
