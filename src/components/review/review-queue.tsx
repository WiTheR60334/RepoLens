import "server-only";

import Link from "next/link";
import { connection } from "next/server";

import { SignInPrompt } from "@/components/auth/user-menu";
import { ToneBadge } from "@/components/triage/triage-badges";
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
  COMMENT_ERROR_LABELS,
  COMMENT_KIND_LABELS,
  COMMENT_STATUS_DISPLAY,
  describeActivity,
  formatTimestamp,
} from "@/lib/review-display";
import { CATEGORY_LABELS, VERDICT_DISPLAY } from "@/lib/triage-display";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getReviewQueue, type QueueIssue } from "@/server/review/queries";

function issueHref(issue: Pick<QueueIssue, "repositoryId" | "number">, anchor: string) {
  return `/repos/${issue.repositoryId}/issues/${issue.number}#${anchor}`;
}

function IssueLink({ issue, anchor }: { issue: QueueIssue; anchor: string }) {
  return (
    <Link href={issueHref(issue, anchor)} className="min-w-0 hover:underline">
      <span className="text-muted-foreground">{issue.repositoryName}</span> #
      {issue.number} <span className="break-words">{issue.title}</span>
    </Link>
  );
}

function Section({
  title,
  description,
  total,
  shown,
  empty,
  children,
}: {
  title: string;
  description: string;
  total: number;
  shown: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {title}
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {total}
          </span>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <>
            <ul className="flex flex-col divide-y rounded-lg border text-sm">
              {children}
            </ul>
            {total > shown ? (
              <p className="text-xs text-muted-foreground">
                Showing the newest {shown} of {total}.
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** /reviews: everything waiting for a person, across the repositories they manage. */
export async function ReviewQueuePanel() {
  // Per-request data: never prerendered.
  await connection();
  const user = await getSignedInUser();
  if (user === null) {
    return <SignInPrompt reason="Sign in with GitHub to review RepoLens results." />;
  }
  const queue = await getReviewQueue(getDb(), user.id);
  if (queue.repositoryCount === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center">
        <p className="max-w-md text-sm text-muted-foreground">
          Track a repository to review its triage results, investigations and proposed
          comments.
        </p>
        <Link
          href="/repos"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Go to Repositories
        </Link>
      </div>
    );
  }
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Section
        title="Proposed GitHub comments"
        description="Waiting for approval, or not posted yet. Nothing is posted until a person approves it."
        total={queue.comments.length}
        shown={queue.comments.length}
        empty="No comments waiting."
      >
        {queue.comments.map((item) => {
          const status = COMMENT_STATUS_DISPLAY[item.status] ?? {
            label: item.status,
            tone: "neutral" as const,
          };
          return (
            <li key={item.id} className="flex flex-col gap-1 px-3 py-2">
              <IssueLink issue={item} anchor={`comment-${item.id}`} />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span>{COMMENT_KIND_LABELS[item.kind] ?? item.kind}</span>
                <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
                {item.errorCode ? (
                  <span className="text-destructive">
                    {COMMENT_ERROR_LABELS[item.errorCode] ?? item.errorCode}
                  </span>
                ) : null}
                <span className="text-muted-foreground">
                  {formatTimestamp(item.createdAt)}
                </span>
              </div>
            </li>
          );
        })}
      </Section>

      <Section
        title="Duplicate suggestions"
        description="Likely duplicates and related issues from the latest triage that nobody has approved or rejected."
        total={queue.duplicatesTotal}
        shown={queue.duplicates.length}
        empty="No duplicate suggestions waiting."
      >
        {queue.duplicates.map((item) => {
          const verdict = VERDICT_DISPLAY[item.verdict];
          return (
            <li key={item.suggestionId} className="flex flex-col gap-1 px-3 py-2">
              <IssueLink issue={item} anchor="duplicates" />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {verdict ? (
                  <ToneBadge tone={verdict.tone}>{verdict.label}</ToneBadge>
                ) : null}
                <span>of #{item.candidateNumber}</span>
              </div>
            </li>
          );
        })}
      </Section>

      <Section
        title="Classifications to review"
        description="The latest classification of each issue that nobody has reviewed for accuracy yet."
        total={queue.classificationsTotal}
        shown={queue.classifications.length}
        empty="Every classification has been reviewed."
      >
        {queue.classifications.map((item) => (
          <li key={item.runId} className="flex flex-col gap-1 px-3 py-2">
            <IssueLink issue={item} anchor="classification-review" />
            <p className="text-xs text-muted-foreground">
              {item.category ? CATEGORY_LABELS[item.category] : "Unclassified"}
              {item.finishedAt ? ` · ${formatTimestamp(item.finishedAt)}` : ""}
            </p>
          </li>
        ))}
      </Section>

      <Section
        title="Investigations to review"
        description="The latest investigation report of each issue that nobody has reviewed yet."
        total={queue.investigationsTotal}
        shown={queue.investigations.length}
        empty="Every investigation has been reviewed."
      >
        {queue.investigations.map((item) => (
          <li key={item.investigationId} className="flex flex-col gap-1 px-3 py-2">
            <IssueLink issue={item} anchor="investigation-review" />
            <p className="text-xs text-muted-foreground">
              Investigation #{item.investigationId}
              {item.confidence ? ` · confidence ${item.confidence}` : ""}
              {item.finishedAt ? ` · ${formatTimestamp(item.finishedAt)}` : ""}
            </p>
          </li>
        ))}
      </Section>

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Recent review activity</CardTitle>
          <CardDescription>
            From the append-only audit log: who did what, and when.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {queue.activity.length === 0 ? (
            <p className="text-sm text-muted-foreground">No review activity yet.</p>
          ) : (
            <ol className="flex flex-col gap-1.5 text-sm">
              {queue.activity.map((item) => (
                <li key={item.id} className="flex flex-wrap gap-x-2">
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatTimestamp(item.createdAt)}
                  </span>
                  <span>
                    <span className="font-medium">{item.actorName ?? item.actor}</span>{" "}
                    {describeActivity(item)}
                    {item.issue ? (
                      <>
                        {" on "}
                        <Link
                          href={issueHref(item.issue, "activity")}
                          className="hover:underline"
                        >
                          #{item.issue.number}
                        </Link>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ReviewQueueSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-48 w-full rounded-xl" />
      ))}
    </div>
  );
}
