import "server-only";

import Link from "next/link";
import { ExternalLinkIcon, LockIcon, PlusIcon } from "lucide-react";

import { SignInPrompt } from "@/components/auth/user-menu";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AutoRefresh } from "@/components/repos/auto-refresh";
import { indexNotice, installNotice, selectionNotice } from "@/lib/github-notices";
import { describeIndexStatus } from "@/lib/index-status-display";
import {
  requestRepositoryIndex,
  setRepositoryTracking,
} from "@/server/actions/repositories";
import { getAuth } from "@/server/auth/auth";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { manageInstallationUrl } from "@/server/github-app/connect-installation";
import {
  listInstallationsForUser,
  listRepositoriesForUser,
  type UserRepository,
} from "@/server/github-app/installations";
import { checkRepositoryEligibility } from "@/server/github-app/repository-policy";
import { getIndexStatuses, type RepositoryIndexStatus } from "@/server/indexing/status";

type SearchParams = Record<string, string | string[] | undefined>;

function NotConfigured({ what }: { what: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>GitHub integration not configured</CardTitle>
        <CardDescription>
          {what} needs environment variables this deployment does not have yet. See
          docs/github-app.md in the repository.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function RepositoryStatus({ repo }: { repo: UserRepository }) {
  const eligibility = checkRepositoryEligibility(repo);
  if (!eligibility.eligible && eligibility.reason === "not_public") {
    return (
      <Badge variant="outline" className="font-normal">
        <LockIcon aria-hidden />
        Private: not supported
      </Badge>
    );
  }
  if (!eligibility.eligible) {
    return (
      <Badge variant="outline" className="font-normal">
        Archived
      </Badge>
    );
  }
  if (repo.installation.suspendedAt !== null) {
    return (
      <Badge variant="destructive" className="font-normal">
        Installation suspended
      </Badge>
    );
  }
  return (
    <form action={setRepositoryTracking} className="flex items-center gap-2">
      <input type="hidden" name="repositoryId" value={repo.id} />
      {repo.selectedAt !== null ? (
        <>
          <Badge variant="secondary">Tracked</Badge>
          <input type="hidden" name="selected" value="false" />
          <Button type="submit" size="sm" variant="ghost">
            Stop tracking
          </Button>
        </>
      ) : (
        <>
          <input type="hidden" name="selected" value="true" />
          <Button type="submit" size="sm" variant="outline">
            Track
          </Button>
        </>
      )}
    </form>
  );
}

function IndexStatusLine({
  repo,
  status,
}: {
  repo: UserRepository;
  status: RepositoryIndexStatus | undefined;
}) {
  const display = describeIndexStatus(status?.latestRun ?? null, {
    indexedFiles: status?.indexedFiles ?? 0,
    skippedFiles: status?.skippedFiles ?? 0,
  });
  const failed = status?.latestRun?.status === "failed";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Badge
        variant={
          display.tone === "negative"
            ? "destructive"
            : display.tone === "positive"
              ? "secondary"
              : "outline"
        }
        className="font-normal"
      >
        {display.label}
      </Badge>
      {display.detail ? (
        <span className="text-muted-foreground">{display.detail}</span>
      ) : null}
      <Link
        href={`/repos/${repo.id}/issues`}
        className={buttonVariants({ variant: "ghost", size: "xs" })}
      >
        Issues and triage
      </Link>
      {!display.active && repo.installation.suspendedAt === null ? (
        <form action={requestRepositoryIndex}>
          <input type="hidden" name="repositoryId" value={repo.id} />
          <Button type="submit" size="xs" variant="ghost">
            {failed ? "Retry" : "Index now"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** The /repos page body: sign-in, connect, and repository selection. */
export async function RepositoriesPanel({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const notice =
    installNotice(params.github) ??
    selectionNotice(params.selection) ??
    indexNotice(params.index);

  if (getAuth() === null) return <NotConfigured what="GitHub sign-in" />;
  const user = await getSignedInUser();
  if (user === null) {
    return (
      <div className="flex flex-col gap-4">
        {notice ? <NoticeBanner notice={notice} /> : null}
        <SignInPrompt reason="Sign in with GitHub to connect repositories through the RepoLens GitHub App." />
      </div>
    );
  }

  const appConfigured = getGitHubAppConfig() !== null;
  const db = getDb();
  const [installations, repos] = await Promise.all([
    listInstallationsForUser(db, user.id),
    listRepositoriesForUser(db, user.id),
  ]);
  const tracked = repos.filter((repo) => repo.selectedAt !== null);
  const indexStatuses = await getIndexStatuses(
    db,
    tracked.map((repo) => repo.id),
  );
  const indexing = [...indexStatuses.values()].some(
    (status) =>
      status.latestRun?.status === "queued" || status.latestRun?.status === "running",
  );

  return (
    <div className="flex flex-col gap-6">
      {notice ? <NoticeBanner notice={notice} /> : null}
      {indexing ? <AutoRefresh /> : null}

      <Card>
        <CardHeader>
          <CardTitle>GitHub App</CardTitle>
          <CardDescription>
            Install the RepoLens App on the accounts and repositories you choose. It reads
            metadata, code and issues; it can comment on issues only after you approve a
            comment in RepoLens. Only public repositories can be tracked in this version.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {appConfigured ? (
            <div>
              {/* A plain link: this is a route handler that redirects to GitHub. */}
              <a href="/api/github/install" className={buttonVariants()}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                Connect repositories
              </a>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              The GitHub App is not configured on this deployment.
            </p>
          )}
          {installations.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {installations.map((installation) => (
                <li
                  key={installation.githubInstallationId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
                >
                  <span className="flex items-center gap-2">
                    <span className="font-medium">{installation.accountLogin}</span>
                    <Badge variant="outline" className="font-normal">
                      {installation.repositorySelection === "all"
                        ? "All repositories"
                        : "Selected repositories"}
                    </Badge>
                    {installation.suspendedAt ? (
                      <Badge variant="destructive">Suspended</Badge>
                    ) : null}
                  </span>
                  <a
                    href={manageInstallationUrl(installation)}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                  >
                    Change access on GitHub
                    <ExternalLinkIcon data-icon="inline-end" aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Repositories</CardTitle>
          <CardDescription>
            Repositories the App can reach. Tracked repositories are indexed from their
            default branch and re-indexed incrementally on every push.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {repos.length === 0 ? (
            <p className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
              No repositories connected yet.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {repos.map((repo) => (
                <li
                  key={repo.id}
                  className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate text-sm font-medium hover:underline"
                    >
                      {repo.fullName}
                    </a>
                    <span className="text-xs text-muted-foreground">
                      {repo.visibility}
                      {repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""}
                      {repo.latestObservedSha
                        ? ` · last push ${repo.latestObservedSha.slice(0, 7)}`
                        : ""}
                    </span>
                    {repo.selectedAt !== null ? (
                      <IndexStatusLine repo={repo} status={indexStatuses.get(repo.id)} />
                    ) : null}
                  </div>
                  <RepositoryStatus repo={repo} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function RepositoriesPanelSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
