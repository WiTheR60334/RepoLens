import "server-only";

import Link from "next/link";
import {
  ArrowLeftIcon,
  BookMarkedIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  FolderXIcon,
  InboxIcon,
  RefreshCwIcon,
  SearchXIcon,
} from "lucide-react";

import { SignInPrompt } from "@/components/auth/user-menu";
import { AutoRefresh } from "@/components/repos/auto-refresh";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { IssueFilterBar } from "@/components/triage/issue-filter-bar";
import { PriorityIndicator, ToneBadge } from "@/components/triage/triage-badges";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatRelative, formatUtc } from "@/lib/format";
import {
  applyIssueFilters,
  hasActiveIssueFilters,
  issueFiltersHref,
  parseIssueFilters,
} from "@/lib/issue-filters";
import {
  CATEGORY_LABELS,
  DUPLICATE_STATUS_DISPLAY,
  PRIORITY_LABELS,
  describeLastSync,
  describeRun,
  triageNotice,
} from "@/lib/triage-display";
import { syncRepositoryIssues } from "@/server/actions/triage";
import { getSignedInUser } from "@/server/auth/session";
import { buildAiConfig } from "@/server/ai/config";
import { getDb } from "@/server/db/client";
import { getServerEnv } from "@/server/env";
import { findRepositoryForUser } from "@/server/github-app/installations";
import { getTriageOverview, listIssuesWithTriage } from "@/server/triage/queries";
import { isIssueSyncIdle } from "@/server/triage/sync";

type SearchParams = Record<string, string | string[] | undefined>;

export function BackToRepositories() {
  return (
    <Link href="/repos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
      <ArrowLeftIcon data-icon="inline-start" aria-hidden />
      Repositories
    </Link>
  );
}

export function NotAvailable() {
  return (
    <EmptyState
      icon={FolderXIcon}
      title="Repository not available"
      description="It does not exist, you do not manage it, or it is not tracked. Track it on the Repositories page first."
      action={
        <Link
          href="/repos"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Go to Repositories
        </Link>
      }
    />
  );
}

