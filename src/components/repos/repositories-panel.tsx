import "server-only";

import Link from "next/link";
import {
  BookMarkedIcon,
  CheckIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  ListTodoIcon,
  LockIcon,
  PlugZapIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";

import { SignInPrompt } from "@/components/auth/user-menu";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ToneBadge } from "@/components/triage/triage-badges";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterTabs } from "@/components/ui/filter-tabs";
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
import {
  checkRepositoryEligibility,
  getRepositoryPolicy,
} from "@/server/github-app/repository-policy";
import { getIndexStatuses, type RepositoryIndexStatus } from "@/server/indexing/status";

type SearchParams = Record<string, string | string[] | undefined>;

function NotConfigured({ what }: { what: string }) {
  return (
    <EmptyState
      icon={PlugZapIcon}
      title="GitHub integration not configured"
      description={
        <>
          {what} needs environment variables this deployment does not have yet. See{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
            docs/github-app.md
          </code>{" "}
          in the repository.
        </>
      }
    />
  );
}

type RepoFilter = "all" | "tracked" | "untracked";

function parseFilter(value: string | string[] | undefined): RepoFilter {
  return value === "tracked" || value === "untracked" ? value : "all";
}

/**
 * Shown whenever private repositories can be tracked and the person can see
 * at least one: what tracking one does with its content.
 */
function PrivateRepositoryNotice() {
  return (
    <div
      role="note"
      className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-3.5 py-2.5 text-sm"
    >
      <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-medium">Before you track a private repository</p>
        <p className="text-muted-foreground">
          RepoLens copies its code and issues into its database and sends issue text and
          code excerpts to Google Gemini for triage and investigations. On Gemini&apos;s
          free tier, Google may use that content to improve its products and people at
          Google may read it; a paid Gemini key avoids that. RepoLens shows a private
          repository only to people GitHub confirms can read it, and asks GitHub again
          every 15 minutes while they use RepoLens.
        </p>
      </div>
    </div>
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
          <Badge variant="success" className="font-normal">
            <CheckIcon aria-hidden />
            Tracked
          </Badge>
          <input type="hidden" name="selected" value="false" />
          <Button type="submit" size="sm" variant="ghost">
            Stop tracking
          </Button>
        </>
      ) : (
        <>
          <input type="hidden" name="selected" value="true" />
          <Button type="submit" size="sm" variant="outline">
            <PlusIcon data-icon="inline-start" aria-hidden />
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
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
      <ToneBadge tone={display.tone}>{display.label}</ToneBadge>
      {display.detail ? (
        <span className="text-muted-foreground">{display.detail}</span>
      ) : null}
      <span className="flex items-center gap-1">
        <Link
          href={`/repos/${repo.id}/issues`}
          className={buttonVariants({ variant: "outline", size: "xs" })}
        >
          <ListTodoIcon data-icon="inline-start" aria-hidden />
          Issues and triage
        </Link>
        {!display.active && repo.installation.suspendedAt === null ? (
          <form action={requestRepositoryIndex}>
            <input type="hidden" name="repositoryId" value={repo.id} />
            <Button type="submit" size="xs" variant="ghost">
              <RefreshCwIcon data-icon="inline-start" aria-hidden />
              {failed ? "Retry" : "Index now"}
            </Button>
          </form>
        ) : null}
      </span>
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
  const privateAllowed = !getRepositoryPolicy().publicRepositoriesOnly;
  const showPrivateNotice =
    privateAllowed && repos.some((repo) => repo.visibility !== "public");
  const filter = parseFilter(params.show);
  const shown =
    filter === "tracked"
      ? tracked
      : filter === "untracked"
        ? repos.filter((repo) => repo.selectedAt === null)
        : repos;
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
            comment in RepoLens.{" "}
            {privateAllowed
              ? "Public and private repositories can be tracked."
              : "Only public repositories can be tracked on this deployment."}
          </CardDescription>
          {appConfigured ? (
            <CardAction>
              {/* A plain link: this is a route handler that redirects to GitHub. */}
              <a href="/api/github/install" className={buttonVariants()}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                Connect repositories
              </a>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!appConfigured ? (
            <p className="text-sm text-muted-foreground">
              The GitHub App is not configured on this deployment.
            </p>
          ) : null}
          {installations.length > 0 ? (
            <ul className="divide-y rounded-lg border">
              {installations.map((installation) => (
                <li
                  key={installation.githubInstallationId}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden
                      className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground uppercase"
                    >
                      {installation.accountLogin.charAt(0)}
                    </span>
                    <span className="truncate font-medium">
                      {installation.accountLogin}
                    </span>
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
          ) : appConfigured ? (
            <p className="text-sm text-muted-foreground">
              No installations yet. Connect repositories to install the App.
            </p>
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
        <CardContent className="flex flex-col gap-3">
          {showPrivateNotice ? <PrivateRepositoryNotice /> : null}
          {repos.length === 0 ? (
            <EmptyState
              icon={FolderGit2Icon}
              title="No repositories connected yet"
              description="Install the GitHub App on an account to list its repositories here."
              compact
            />
          ) : (
            <>
              <FilterTabs
                label="Filter repositories"
                active={filter}
                tabs={[
                  { key: "all", label: "All", href: "/repos", count: repos.length },
                  {
                    key: "tracked",
                    label: "Tracked",
                    href: "/repos?show=tracked",
                    count: tracked.length,
                  },
                  {
                    key: "untracked",
                    label: "Not tracked",
                    href: "/repos?show=untracked",
                    count: repos.length - tracked.length,
                  },
                ]}
              />
              {shown.length === 0 ? (
                <EmptyState
                  compact
                  title={
                    filter === "tracked"
                      ? "No tracked repositories"
                      : "Every repository is tracked"
                  }
                  description={
                    filter === "tracked"
                      ? "Choose Track on a repository to index it and triage its issues."
                      : undefined
                  }
                  action={
                    <Link
                      href="/repos"
                      className={buttonVariants({ variant: "outline", size: "sm" })}
                    >
                      Show all
                    </Link>
                  }
                />
              ) : (
                <ul className="divide-y rounded-lg border">
                  {shown.map((repo) => (
                    <li
                      key={repo.id}
                      className="flex flex-col gap-3 px-3.5 py-3 transition-colors hover:bg-muted/30 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="flex min-w-0 gap-3">
                        <span
                          aria-hidden
                          className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/50 text-muted-foreground"
                        >
                          {repo.visibility === "public" ? (
                            <BookMarkedIcon className="size-4" />
                          ) : (
                            <LockIcon className="size-4" />
                          )}
                        </span>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <a
                            href={repo.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate text-sm font-medium hover:underline"
                          >
                            {repo.fullName}
                          </a>
                          <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            <span className="capitalize">{repo.visibility}</span>
                            {repo.defaultBranch ? (
                              <>
                                <span aria-hidden>·</span>
                                <span className="inline-flex items-center gap-1">
                                  <GitBranchIcon className="size-3" aria-hidden />
                                  {repo.defaultBranch}
                                </span>
                              </>
                            ) : null}
                            {repo.latestObservedSha ? (
                              <>
                                <span aria-hidden>·</span>
                                <span>
                                  last push{" "}
                                  <code className="font-mono">
                                    {repo.latestObservedSha.slice(0, 7)}
                                  </code>
                                </span>
                              </>
                            ) : null}
                          </span>
                          {repo.selectedAt !== null ? (
                            <IndexStatusLine
                              repo={repo}
                              status={indexStatuses.get(repo.id)}
                            />
                          ) : null}
                        </div>
                      </div>
                      <div className="shrink-0 pl-11 sm:pl-0">
                        <RepositoryStatus repo={repo} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function RepositoriesPanelSkeleton() {
  return (
    <div
      className="flex flex-col gap-6"
      aria-busy="true"
      aria-label="Loading repositories"
    >
      <Skeleton className="h-36 w-full rounded-xl" />
      <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/8">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-3 w-80 max-w-full" />
        <Skeleton className="h-8 w-64" />
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 py-2">
            <Skeleton className="size-8 rounded-md" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-48" />
              <Skeleton className="h-3 w-32" />
            </div>
            <Skeleton className="h-7 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}
