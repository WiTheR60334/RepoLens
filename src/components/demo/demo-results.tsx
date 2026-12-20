import "server-only";

import { ExternalLinkIcon, GitForkIcon, InboxIcon, StarIcon } from "lucide-react";
import { headers } from "next/headers";

import { NoticeBanner } from "@/components/repos/notice-banner";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  parseRepositoryUrl,
  REPOSITORY_URL_ERROR_MESSAGES,
} from "@/lib/github-repository-url";
import { getSignedInUser, getUserGitHubToken } from "@/server/auth/session";
import type { RateLimitSnapshot } from "@/server/github-api/errors";
import { clientIpFrom } from "@/server/shared/rate-limit";
import {
  DEMO_ISSUE_LIMIT,
  getPublicRepository,
  type DemoAuth,
} from "@/server/public-demo/get-public-repository";

const timeFormat = new Intl.DateTimeFormat("en", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});
const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** Honest description of whose quota a lookup used and what is left. */
function QuotaNote({
  auth,
  rateLimit,
}: {
  auth: DemoAuth;
  rateLimit: RateLimitSnapshot | null;
}) {
  const who =
    auth === "user"
      ? "Requests used your own GitHub account's quota (read-only, public data)."
      : "You are not signed in, so requests were made without a token. GitHub allows 60 unauthenticated requests an hour, shared by everyone using this server's IP address. Sign in to use your own quota of 5,000 an hour.";
  return (
    <p className="text-xs text-muted-foreground">
      {who}
      {rateLimit
        ? ` ${rateLimit.remaining} of ${rateLimit.limit} requests left; resets at ${timeFormat.format(rateLimit.resetAt)}.`
        : ""}
    </p>
  );
}

export async function DemoResults({ url }: { url: string }) {
  const parsed = parseRepositoryUrl(url);
  if (!parsed.ok) {
    return (
      <NoticeBanner
        notice={{
          tone: "negative",
          message: REPOSITORY_URL_ERROR_MESSAGES[parsed.error],
        }}
      />
    );
  }

  const user = await getSignedInUser();
  const userToken = user ? await getUserGitHubToken(user) : null;
  const result = await getPublicRepository(parsed.value, {
    userToken,
    clientKey: clientIpFrom(await headers()),
  });

  if (!result.ok) {
    const message =
      result.error === "not_found"
        ? `GitHub has no public repository at ${parsed.value.fullName}. Private repositories are not shown in demo mode.`
        : result.error === "not_public"
          ? "That repository is not public. Demo mode only reads public repositories."
          : result.error === "rate_limited"
            ? `GitHub's rate limit for these requests is used up${
                result.retryAt
                  ? ` until ${timeFormat.format(new Date(result.retryAt))}`
                  : ""
              }. RepoLens does not retry or work around it.`
            : result.error === "too_many_requests"
              ? `You have made many lookups without signing in. Try again after ${
                  result.retryAt
                    ? timeFormat.format(new Date(result.retryAt))
                    : "a few minutes"
                }, or sign in to use your own GitHub quota. This keeps the shared quota available for other visitors.`
              : "GitHub did not answer as expected. Try again shortly.";
    return (
      <div className="flex flex-col gap-2">
        <NoticeBanner notice={{ tone: "negative", message }} />
        <QuotaNote auth={result.auth} rateLimit={result.rateLimit} />
      </div>
    );
  }

  const { repository, issues } = result;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <a
              href={repository.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="hover:underline"
            >
              {repository.fullName}
            </a>
            <Badge variant="outline" className="font-normal">
              Public
            </Badge>
            {repository.archived ? <Badge variant="secondary">Archived</Badge> : null}
          </CardTitle>
          {repository.description ? (
            <CardDescription>{repository.description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border text-sm sm:grid-cols-4 [&>div]:flex [&>div]:flex-col [&>div]:gap-0.5 [&>div]:bg-card [&>div]:px-3.5 [&>div]:py-2.5 [&_dd]:font-semibold [&_dd]:tabular-nums">
            <div>
              <dt className="text-xs text-muted-foreground">Stars</dt>
              <dd className="flex items-center gap-1">
                <StarIcon className="size-3.5" aria-hidden />
                {repository.stars.toLocaleString("en")}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Forks</dt>
              <dd className="flex items-center gap-1">
                <GitForkIcon className="size-3.5" aria-hidden />
                {repository.forks.toLocaleString("en")}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Default branch</dt>
              <dd className="truncate">{repository.defaultBranch}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Language</dt>
              <dd>{repository.language ?? "Not detected"}</dd>
            </div>
          </dl>
          <QuotaNote auth={result.auth} rateLimit={result.rateLimit} />
          {result.cached ? (
            <p className="text-xs text-muted-foreground">
              Shown from a result fetched at{" "}
              {timeFormat.format(new Date(result.fetchedAt))}, reused for up to two
              minutes to save the shared anonymous quota.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Open issues</CardTitle>
          <CardDescription>
            {repository.hasIssues
              ? `The ${DEMO_ISSUE_LIMIT} most recently updated open issues and pull requests, with pull requests left out. GitHub counts ${repository.openIssuesAndPullRequests.toLocaleString("en")} open issues and pull requests in total.`
              : "Issues are turned off for this repository."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {issues.length === 0 ? (
            repository.hasIssues ? (
              <EmptyState
                compact
                icon={InboxIcon}
                title="No open issues in this page of results"
              />
            ) : null
          ) : (
            <ul className="divide-y rounded-lg border">
              {issues.map((issue) => (
                <li
                  key={issue.number}
                  className="flex flex-col gap-1 px-3.5 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <a
                    href={issue.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-start gap-1.5 text-sm font-medium hover:underline"
                  >
                    <span className="text-muted-foreground">#{issue.number}</span>
                    <span className="min-w-0 flex-1">{issue.title}</span>
                    <ExternalLinkIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  </a>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>
                      {issue.author ?? "ghost"} · updated{" "}
                      {dateFormat.format(new Date(issue.updatedAt))} · {issue.comments}{" "}
                      {issue.comments === 1 ? "comment" : "comments"}
                    </span>
                    {issue.labels.slice(0, 5).map((label) => (
                      <Badge key={label.name} variant="outline" className="font-normal">
                        {label.name}
                      </Badge>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {result.issuesTruncated ? (
            <p className="mt-3 text-xs text-muted-foreground">
              More open issues exist on GitHub; demo mode reads one page to keep each
              lookup to two API requests.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

export function DemoResultsSkeleton() {
  return (
    <div
      className="flex flex-col gap-6"
      aria-busy="true"
      aria-label="Looking up repository"
    >
      <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/8">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-3 w-80 max-w-full" />
        <Skeleton className="h-14 w-full rounded-lg" />
      </div>
      <div className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-foreground/8">
        <Skeleton className="h-4 w-32" />
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}
