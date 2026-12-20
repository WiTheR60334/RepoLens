import "server-only";

import Link from "next/link";
import { ChartColumnIcon, FolderGit2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { SignInPrompt } from "@/components/auth/user-menu";
import {
  BarList,
  ColumnChart,
  LineChart,
  SegmentedBar,
  TableView,
} from "@/components/insights/charts";
import { RepositoryFilter } from "@/components/insights/repository-filter";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatCompact,
  formatCount,
  formatDate,
  formatDays,
  formatMs,
  formatRate,
  formatSeconds,
  formatWeek,
  PATTERN_KIND_LABELS,
  PURPOSE_LABELS,
} from "@/lib/insights/display";
import type { InsightsSnapshot, IssueRef } from "@/lib/insights/metrics";
import { resolveInsightsScope } from "@/lib/insights/scope";
import { CATEGORY_LABELS } from "@/lib/triage-display";
import { cn } from "@/lib/utils";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listRepositoriesForUser } from "@/server/github-app/installations";
import { getInsights } from "@/server/insights/queries";

type SearchParams = Record<string, string | string[] | undefined>;

// ---------------------------------------------------------------------------
// Building blocks

function Section({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-24 items-center justify-center rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
      <p className="max-w-sm">{children}</p>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10">
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tracking-tight">{value}</span>
      {hint ? (
        <span className="truncate text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

type RepoNames = Map<number, string>;

/** "#3", or "owner/name#3" when the view spans several repositories. */
function IssueLink({
  issue,
  names,
  multiRepo,
}: {
  issue: IssueRef;
  names: RepoNames;
  multiRepo: boolean;
}) {
  const name = names.get(issue.repositoryId);
  const label =
    multiRepo && name
      ? `${name.split("/")[1] ?? name}#${issue.number}`
      : `#${issue.number}`;
  return (
    <Link
      href={`/repos/${issue.repositoryId}/issues/${issue.number}`}
      className="tabular-nums underline-offset-2 hover:underline"
    >
      {label}
    </Link>
  );
}

function IssueLinks({
  refs,
  names,
  multiRepo,
  max = 8,
}: {
  refs: IssueRef[];
  names: RepoNames;
  multiRepo: boolean;
  max?: number;
}) {
  const shown = refs.slice(0, max);
  return (
    <span className="inline-flex flex-wrap gap-x-1.5">
      {shown.map((ref) => (
        <IssueLink
          key={`${ref.repositoryId}#${ref.number}`}
          issue={ref}
          names={names}
          multiRepo={multiRepo}
        />
      ))}
      {refs.length > shown.length ? (
        <span className="text-muted-foreground">+{refs.length - shown.length} more</span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Loading and empty states

export function InsightsSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading insights">
      <Skeleton className="h-8 w-72" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-20 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
      <Skeleton className="h-72 rounded-xl" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}

function NoRepositories() {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted">
          <FolderGit2Icon className="size-5 text-muted-foreground" aria-hidden />
        </span>
        <p className="text-sm font-medium">No tracked repositories</p>
        <p className="max-w-md text-sm text-muted-foreground">
          Insights are calculated from the issues, triage results, investigations and
          reviews RepoLens stores for the repositories you track. Track a repository to
          start collecting them.
        </p>
        <Link href="/repos" className={buttonVariants({ size: "sm" })}>
          Go to Repositories
        </Link>
      </CardContent>
    </Card>
  );
}

function RepositoryUnavailable() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Repository not available</CardTitle>
        <CardDescription>
          It does not exist, you do not manage it, or it is not tracked. Choose another
          repository above, or{" "}
          <Link href="/insights" className="underline underline-offset-2">
            show all tracked repositories
          </Link>
          .
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function NoIssuesYet({ scopeLabel }: { scopeLabel: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted">
          <ChartColumnIcon className="size-5 text-muted-foreground" aria-hidden />
        </span>
        <p className="text-sm font-medium">No issues stored for {scopeLabel} yet</p>
        <p className="max-w-md text-sm text-muted-foreground">
          The dashboard fills in as issues arrive by webhook or by a full sync on the
          issue triage page. Nothing here is estimated: every chart is counted from stored
          rows.
        </p>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The dashboard

/** /insights: engineering metrics computed from stored RepoLens data. */
export async function InsightsPanel({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const query = await searchParams;
  const user = await getSignedInUser();
  if (user === null) {
    return (
      <SignInPrompt reason="Sign in with GitHub to see insights for your repositories." />
    );
  }
  const db = getDb();
  const repos = await listRepositoriesForUser(db, user.id);
  const scope = resolveInsightsScope(repos, query.repo);

  const filter = (
    <RepositoryFilter
      repositories={scope.repositories}
      selected={scope.kind === "repository" ? scope.repository.id : "all"}
    />
  );
  if (scope.repositories.length === 0) return <NoRepositories />;
  if (scope.kind === "unavailable") {
    return (
      <div className="flex flex-col gap-6">
        {filter}
        <RepositoryUnavailable />
      </div>
    );
  }

  const snapshot = await getInsights(db, scope.repositoryIds);
  const names: RepoNames = new Map(
    scope.repositories.map((repo) => [repo.id, repo.fullName]),
  );
  const multiRepo = scope.kind === "all" && scope.repositories.length > 1;
  const scopeLabel =
    scope.kind === "repository"
      ? scope.repository.fullName
      : `${scope.repositories.length} tracked ${scope.repositories.length === 1 ? "repository" : "repositories"}`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {filter}
        <p className="text-xs text-muted-foreground">
          Calculated from stored data at {snapshot.generatedAt.slice(11, 16)} UTC,{" "}
          {formatDate(snapshot.generatedAt)}
        </p>
      </div>
      {snapshot.totals.total === 0 ? (
        <NoIssuesYet scopeLabel={scopeLabel} />
      ) : (
        <Dashboard snapshot={snapshot} names={names} multiRepo={multiRepo} />
      )}
    </div>
  );
}

function Dashboard({
  snapshot,
  names,
  multiRepo,
}: {
  snapshot: InsightsSnapshot;
  names: RepoNames;
  multiRepo: boolean;
}) {
  const { totals, age, reopens, investigations, feedback, accuracy, ai } = snapshot;
  const potentialClusters = snapshot.clusters.length;
  const issuesInClusters = snapshot.clusters.reduce((sum, c) => sum + c.issues.length, 0);

  return (
    <div className="flex flex-col gap-6">
      {/* 1-2: headline counts */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Stat
          label="Total issues"
          value={formatCount(totals.total)}
          hint={`${formatCount(totals.triaged)} triaged`}
        />
        <Stat
          label="Open"
          value={formatCount(totals.open)}
          hint={`${formatRate(totals.total ? totals.open / totals.total : null)} of all`}
        />
        <Stat
          label="Closed"
          value={formatCount(totals.closed)}
          hint={
            age.medianDaysToClose === null
              ? "None closed yet"
              : `Median ${formatDays(age.medianDaysToClose)} to close`
          }
        />
        <Stat
          label="Duplicate clusters"
          value={formatCount(potentialClusters)}
          hint={`${formatCount(issuesInClusters)} issues involved`}
        />
        <Stat
          label="Reopen rate"
          value={formatRate(reopens.reopenRate)}
          hint={`${formatCount(reopens.reopenEvents)} reopen events`}
        />
        <Stat
          label="Investigations"
          value={formatCount(investigations.total)}
          hint={`${formatCount(investigations.issuesInvestigated)} issues covered`}
        />
      </div>

      {/* 3 and 5 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <CategoriesCard snapshot={snapshot} />
        <AgeCard snapshot={snapshot} />
      </div>

      {/* 6 */}
      <ReopenCard snapshot={snapshot} names={names} multiRepo={multiRepo} />

      {/* 4 and 7 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <ClustersCard snapshot={snapshot} names={names} multiRepo={multiRepo} />
        <AreasCard snapshot={snapshot} />
      </div>

      {/* 8 */}
      <PatternsCard snapshot={snapshot} names={names} multiRepo={multiRepo} />

      {/* 9 and 10 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <InvestigationsCard snapshot={snapshot} />
        <FeedbackCard feedback={feedback} accuracy={accuracy} ai={ai} />
      </div>
    </div>
  );
}

function CategoriesCard({ snapshot }: { snapshot: InsightsSnapshot }) {
  const { categories, totals } = snapshot;
  return (
    <Section
      title="Issues by category"
      description="From each issue's latest completed triage."
    >
      {totals.triaged === 0 ? (
        <Empty>No issue has been triaged yet, so there are no categories to count.</Empty>
      ) : (
        <>
          <BarList
            ariaLabel="Issues by category"
            items={categories.map((c) => ({
              key: c.category,
              label: CATEGORY_LABELS[c.category] ?? c.category,
              value: c.total,
              detail: [`${c.open} open, ${c.total - c.open} closed`],
            }))}
          />
          {totals.untriaged > 0 ? (
            <p className="text-xs text-muted-foreground">
              {formatCount(totals.untriaged)} of {formatCount(totals.total)} issues are
              not triaged yet and are not counted above.
            </p>
          ) : null}
          <TableView
            caption="Issues by category"
            columns={["Category", "Issues", "Open", "Closed"]}
            rows={categories.map((c) => [
              CATEGORY_LABELS[c.category] ?? c.category,
              c.total,
              c.open,
              c.total - c.open,
            ])}
          />
        </>
      )}
    </Section>
  );
}

function AgeCard({ snapshot }: { snapshot: InsightsSnapshot }) {
  const { age } = snapshot;
  return (
    <Section title="Issue age" description="How long open issues have been open.">
      {age.openCount === 0 ? (
        <Empty>
          There are no open issues. Median time to close:{" "}
          {formatDays(age.medianDaysToClose)}.
        </Empty>
      ) : (
        <>
          <ColumnChart
            ariaLabel="Open issues by age"
            data={age.buckets.map((b) => ({
              key: b.key,
              label: b.label,
              axisLabel: b.shortLabel,
              value: b.count,
              detail: `${b.count} open ${b.count === 1 ? "issue" : "issues"}`,
            }))}
          />
          <dl className="grid grid-cols-3 gap-3">
            <MiniStat label="Median open age" value={formatDays(age.medianOpenAgeDays)} />
            <MiniStat
              label="Median time to close"
              value={formatDays(age.medianDaysToClose)}
            />
            <MiniStat
              label="Oldest open"
              value={
                age.oldestOpen
                  ? `#${age.oldestOpen.number} · ${formatDays(age.oldestOpen.ageDays)}`
                  : "–"
              }
            />
          </dl>
          <TableView
            caption="Open issues by age"
            columns={["Age", "Open issues"]}
            rows={age.buckets.map((b) => [b.label, b.count])}
          />
        </>
      )}
    </Section>
  );
}

/** Where the reopen counts come from, in words. */
function reopenSourceNote(reopens: InsightsSnapshot["reopens"]): string {
  const base = "Per week (Monday, UTC) over the last 12 weeks.";
  const read = reopens.historyRead;
  if (!read || read.repositories === 0) {
    return `${base} Reopens are counted from GitHub's issue webhooks since the repository was tracked; older reopens appear once the issue sync has read the repository's issue events.`;
  }
  const scope =
    read.repositories === read.total
      ? ""
      : ` (read for ${read.repositories} of ${read.total} repositories so far)`;
  return `${base} Reopens come from GitHub's issue events, including those before RepoLens tracked the repository${scope}, plus webhooks not yet matched by an event.`;
}

function ReopenCard({
  snapshot,
  names,
  multiRepo,
}: {
  snapshot: InsightsSnapshot;
  names: RepoNames;
  multiRepo: boolean;
}) {
  const { reopens } = snapshot;
  const labels = reopens.weeks.map((w) => formatWeek(w.weekStart));
  const quiet = reopens.weeks.every((w) => w.opened + w.closed + w.reopened === 0);
  return (
    <Section title="Opened, closed and reopened" description={reopenSourceNote(reopens)}>
      {quiet ? (
        <Empty>No issue was opened, closed or reopened in the last 12 weeks.</Empty>
      ) : (
        <LineChart
          ariaLabel="Issues opened, closed and reopened per week"
          labels={labels}
          series={[
            {
              key: "opened",
              label: "Opened",
              color: "chart-1",
              values: reopens.weeks.map((w) => w.opened),
            },
            {
              key: "closed",
              label: "Closed",
              color: "chart-2",
              values: reopens.weeks.map((w) => w.closed),
            },
            {
              key: "reopened",
              label: "Reopened",
              color: "chart-3",
              values: reopens.weeks.map((w) => w.reopened),
            },
          ]}
        />
      )}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MiniStat label="Reopen events" value={formatCount(reopens.reopenEvents)} />
        <MiniStat label="Issues reopened" value={formatCount(reopens.reopenedIssues)} />
        <MiniStat
          label="Issues ever closed"
          value={formatCount(reopens.everClosedIssues)}
        />
        <MiniStat label="Reopen rate" value={formatRate(reopens.reopenRate)} />
      </dl>
      {reopens.mostReopened.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-muted-foreground">Reopened most often</span>
          <ul className="flex flex-col gap-1">
            {reopens.mostReopened.map((item) => (
              <li key={`${item.repositoryId}#${item.number}`} className="flex gap-2">
                <IssueLink issue={item} names={names} multiRepo={multiRepo} />
                <span className="min-w-0 flex-1 truncate">
                  {item.title ?? "(issue no longer stored)"}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {item.reopens}×
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <TableView
        caption="Issues opened, closed and reopened per week"
        columns={["Week of", "Opened", "Closed", "Reopened"]}
        rows={reopens.weeks.map((w) => [
          formatWeek(w.weekStart),
          w.opened,
          w.closed,
          w.reopened,
        ])}
      />
    </Section>
  );
}

function ClustersCard({
  snapshot,
  names,
  multiRepo,
}: {
  snapshot: InsightsSnapshot;
  names: RepoNames;
  multiRepo: boolean;
}) {
  const { clusters } = snapshot;
  return (
    <Section
      title="Potential duplicate clusters"
      description="Issues linked by a confirmed duplicate review, or by a “duplicate” verdict from the latest triage that nobody rejected."
    >
      {clusters.length === 0 ? (
        <Empty>No duplicates have been found or confirmed among these issues.</Empty>
      ) : (
        <ul className="flex flex-col divide-y">
          {clusters.slice(0, 8).map((cluster) => (
            <li
              key={cluster.issues.map((i) => i.id).join("-")}
              className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{cluster.issues.length} issues</span>
                {cluster.confirmed ? (
                  <Badge variant="secondary" className="font-normal">
                    Confirmed by a person
                  </Badge>
                ) : (
                  <Badge variant="outline" className="font-normal">
                    {cluster.suggestedLinks} unreviewed{" "}
                    {cluster.suggestedLinks === 1 ? "link" : "links"}
                  </Badge>
                )}
                <span className="text-xs text-muted-foreground">
                  {cluster.openCount} open
                </span>
              </div>
              <ul className="flex flex-col gap-0.5 text-sm">
                {cluster.issues.map((issue) => (
                  <li key={issue.id} className="flex min-w-0 gap-2">
                    <IssueLink issue={issue} names={names} multiRepo={multiRepo} />
                    <span className="min-w-0 truncate text-muted-foreground">
                      {issue.title}
                    </span>
                    {issue.state === "closed" ? (
                      <span className="text-xs text-muted-foreground">closed</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function AreasCard({ snapshot }: { snapshot: InsightsSnapshot }) {
  const { codeAreas, components } = snapshot;
  const top = (list: typeof codeAreas) =>
    list.slice(0, 6).map((area) => ({
      key: area.label,
      label: area.label,
      value: area.issues,
      detail: [
        `${area.issues} ${area.issues === 1 ? "issue" : "issues"}, ${area.openIssues} open`,
        area.issueRefs.map((r) => `#${r.number}`).join(", "),
      ],
    }));
  return (
    <Section
      title="Frequently affected areas"
      description="Distinct issues per area. Code areas are directories of files cited by each issue's latest investigation; components are named by triage."
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Code areas (from investigations)
        </h3>
        {codeAreas.length === 0 ? (
          <Empty>No completed investigation has cited a file yet.</Empty>
        ) : (
          <BarList ariaLabel="Issues per code area" items={top(codeAreas)} />
        )}
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Components (from triage)
        </h3>
        {components.length === 0 ? (
          <Empty>Triage has not named any components yet.</Empty>
        ) : (
          <BarList ariaLabel="Issues per component" items={top(components)} />
        )}
      </div>
      {codeAreas.length + components.length > 0 ? (
        <TableView
          caption="Frequently affected areas"
          columns={["Area", "Source", "Issues", "Open"]}
          rows={[
            ...codeAreas.map(
              (a) =>
                [a.label, "Investigation", a.issues, a.openIssues] as (string | number)[],
            ),
            ...components.map(
              (c) => [c.label, "Triage", c.issues, c.openIssues] as (string | number)[],
            ),
          ]}
        />
      ) : null}
    </Section>
  );
}

function PatternsCard({
  snapshot,
  names,
  multiRepo,
}: {
  snapshot: InsightsSnapshot;
  names: RepoNames;
  multiRepo: boolean;
}) {
  const { patterns } = snapshot;
  return (
    <Section
      title="Recurring problem patterns"
      description="Components, error messages and code areas shared by two or more issues. Similar wordings are grouped by rule, not by AI: the same words in any order or form (“MatrixCells”, “matrix cell”), a name inside a longer one (“React matrix cell”), or error messages that differ only in numbers, IDs and quoted values. Code areas match exactly. “Came back” means an issue with the pattern was opened after another one was closed."
    >
      {patterns.length === 0 ? (
        <Empty>
          No component, error message or code area appears in more than one issue yet.
        </Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="border-b py-2 pr-3 font-medium">
                  Pattern
                </th>
                <th scope="col" className="border-b py-2 pr-3 font-medium">
                  Kind
                </th>
                <th scope="col" className="border-b py-2 pr-3 text-right font-medium">
                  Issues
                </th>
                <th scope="col" className="border-b py-2 pr-3 font-medium">
                  Seen
                </th>
                <th scope="col" className="border-b py-2 font-medium">
                  Issues
                </th>
              </tr>
            </thead>
            <tbody>
              {patterns.slice(0, 12).map((p) => (
                <tr key={`${p.kind}:${p.label}`} className="align-top">
                  <td className="max-w-64 border-b border-border/50 py-2 pr-3">
                    <span
                      className={cn(
                        "break-words",
                        p.kind === "error_message" && "font-mono text-xs",
                      )}
                    >
                      {p.label}
                    </span>
                    {p.recurredAfterClose ? (
                      <Badge variant="outline" className="ml-2 font-normal">
                        Came back
                      </Badge>
                    ) : null}
                    {p.variants.length > 0 ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        Also written as: {p.variants.slice(0, 4).join(" · ")}
                        {p.variants.length > 4
                          ? ` and ${p.variants.length - 4} more`
                          : ""}
                      </span>
                    ) : null}
                  </td>
                  <td className="border-b border-border/50 py-2 pr-3 text-muted-foreground">
                    {PATTERN_KIND_LABELS[p.kind]}
                  </td>
                  <td className="border-b border-border/50 py-2 pr-3 text-right tabular-nums">
                    {p.issues}
                    <span className="text-muted-foreground"> ({p.openIssues} open)</span>
                  </td>
                  <td className="border-b border-border/50 py-2 pr-3 whitespace-nowrap text-muted-foreground">
                    {formatDate(p.firstSeen)} – {formatDate(p.lastSeen)}
                  </td>
                  <td className="border-b border-border/50 py-2">
                    <IssueLinks refs={p.issueRefs} names={names} multiRepo={multiRepo} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function InvestigationsCard({ snapshot }: { snapshot: InsightsSnapshot }) {
  const { investigations: inv } = snapshot;
  return (
    <Section
      title="Investigation activity"
      description="AI investigations started per week, and how their evidence held up."
    >
      {inv.total === 0 ? (
        <Empty>
          No investigation has been run yet. Start one with Investigate on an issue page.
        </Empty>
      ) : (
        <>
          <ColumnChart
            ariaLabel="Investigations started per week"
            labelEvery={4}
            data={inv.weekly.map((w) => ({
              key: w.weekStart,
              label: formatWeek(w.weekStart),
              value: w.started,
              detail: `${w.started} started`,
            }))}
          />
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MiniStat label="Completed" value={formatCount(inv.byStatus.completed)} />
            <MiniStat label="Failed" value={formatCount(inv.byStatus.failed)} />
            <MiniStat
              label="In progress"
              value={formatCount(inv.byStatus.queued + inv.byStatus.running)}
            />
            <MiniStat
              label="Median duration"
              value={formatSeconds(inv.medianDurationSeconds)}
            />
          </dl>
          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">
              Evidence in completed investigations
            </span>
            <SegmentedBar
              ariaLabel="Completed investigations by evidence sufficiency"
              segments={[
                {
                  key: "sufficient",
                  label: "Sufficient",
                  value: inv.sufficiency.sufficient,
                  className: "bg-chart-ordinal-1",
                },
                {
                  key: "partial",
                  label: "Partial",
                  value: inv.sufficiency.partial,
                  className: "bg-chart-ordinal-2",
                },
                {
                  key: "insufficient",
                  label: "Insufficient",
                  value: inv.sufficiency.insufficient,
                  className: "bg-chart-ordinal-3",
                },
              ]}
            />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">
              Report confidence after validation
            </span>
            <SegmentedBar
              ariaLabel="Completed investigations by confidence"
              segments={[
                {
                  key: "high",
                  label: "High",
                  value: inv.confidence.high,
                  className: "bg-chart-ordinal-1",
                },
                {
                  key: "medium",
                  label: "Medium",
                  value: inv.confidence.medium,
                  className: "bg-chart-ordinal-2",
                },
                {
                  key: "low",
                  label: "Low",
                  value: inv.confidence.low,
                  className: "bg-chart-ordinal-3",
                },
              ]}
            />
          </div>
          <TableView
            caption="Investigations started per week"
            columns={["Week of", "Started"]}
            rows={inv.weekly.map((w) => [formatWeek(w.weekStart), w.started])}
          />
        </>
      )}
    </Section>
  );
}

function AccuracyBlock({ accuracy }: { accuracy: InsightsSnapshot["accuracy"] }) {
  const rows = [
    { label: "Classifications", summary: accuracy.classification },
    { label: "Investigations", summary: accuracy.investigation },
  ];
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">Accuracy reviews</h3>
      {accuracy.classification.reviews + accuracy.investigation.reviews === 0 ? (
        <Empty>
          Nobody has reviewed a classification or investigation for accuracy yet. Reviews
          are made on each issue page and listed under Reviews.
        </Empty>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {rows.map(({ label, summary }) => (
              <MiniStat
                key={label}
                label={`${label} accurate`}
                value={`${formatRate(summary.accuracyRate)} (${summary.accurate}/${summary.reviews})`}
              />
            ))}
            <MiniStat
              label="Category corrections"
              value={formatCount(accuracy.classification.categoryCorrections)}
            />
            <MiniStat
              label="Priority corrections"
              value={formatCount(accuracy.classification.priorityCorrections)}
            />
          </dl>
          <p className="text-xs text-muted-foreground">
            {rows
              .filter(({ summary }) => summary.reviews > 0)
              .map(
                ({ label, summary }) =>
                  `${label}: ${summary.partial} partly accurate, ${summary.inaccurate} inaccurate; by prompt version ${summary.byPromptVersion
                    .map(
                      (v) =>
                        `${v.promptVersion} ${formatRate(v.accuracyRate)} (${v.accurate}/${v.reviews})`,
                    )
                    .join(", ")}.`,
              )
              .join(" ")}{" "}
            Partly accurate does not count as accurate.
          </p>
        </>
      )}
    </div>
  );
}

function FeedbackCard({
  feedback,
  accuracy,
  ai,
}: {
  feedback: InsightsSnapshot["feedback"];
  accuracy: InsightsSnapshot["accuracy"];
  ai: InsightsSnapshot["ai"];
}) {
  return (
    <Section
      title="Human feedback and AI evaluation"
      description="People's duplicate decisions compared with the model's verdicts, and how the model calls behaved."
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Duplicate reviews</h3>
        {feedback.reviews === 0 ? (
          <Empty>
            Nobody has confirmed or rejected a duplicate suggestion yet.
            {feedback.awaitingReview > 0
              ? ` ${feedback.awaitingReview} suggestions are waiting for review.`
              : ""}
          </Empty>
        ) : (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MiniStat label="Confirmed" value={formatCount(feedback.confirmed)} />
            <MiniStat label="Rejected" value={formatCount(feedback.rejected)} />
            <MiniStat
              label="Agreed with model"
              value={`${formatRate(feedback.agreementRate)} (${feedback.agreed}/${feedback.scored})`}
            />
            <MiniStat
              label="Awaiting review"
              value={formatCount(feedback.awaitingReview)}
            />
          </dl>
        )}
        {feedback.reviews > 0 ? (
          <p className="text-xs text-muted-foreground">
            Precision of reviewed “duplicate” verdicts:{" "}
            {formatRate(feedback.duplicatePrecision)}. Based on {feedback.scored} reviewed{" "}
            {feedback.scored === 1 ? "suggestion" : "suggestions"}, so treat small numbers
            with care.
          </p>
        ) : null}
      </div>
      <AccuracyBlock accuracy={accuracy} />
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Model calls</h3>
        {ai.calls === 0 ? (
          <Empty>No model calls have been recorded for these repositories.</Empty>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MiniStat label="Calls" value={formatCount(ai.calls)} />
              <MiniStat label="Error rate" value={formatRate(ai.errorRate)} />
              <MiniStat label="Cache hits" value={formatRate(ai.cacheHitRate)} />
              <MiniStat label="Avg latency" value={formatMs(ai.avgLatencyMs)} />
            </dl>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="text-muted-foreground">
                    <th
                      scope="col"
                      className="border-b py-1.5 pr-2 text-left font-medium"
                    >
                      Purpose
                    </th>
                    <th
                      scope="col"
                      className="border-b py-1.5 px-2 text-right font-medium"
                    >
                      Calls
                    </th>
                    <th
                      scope="col"
                      className="border-b py-1.5 px-2 text-right font-medium"
                    >
                      Errors
                    </th>
                    <th
                      scope="col"
                      className="border-b py-1.5 px-2 text-right font-medium"
                    >
                      Tokens in / out
                    </th>
                    <th
                      scope="col"
                      className="border-b py-1.5 pl-2 text-right font-medium"
                    >
                      Avg latency
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ai.byPurpose.map((p) => (
                    <tr key={p.purpose}>
                      <td className="border-b border-border/50 py-1.5 pr-2">
                        {PURPOSE_LABELS[p.purpose] ?? p.purpose}
                      </td>
                      <td className="border-b border-border/50 py-1.5 px-2 text-right">
                        {formatCount(p.calls)}
                      </td>
                      <td className="border-b border-border/50 py-1.5 px-2 text-right">
                        {formatCount(p.errors)}
                      </td>
                      <td className="border-b border-border/50 py-1.5 px-2 text-right">
                        {formatCompact(p.inputTokens)} / {formatCompact(p.outputTokens)}
                      </td>
                      <td className="border-b border-border/50 py-1.5 pl-2 text-right">
                        {formatMs(p.avgLatencyMs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Output checks</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <MiniStat
            label="Citations removed"
            value={
              ai.citationsChecked > 0
                ? `${formatRate(ai.citationRemovalRate)} (${ai.citationsRemoved}/${ai.citationsChecked})`
                : "–"
            }
          />
          <MiniStat
            label="Triage: insufficient evidence"
            value={formatRate(ai.triageInsufficientRate)}
          />
          <MiniStat
            label="Investigations: insufficient"
            value={formatRate(ai.investigationInsufficientRate)}
          />
        </dl>
        <p className="text-xs text-muted-foreground">
          Precision and recall on the labelled duplicate dataset come from offline runs
          kept in <code className="font-mono">eval/reports</code>, not from the database,
          so they are not charted here.
        </p>
      </div>
    </Section>
  );
}
