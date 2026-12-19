import "server-only";

import { toGitHubError } from "@/server/github-api/errors";
import { createInstallationClient } from "@/server/github-app/clients";
import {
  INVESTIGATION_TOKEN_PERMISSIONS,
  type GitHubAppConfig,
} from "@/server/github-app/config";
import type { GitHubClient } from "@/server/github-api/client";

import type {
  CommitDetail,
  CommitSummary,
  HistorySource,
  IssueComment,
  PullRequestSummary,
  TimelineRef,
} from "./history";

/*
 * HistorySource over the GitHub REST API, through the App installation with
 * a read-only token narrowed to one repository. Addressed by repository ID
 * so renames are followed. GET requests only.
 */

type Json = Record<string, unknown>;
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);
const login = (value: unknown): string | null =>
  value && typeof value === "object" ? str((value as Json).login) : null;

function toCommit(raw: Json): CommitSummary {
  const commit = (raw.commit ?? {}) as Json;
  const author = (commit.author ?? {}) as Json;
  return {
    sha: String(raw.sha),
    message: str(commit.message) ?? "",
    author: login(raw.author) ?? str(author.name),
    date: str(author.date),
    htmlUrl: str(raw.html_url) ?? "",
  };
}

function toPullRequest(raw: Json): PullRequestSummary {
  return {
    number: Number(raw.number),
    title: str(raw.title) ?? "",
    body: str(raw.body) ?? "",
    state: str(raw.state) ?? "open",
    mergedAt: str(raw.merged_at),
    author: login(raw.user),
    updatedAt: str(raw.updated_at),
    htmlUrl: str(raw.html_url) ?? "",
  };
}

/** Pull request and commit references from timeline events. */
export function timelineRefs(events: readonly Json[]): TimelineRef[] {
  const refs: TimelineRef[] = [];
  for (const event of events) {
    const name = str(event.event) ?? "";
    const commitId = str(event.commit_id);
    if ((name === "referenced" || name === "closed") && commitId) {
      refs.push({ kind: "commit", sha: commitId, event: name });
      continue;
    }
    if (name === "cross-referenced") {
      const source = ((event.source ?? {}) as Json).issue as Json | undefined;
      if (source && source.pull_request && num(source.number) !== null) {
        refs.push({ kind: "pull_request", number: num(source.number)!, event: name });
      }
    }
  }
  return refs;
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toGitHubError(error);
  }
}

export function createGitHubHistorySource(
  client: GitHubClient,
  githubRepoId: number,
): HistorySource {
  const repository_id = githubRepoId;
  return {
    async listIssueComments(issueNumber, perPage) {
      const { data } = await call(() =>
        client.request(
          "GET /repositories/{repository_id}/issues/{issue_number}/comments",
          {
            repository_id,
            issue_number: issueNumber,
            per_page: perPage,
          },
        ),
      );
      return (data as Json[]).map((raw): IssueComment => ({
        id: Number(raw.id),
        body: str(raw.body) ?? "",
        author: login(raw.user),
        createdAt: str(raw.created_at) ?? "",
        htmlUrl: str(raw.html_url) ?? "",
      }));
    },
    async listTimeline(issueNumber) {
      const { data } = await call(() =>
        client.request(
          "GET /repositories/{repository_id}/issues/{issue_number}/timeline",
          {
            repository_id,
            issue_number: issueNumber,
            per_page: 100,
          },
        ),
      );
      return timelineRefs(data as Json[]);
    },
    async listCommits({ path, perPage }) {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}/commits", {
          repository_id,
          per_page: perPage,
          ...(path ? { path } : {}),
        }),
      );
      return (data as Json[]).map(toCommit);
    },
    async getCommit(sha) {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}/commits/{ref}", {
          repository_id,
          ref: sha,
        }),
      );
      const raw = data as Json;
      const files = Array.isArray(raw.files) ? (raw.files as Json[]) : [];
      return {
        ...toCommit(raw),
        files: files.slice(0, 50).map((file) => ({
          filename: str(file.filename) ?? "",
          status: str(file.status) ?? "modified",
          additions: num(file.additions) ?? 0,
          deletions: num(file.deletions) ?? 0,
          patch: str(file.patch),
        })),
      } satisfies CommitDetail;
    },
    async listPullRequests(perPage) {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}/pulls", {
          repository_id,
          state: "all",
          sort: "updated",
          direction: "desc",
          per_page: perPage,
        }),
      );
      return (data as Json[]).map(toPullRequest);
    },
    async getPullRequest(number) {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}/pulls/{pull_number}", {
          repository_id,
          pull_number: number,
        }),
      );
      return toPullRequest(data as Json);
    },
    async listPullRequestFiles(number, perPage) {
      const { data } = await call(() =>
        client.request("GET /repositories/{repository_id}/pulls/{pull_number}/files", {
          repository_id,
          pull_number: number,
          per_page: perPage,
        }),
      );
      return (data as Json[]).map((file) => str(file.filename) ?? "").filter(Boolean);
    },
  };
}

export async function createInstallationHistorySource(
  config: GitHubAppConfig,
  githubInstallationId: number,
  githubRepoId: number,
): Promise<HistorySource> {
  const client = await createInstallationClient(config, githubInstallationId, {
    repositoryIds: [githubRepoId],
    permissions: INVESTIGATION_TOKEN_PERMISSIONS,
  });
  return createGitHubHistorySource(client, githubRepoId);
}
