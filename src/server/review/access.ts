import "server-only";

import { and, eq } from "drizzle-orm";

import type { Executor } from "@/server/db/client";
import { issues, type IssueRow } from "@/server/db/schema";
import {
  findRepositoryForUser,
  type UserRepository,
} from "@/server/github-app/installations";

/**
 * Review actions are allowed on issues of repositories the person manages
 * (through an installation they verified), that are tracked and public
 * (D1). Anything else looks the same as an unknown issue.
 */
export type ReviewableIssue = { issue: IssueRow; repo: UserRepository };

function reviewable(repo: UserRepository | null): repo is UserRepository {
  return repo !== null && repo.selectedAt !== null && repo.visibility === "public";
}

export async function loadIssueForUser(
  db: Executor,
  userId: string,
  issueId: number,
): Promise<ReviewableIssue | null> {
  const [issue] = await db.select().from(issues).where(eq(issues.id, issueId));
  if (!issue) return null;
  const repo = await findRepositoryForUser(db, userId, issue.repositoryId);
  return reviewable(repo) ? { issue, repo } : null;
}

export async function loadIssueByNumberForUser(
  db: Executor,
  userId: string,
  repositoryId: number,
  number: number,
): Promise<ReviewableIssue | null> {
  const repo = await findRepositoryForUser(db, userId, repositoryId);
  if (!reviewable(repo)) return null;
  const [issue] = await db
    .select()
    .from(issues)
    .where(and(eq(issues.repositoryId, repositoryId), eq(issues.number, number)));
  return issue ? { issue, repo } : null;
}

export const actorOf = (userId: string) => `user:${userId}`;
