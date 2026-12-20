import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  issueEvents,
  issueLinks,
  repositoryCommits,
  repositoryPullRequests,
  type IssueLinkOrigin,
  type IssueLinkRelation,
} from "@/server/db/schema";

/** One commit or pull request linked to an issue, with every way it is linked. */
export type LinkedWorkItem = {
  kind: "commit" | "pull_request";
  /** Full SHA, or the pull request number as text. */
  ref: string;
  title: string | null;
  url: string;
  relations: { relation: IssueLinkRelation; origin: IssueLinkOrigin }[];
  occurredAt: Date | null;
  author: string | null;
  /** Pull requests: open, closed or merged. */
  state: "open" | "closed" | "merged" | null;
  /** Changed paths; null until read from GitHub. */
  files: string[] | null;
  fileCount: number | null;
  /** Links to each changed file at this commit (commits only). */
  fileUrlBase: string | null;
  detailsError: string | null;
};

export type IssueHistoryView = {
  items: LinkedWorkItem[];
  /** "closed" and "reopened" events from GitHub, oldest first. */
  events: {
    event: string;
    actor: string | null;
    occurredAt: Date;
    commitSha: string | null;
  }[];
};

/** Linked commits and pull requests of one issue, GitHub-stated links first. */
export async function getIssueHistory(
  db: Database,
  repositoryId: number,
  issueId: number,
): Promise<IssueHistoryView> {
  const [links, events] = await Promise.all([
    db
      .select()
      .from(issueLinks)
      .where(
        and(eq(issueLinks.repositoryId, repositoryId), eq(issueLinks.issueId, issueId)),
      )
      .orderBy(asc(issueLinks.occurredAt), asc(issueLinks.id)),
    db
      .select({
        event: issueEvents.event,
        actor: issueEvents.actorLogin,
        occurredAt: issueEvents.occurredAt,
        commitSha: issueEvents.commitSha,
      })
      .from(issueEvents)
      .where(
        and(
          eq(issueEvents.issueId, issueId),
          inArray(issueEvents.event, ["closed", "reopened"]),
        ),
      )
      .orderBy(asc(issueEvents.occurredAt), asc(issueEvents.id)),
  ]);
  const shas = [
    ...new Set(links.filter((l) => l.targetKind === "commit").map((l) => l.targetRef)),
  ];
  const numbers = [
    ...new Set(
      links
        .filter((l) => l.targetKind === "pull_request")
        .map((l) => Number(l.targetRef)),
    ),
  ];
  const [commits, pulls] = await Promise.all([
    shas.length > 0
      ? db
          .select()
          .from(repositoryCommits)
          .where(
            and(
              eq(repositoryCommits.repositoryId, repositoryId),
              inArray(repositoryCommits.sha, shas),
            ),
          )
      : [],
    numbers.length > 0
      ? db
          .select()
          .from(repositoryPullRequests)
          .where(
            and(
              eq(repositoryPullRequests.repositoryId, repositoryId),
              inArray(repositoryPullRequests.number, numbers),
            ),
          )
      : [],
  ]);
  const commitBySha = new Map(commits.map((row) => [row.sha, row]));
  const pullByNumber = new Map(pulls.map((row) => [String(row.number), row]));

  const items = new Map<string, LinkedWorkItem>();
  for (const link of links) {
    const key = `${link.targetKind}:${link.targetRef}`;
    let item = items.get(key);
    if (!item) {
      if (link.targetKind === "commit") {
        const commit = commitBySha.get(link.targetRef);
        if (!commit) continue;
        item = {
          kind: "commit",
          ref: commit.sha,
          title: commit.message?.split("\n")[0]?.slice(0, 200) ?? null,
          url: commit.htmlUrl,
          relations: [],
          occurredAt: commit.committedAt ?? link.occurredAt,
          author: commit.authorLogin,
          state: null,
          files: commit.changedFiles,
          fileCount: commit.changedFileCount,
          fileUrlBase: commit.htmlUrl.replace(
            /\/commit\/[0-9a-f]+$/i,
            `/blob/${commit.sha}/`,
          ),
          detailsError: commit.detailsError,
        };
      } else {
        const pull = pullByNumber.get(link.targetRef);
        if (!pull) continue;
        item = {
          kind: "pull_request",
          ref: String(pull.number),
          title: pull.title,
          url: pull.htmlUrl,
          relations: [],
          occurredAt: pull.mergedAt ?? pull.githubCreatedAt,
          author: pull.authorLogin,
          state: pull.mergedAt ? "merged" : pull.state === "open" ? "open" : "closed",
          files: pull.changedFiles,
          fileCount: pull.changedFileCount,
          fileUrlBase: null,
          detailsError: pull.detailsError,
        };
      }
      items.set(key, item);
    }
    item.relations.push({ relation: link.relation, origin: link.origin });
  }
  const strength = (item: LinkedWorkItem) =>
    Math.min(...item.relations.map((r) => RELATION_ORDER.indexOf(r.relation)));
  return {
    items: [...items.values()].sort(
      (a, b) =>
        strength(a) - strength(b) ||
        (a.occurredAt?.getTime() ?? 0) - (b.occurredAt?.getTime() ?? 0),
    ),
    events,
  };
}

/** Strongest first: GitHub-stated closes, fixes claimed in text, then references. */
const RELATION_ORDER: IssueLinkRelation[] = [
  "closed_by",
  "fixes",
  "referenced_by",
  "mentions",
];
