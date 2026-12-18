import "server-only";

import Link from "next/link";
import { ArrowLeftIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";

import { SignInPrompt } from "@/components/auth/user-menu";
import { AutoRefresh } from "@/components/repos/auto-refresh";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { ToneBadge } from "@/components/triage/triage-badges";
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
import {
  CATEGORY_LABELS,
  DUPLICATE_STATUS_DISPLAY,
  PRIORITY_LABELS,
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
    <Card>
      <CardHeader>
        <CardTitle>Repository not available</CardTitle>
        <CardDescription>
          It does not exist, you do not manage it, or it is not tracked. Track it on the
          Repositories page first.
        </CardDescription>
      </CardHeader>
    </Card>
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

  const env = getServerEnv();
  const ai = buildAiConfig(env);
  const [overview, list, syncIdle] = await Promise.all([
    getTriageOverview(db, repo.id, ai.embeddingModel),
    listIssuesWithTriage(db, repo.id, { limit: 100 }),
    isIssueSyncIdle(db, repo.id),
  ]);
  const notice = triageNotice(query.triage);
  const active = !syncIdle || list.some((item) => describeRun(item.run).active);

  return (
    <div className="flex flex-col gap-6">
      {notice ? <NoticeBanner notice={notice} /> : null}
      {active ? <AutoRefresh /> : null}
      <Card>
        <CardHeader>
          <CardTitle>{repo.fullName}</CardTitle>
          <CardDescription>
            Issues are mirrored from GitHub, classified and compared with earlier issues
            by Gemini. Duplicate suggestions are suggestions only: RepoLens never closes,
            labels or merges issues.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">Issues mirrored</dt>
              <dd className="font-medium">{overview.issueCount}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Embedded</dt>
              <dd className="font-medium">{overview.embeddedCount}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Triaged</dt>
              <dd className="font-medium">{overview.triagedCount}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Last sync</dt>
              <dd className="font-medium">
                {!syncIdle
                  ? "Running…"
                  : repo.issuesSyncedAt
                    ? repo.issuesSyncedAt.toISOString().slice(0, 16).replace("T", " ") +
                      " UTC"
                    : "Never"}
              </dd>
            </div>
          </dl>
          {repo.issuesSyncError ? (
            <p className="text-sm text-destructive">
              The last sync failed: {repo.issuesSyncError}
            </p>
          ) : null}
          {ai.apiKey === null ? (
            <p className="text-sm text-muted-foreground">
              Gemini is not configured on this deployment (GEMINI_API_KEY), so issues can
              be mirrored but not triaged.
            </p>
          ) : null}
          <form action={syncRepositoryIssues}>
            <input type="hidden" name="repositoryId" value={repo.id} />
            <Button type="submit" size="sm" variant="outline" disabled={!syncIdle}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden />
              Sync issues
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Issues</CardTitle>
          <CardDescription>The 100 most recent, newest first.</CardDescription>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <p className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
              No issues mirrored yet. Sync issues to fetch them from GitHub.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {list.map((item) => {
                const state = describeRun(item.run);
                const duplicate = item.run?.duplicateStatus
                  ? DUPLICATE_STATUS_DISPLAY[item.run.duplicateStatus]
                  : undefined;
                return (
                  <li
                    key={item.id}
                    className="flex flex-col gap-1.5 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <Link
                        href={`/repos/${repo.id}/issues/${item.number}`}
                        className="truncate text-sm font-medium hover:underline"
                      >
                        #{item.number} {item.title}
                      </Link>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge variant="outline" className="font-normal">
                          {item.state}
                        </Badge>
                        {item.run?.category ? (
                          <Badge variant="secondary" className="font-normal">
                            {CATEGORY_LABELS[item.run.category]}
                          </Badge>
                        ) : null}
                        {item.run?.suggestedPriority ? (
                          <Badge variant="outline" className="font-normal">
                            Priority: {PRIORITY_LABELS[item.run.suggestedPriority]}
                          </Badge>
                        ) : null}
                        {duplicate ? (
                          <ToneBadge tone={duplicate.tone}>{duplicate.label}</ToneBadge>
                        ) : null}
                        {item.run?.status !== "completed" ? (
                          <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
                        ) : null}
                      </div>
                    </div>
                    <a
                      href={item.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonVariants({ variant: "ghost", size: "xs" })}
                    >
                      GitHub
                      <ExternalLinkIcon data-icon="inline-end" aria-hidden />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function TriagePanelSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
