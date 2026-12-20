import "server-only";

import Link from "next/link";
import { connection } from "next/server";
import {
  ArrowRightIcon,
  BotIcon,
  ClipboardCheckIcon,
  FolderGit2Icon,
  MessageSquareTextIcon,
  ScanSearchIcon,
  SearchCodeIcon,
  TagsIcon,
  CopyIcon,
  type LucideIcon,
} from "lucide-react";

import { RepositoriesEmptyState } from "@/components/dashboard/repositories-empty-state";
import { ToneBadge } from "@/components/triage/triage-badges";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Stat, StatGrid, StatSkeleton } from "@/components/ui/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatRelative, formatUtc, plural } from "@/lib/format";
import { describeIndexStatus } from "@/lib/index-status-display";
import { formatRate } from "@/lib/insights/display";
import { cn } from "@/lib/utils";
import { buildAiConfig } from "@/server/ai/config";
import { getAuth } from "@/server/auth/auth";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getServerEnv } from "@/server/env";
import { listRepositoriesForUser } from "@/server/github-app/installations";
import { getIndexStatuses } from "@/server/indexing/status";
import { getReviewQueue } from "@/server/review/queries";
import { getTriageOverview } from "@/server/triage/queries";

function QueueRow({
  icon: Icon,
  label,
  count,
  href,
}: {
  icon: LucideIcon;
  label: string;
  count: number;
  href: string;
}) {
  return (
    <li>
      <Link
        href={href}
        className="group flex items-center gap-3 rounded-md px-2 py-2 text-sm transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/40"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span
          className={cn(
            "min-w-6 rounded-md px-1.5 text-center text-xs font-medium tabular-nums",
            count > 0 ? "bg-primary/10 text-primary" : "text-muted-foreground",
          )}
        >
          {count}
        </span>
      </Link>
    </li>
  );
}

/**
 * /dashboard body: counts and repositories from the database for a signed-in
 * user, or the ways to get started when there is nothing tracked yet.
 */
export async function OverviewPanel() {
  await connection();
  if (getAuth() === null) return <RepositoriesEmptyState />;
  const user = await getSignedInUser();
  if (user === null) return <RepositoriesEmptyState />;

  const db = getDb();
  const repos = await listRepositoriesForUser(db, user.id);
  const tracked = repos.filter((repo) => repo.selectedAt !== null);
  if (tracked.length === 0) {
    return (
      <RepositoriesEmptyState
        message={
          repos.length === 0
            ? "Connect public repositories through the RepoLens GitHub App on the Repositories page, or try any public repository in the demo."
            : `The GitHub App can reach ${plural(repos.length, "repository", "repositories")}. Choose which ones to track on the Repositories page.`
        }
      />
    );
  }

  const embeddingModel = buildAiConfig(getServerEnv()).embeddingModel;
  const [indexStatuses, overviews, queue] = await Promise.all([
    getIndexStatuses(
      db,
      tracked.map((repo) => repo.id),
    ),
    Promise.all(tracked.map((repo) => getTriageOverview(db, repo.id, embeddingModel))),
    getReviewQueue(db, user.id),
  ]);
  const issueTotal = overviews.reduce((sum, o) => sum + o.issueCount, 0);
  const triagedTotal = overviews.reduce((sum, o) => sum + o.triagedCount, 0);
  const awaiting =
    queue.comments.length +
    queue.duplicatesTotal +
    queue.classificationsTotal +
    queue.investigationsTotal;
  const now = new Date();

  return (
    <div className="flex flex-col gap-6">
      <StatGrid>
        <Stat
          icon={FolderGit2Icon}
          label="Tracked repositories"
          value={tracked.length}
          hint={`${repos.length} reachable by the GitHub App`}
        />
        <Stat
          icon={ScanSearchIcon}
          label="Issues mirrored"
          value={issueTotal.toLocaleString("en")}
          hint="Across tracked repositories"
        />
        <Stat
          icon={BotIcon}
          label="Issues triaged"
          value={triagedTotal.toLocaleString("en")}
          hint={`${formatRate(issueTotal ? triagedTotal / issueTotal : null)} of mirrored issues`}
        />
        <Stat
          icon={ClipboardCheckIcon}
          label="Awaiting review"
          value={awaiting.toLocaleString("en")}
          hint={awaiting === 0 ? "Nothing waiting" : "Suggestions and comments"}
          tone={awaiting > 0 ? "warning" : undefined}
        />
      </StatGrid>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Tracked repositories</CardTitle>
            <CardDescription>
              Index status and triage coverage for each repository.
            </CardDescription>
            <CardAction>
              <Link
                href="/repos"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Manage
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Repository</TableHead>
                  <TableHead>Index</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">
                    Issues
                  </TableHead>
                  <TableHead className="hidden text-right sm:table-cell">
                    Triaged
                  </TableHead>
                  <TableHead className="hidden sm:table-cell">Last sync</TableHead>
                  <TableHead>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tracked.map((repo, i) => {
                  const status = indexStatuses.get(repo.id);
                  const index = describeIndexStatus(status?.latestRun ?? null, {
                    indexedFiles: status?.indexedFiles ?? 0,
                    skippedFiles: status?.skippedFiles ?? 0,
                  });
                  const overview = overviews[i]!;
                  return (
                    <TableRow key={repo.id}>
                      <TableCell className="max-w-56">
                        <Link
                          href={`/repos/${repo.id}/issues`}
                          className="block truncate font-medium hover:underline"
                        >
                          {repo.fullName}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={index.tone}>{index.label}</ToneBadge>
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {overview.issueCount.toLocaleString("en")}
                      </TableCell>
                      <TableCell className="hidden text-right text-muted-foreground tabular-nums sm:table-cell">
                        {formatRate(
                          overview.issueCount
                            ? overview.triagedCount / overview.issueCount
                            : null,
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                        {repo.issuesSyncedAt ? (
                          <time
                            dateTime={repo.issuesSyncedAt.toISOString()}
                            title={formatUtc(repo.issuesSyncedAt)}
                          >
                            {formatRelative(repo.issuesSyncedAt, now)}
                          </time>
                        ) : (
                          "Not yet"
                        )}
                      </TableCell>
                      <TableCell className="w-0 text-right">
                        <Link
                          href={`/repos/${repo.id}/issues`}
                          aria-label={`Issues in ${repo.fullName}`}
                          className={buttonVariants({
                            variant: "ghost",
                            size: "icon-sm",
                          })}
                        >
                          <ArrowRightIcon aria-hidden />
                        </Link>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Review queue</CardTitle>
            <CardDescription>AI results waiting for a person.</CardDescription>
            <CardAction>
              <Link
                href="/reviews"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Open
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="-mx-2 flex flex-col">
              <QueueRow
                icon={MessageSquareTextIcon}
                label="Proposed GitHub comments"
                count={queue.comments.length}
                href="/reviews"
              />
              <QueueRow
                icon={CopyIcon}
                label="Duplicate suggestions"
                count={queue.duplicatesTotal}
                href="/reviews"
              />
              <QueueRow
                icon={TagsIcon}
                label="Classifications"
                count={queue.classificationsTotal}
                href="/reviews"
              />
              <QueueRow
                icon={SearchCodeIcon}
                label="Investigations"
                count={queue.investigationsTotal}
                href="/reviews"
              />
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading overview">
      <StatGrid>
        {Array.from({ length: 4 }, (_, i) => (
          <StatSkeleton key={i} />
        ))}
      </StatGrid>
      <div className="grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-72 rounded-xl lg:col-span-2" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    </div>
  );
}