/** /repos/[repositoryId]/issues: mirrored issues with their latest triage. */
export async function IssuesPanel({
  params,
  searchParams,
}: {
  params: Promise<{ repositoryId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ repositoryId: rawId }, query] = await Promise.all([params, searchParams]);
  const user = await getSignedInUser();
  if (user === null) {
    return <SignInPrompt reason="Sign in with GitHub to see triage results." />;
  }
  const repositoryId = Number(rawId);
  const db = getDb();
  const repo = Number.isSafeInteger(repositoryId)
    ? await findRepositoryForUser(db, user.id, repositoryId)
    : null;
  if (repo === null || repo.selectedAt === null) return <NotAvailable />;

  const filters = parseIssueFilters(query);
  const env = getServerEnv();
  const ai = buildAiConfig(env);
  const [overview, list, syncIdle] = await Promise.all([
    getTriageOverview(db, repo.id, ai.embeddingModel),
    listIssuesWithTriage(db, repo.id, { limit: 100, state: filters.state }),
    isIssueSyncIdle(db, repo.id),
  ]);
  const notice = triageNotice(query.triage);
  const active = !syncIdle || list.some((item) => describeRun(item.run).active);
  const lastSync = describeLastSync(!syncIdle, repo.issuesSyncedAt);

  const filtered = applyIssueFilters(list, filters);
  const now = new Date();
  const stateLabel = filters.state === "all" ? "" : `${filters.state} `;

  return (
    <div className="flex flex-col gap-6">
      {notice ? <NoticeBanner notice={notice} /> : null}
      {active ? <AutoRefresh /> : null}
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <BookMarkedIcon className="size-4 text-muted-foreground" aria-hidden />
            <a
              href={repo.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="hover:underline"
            >
              {repo.fullName}
            </a>
          </CardTitle>
          <CardDescription>
            Issues are mirrored from GitHub, classified and compared with earlier issues
            by Gemini. Duplicate suggestions are suggestions only: RepoLens never closes,
            labels or merges issues.
          </CardDescription>
          <CardAction>
            <form action={syncRepositoryIssues}>
              <input type="hidden" name="repositoryId" value={repo.id} />
              <Button type="submit" size="sm" variant="outline" disabled={!syncIdle}>
                <RefreshCwIcon
                  data-icon="inline-start"
                  aria-hidden
                  className={syncIdle ? undefined : "animate-spin"}
                />
                {syncIdle ? "Sync issues" : "Syncing…"}
              </Button>
            </form>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-4">
            {[
              ["Issues mirrored", overview.issueCount.toLocaleString("en")],
              ["Embedded", overview.embeddedCount.toLocaleString("en")],
              ["Triaged", overview.triagedCount.toLocaleString("en")],
              ["Last full sync", lastSync.value],
            ].map(([label, value]) => (
              <div key={label} className="flex flex-col gap-0.5 bg-card px-3.5 py-2.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="truncate text-base font-semibold tracking-tight tabular-nums">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          {lastSync.hint ? (
            <p className="text-sm text-muted-foreground">{lastSync.hint}</p>
          ) : null}
          {repo.issuesSyncError ? (
            <NoticeBanner
              notice={{
                tone: "negative",
                message: `The last sync failed: ${repo.issuesSyncError}`,
              }}
            />
          ) : null}
          {ai.apiKey === null ? (
            <NoticeBanner
              notice={{
                tone: "neutral",
                message:
                  "Gemini is not configured on this deployment (GEMINI_API_KEY), so issues can be mirrored but not triaged.",
              }}
            />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Issues</CardTitle>
          <CardDescription>
            The 100 most recent {stateLabel}issues, newest first.
            {filtered.length !== list.length
              ? ` ${filtered.length} of ${list.length} match the filters.`
              : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <FilterTabs
              label="Issue state"
              active={filters.state}
              tabs={(["all", "open", "closed"] as const).map((state) => ({
                key: state,
                label: state === "all" ? "All" : state === "open" ? "Open" : "Closed",
                href: issueFiltersHref(repo.id, filters, { state }),
              }))}
            />
            <IssueFilterBar repositoryId={repo.id} filters={filters} />
          </div>
          {list.length === 0 && !hasActiveIssueFilters(filters) ? (
            <EmptyState
              icon={InboxIcon}
              title="No issues mirrored yet"
              description="Sync issues to fetch them from GitHub. New issues also arrive by webhook."
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={SearchXIcon}
              title="No issues match these filters"
              description="Try another search or clear the filters."
              action={
                <Link
                  href={`/repos/${repo.id}/issues`}
                  scroll={false}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Clear filters
                </Link>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-full">Issue</TableHead>
                  <TableHead className="hidden md:table-cell">Category</TableHead>
                  <TableHead className="hidden lg:table-cell">Priority</TableHead>
                  <TableHead className="hidden md:table-cell">Triage</TableHead>
                  <TableHead className="hidden xl:table-cell">Opened</TableHead>
                  <TableHead>
                    <span className="sr-only">GitHub</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((item) => {
                  const state = describeRun(item.run);
                  const duplicate = item.run?.duplicateStatus
                    ? DUPLICATE_STATUS_DISPLAY[item.run.duplicateStatus]
                    : undefined;
                  const triage =
                    item.run?.status !== "completed" ? (
                      <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
                    ) : duplicate ? (
                      // In a long list, "no duplicates" is the quiet default.
                      <ToneBadge
                        tone={duplicate.tone === "positive" ? "neutral" : duplicate.tone}
                      >
                        {duplicate.label}
                      </ToneBadge>
                    ) : (
                      <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
                    );
                  return (
                    <TableRow key={item.id} className="relative">
                      <TableCell className="max-w-0 min-w-56">
                        <div className="flex min-w-0 items-start gap-2.5">
                          {item.state === "open" ? (
                            <CircleDotIcon
                              className="mt-0.5 size-4 shrink-0 text-success"
                              aria-label="Open"
                            />
                          ) : (
                            <CircleCheckIcon
                              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                              aria-label="Closed"
                            />
                          )}
                          <div className="flex min-w-0 flex-col gap-1">
                            <Link
                              href={`/repos/${repo.id}/issues/${item.number}`}
                              className="truncate font-medium after:absolute after:inset-0 hover:underline"
                            >
                              <span className="text-muted-foreground tabular-nums">
                                #{item.number}
                              </span>{" "}
                              {item.title}
                            </Link>
                            <div className="flex flex-wrap items-center gap-1.5 md:hidden">
                              {item.run?.category ? (
                                <Badge variant="secondary" className="font-normal">
                                  {CATEGORY_LABELS[item.run.category]}
                                </Badge>
                              ) : null}
                              {triage}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {item.run?.category ? (
                          <Badge variant="secondary" className="font-normal">
                            {CATEGORY_LABELS[item.run.category]}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">–</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap lg:table-cell">
                        {item.run?.suggestedPriority ? (
                          <PriorityIndicator
                            priority={item.run.suggestedPriority}
                            label={PRIORITY_LABELS[item.run.suggestedPriority] ?? ""}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">–</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden max-w-64 md:table-cell">
                        {triage}
                      </TableCell>
                      <TableCell className="hidden text-xs whitespace-nowrap text-muted-foreground xl:table-cell">
                        <time
                          dateTime={item.githubCreatedAt.toISOString()}
                          title={formatUtc(item.githubCreatedAt)}
                        >
                          {formatRelative(item.githubCreatedAt, now)}
                        </time>
                      </TableCell>
                      <TableCell className="relative z-10 w-0 text-right">
                        <a
                          href={item.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open #${item.number} on GitHub`}
                          className={buttonVariants({
                            variant: "ghost",
                            size: "icon-sm",
                          })}
                        >
                          <ExternalLinkIcon aria-hidden />
                        </a>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function TriagePanelSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading issues">
      <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/8">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-3 w-96 max-w-full" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
      <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/8">
        <div className="flex flex-wrap gap-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-8 w-64" />
        </div>
        <div className="flex flex-col divide-y rounded-lg border">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 px-3 py-3">
              <Skeleton className="size-4 rounded-full" />
              <Skeleton className="h-3.5 flex-1" />
              <Skeleton className="hidden h-5 w-20 md:block" />
              <Skeleton className="hidden h-5 w-28 md:block" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
