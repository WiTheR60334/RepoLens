import "server-only";

import { ExternalLinkIcon, MessageSquareTextIcon } from "lucide-react";

import { PendingButton } from "@/components/review/pending-button";
import {
  fieldClass,
  IssueFields,
  type IssueLocation,
} from "@/components/review/issue-fields";
import { ToneBadge } from "@/components/triage/triage-badges";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  COMMENT_KIND_LABELS,
  describeCommentStatus,
  formatTimestamp,
} from "@/lib/review-display";
import { draftComment, rejectComment, updateComment } from "@/server/actions/review";
import type { CommentProposalRow } from "@/server/db/schema";
import { PUBLISH_STALE_AFTER_MS } from "@/server/review/comments";

function Who({
  label,
  userId,
  at,
  names,
}: {
  label: string;
  userId: string | null;
  at: Date | null;
  names: Record<string, string>;
}) {
  if (at === null) return null;
  return (
    <span>
      {label} {userId ? (names[userId] ?? "someone") : "someone"} · {formatTimestamp(at)}
    </span>
  );
}

function Proposal({
  location,
  proposal,
  names,
  publishingConfigured,
  now,
}: {
  location: IssueLocation;
  proposal: CommentProposalRow;
  names: Record<string, string>;
  publishingConfigured: boolean;
  now: Date;
}) {
  const status = describeCommentStatus(proposal, now, PUBLISH_STALE_AFTER_MS);
  const stale =
    proposal.status === "publishing" &&
    proposal.publishStartedAt !== null &&
    now.getTime() - proposal.publishStartedAt.getTime() > PUBLISH_STALE_AFTER_MS;
  const unknown =
    stale || (proposal.status === "failed" && proposal.errorCode === "outcome_unknown");
  const editable =
    proposal.status === "pending" || (proposal.status === "failed" && !unknown);
  const open = editable || unknown;
  const hidden = (
    <>
      <IssueFields location={location} />
      <input type="hidden" name="proposalId" value={proposal.id} />
    </>
  );

  return (
    <li
      id={`comment-${proposal.id}`}
      className="flex scroll-mt-28 flex-col gap-2 px-3 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">
          {COMMENT_KIND_LABELS[proposal.kind] ?? proposal.kind}
        </span>
        <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
        {proposal.githubCommentUrl ? (
          <a
            href={proposal.githubCommentUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs hover:underline"
          >
            View on GitHub
            <ExternalLinkIcon aria-hidden className="size-3" />
          </a>
        ) : null}
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <Who
          label="Drafted by"
          userId={proposal.createdByUserId}
          at={proposal.createdAt}
          names={names}
        />
        <Who
          label="Edited by"
          userId={proposal.editedByUserId}
          at={proposal.editedAt}
          names={names}
        />
        <Who
          label="Approved by"
          userId={proposal.approvedByUserId}
          at={proposal.approvedAt}
          names={names}
        />
        <Who
          label="Rejected by"
          userId={proposal.rejectedByUserId}
          at={proposal.rejectedAt}
          names={names}
        />
        {proposal.publishedAt ? (
          <span>Posted {formatTimestamp(proposal.publishedAt)}</span>
        ) : null}
        {proposal.attempts > 1 ? <span>{proposal.attempts} attempts</span> : null}
      </p>
      {proposal.rejectionReason ? (
        <p className="text-xs">Reason: {proposal.rejectionReason}</p>
      ) : null}
      {proposal.status === "failed" && proposal.errorMessage ? (
        <p role="alert" className="text-sm text-destructive">
          {proposal.errorMessage}
          {proposal.retryAfter && proposal.retryAfter > now
            ? ` Try again after ${formatTimestamp(proposal.retryAfter)}.`
            : ""}
        </p>
      ) : null}
      {stale ? (
        <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">
          The last attempt did not finish. Approving again first checks GitHub for the
          comment, so it is not posted twice.
        </p>
      ) : null}

      {editable ? (
        <form action={updateComment} className="flex flex-col gap-2">
          {hidden}
          <input type="hidden" name="expectedSha256" value={proposal.bodySha256} />
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Comment text (Markdown). This exact text is posted when you approve.
            </span>
            <textarea
              name="body"
              defaultValue={proposal.body}
              rows={Math.min(18, Math.max(6, proposal.body.split("\n").length + 1))}
              maxLength={60_000}
              required
              className={`${fieldClass} font-mono text-xs`}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <PendingButton name="intent" value="save" pendingLabel="Saving…">
              Save edits
            </PendingButton>
            <PendingButton
              name="intent"
              value="approve"
              variant="default"
              pendingLabel="Posting…"
              disabled={!publishingConfigured}
            >
              {proposal.status === "failed"
                ? "Approve and retry"
                : "Approve and post to GitHub"}
            </PendingButton>
            <span className="text-xs text-muted-foreground">
              {publishingConfigured
                ? "Posted publicly as the RepoLens GitHub App. Only after you approve."
                : "Posting needs the GitHub App to be configured on this deployment."}
            </span>
          </div>
        </form>
      ) : (
        <details open={unknown}>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {proposal.status === "published" ? "Posted text" : "Text"}
          </summary>
          <pre className="mt-1 max-h-80 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
            {proposal.body}
          </pre>
        </details>
      )}

      {unknown ? (
        <form action={updateComment} className="flex flex-wrap items-center gap-2">
          {hidden}
          <input type="hidden" name="expectedSha256" value={proposal.bodySha256} />
          <input type="hidden" name="body" value={proposal.body} />
          <PendingButton
            name="intent"
            value="approve"
            variant="default"
            pendingLabel="Checking…"
            disabled={!publishingConfigured}
          >
            Check GitHub and retry
          </PendingButton>
          <span className="text-xs text-muted-foreground">
            RepoLens looks for this comment on the issue first and posts only if it is not
            there.
          </span>
        </form>
      ) : null}

      {open ? (
        <form action={rejectComment} className="flex flex-wrap items-center gap-2">
          {hidden}
          <input
            name="reason"
            maxLength={500}
            placeholder="Reason (optional)"
            aria-label="Reason for rejecting"
            className={`${fieldClass} min-w-48 flex-1 text-xs`}
          />
          <PendingButton variant="ghost" pendingLabel="Rejecting…">
            Reject
          </PendingButton>
        </form>
      ) : null}
    </li>
  );
}

/** Proposed GitHub comments for one issue: draft, edit, approve or reject. */
export function CommentProposalsCard({
  location,
  proposals,
  names,
  sources,
  publishingConfigured,
  now,
}: {
  location: IssueLocation;
  proposals: readonly CommentProposalRow[];
  names: Record<string, string>;
  sources: {
    investigationId: number | null;
    missingInformationRunId: number | null;
  };
  publishingConfigured: boolean;
  now: Date;
}) {
  return (
    <Card id="comments" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>GitHub comments</CardTitle>
        <CardDescription>
          RepoLens can draft a comment from a result. Nothing is posted on its own: a
          person reads the text, edits it if needed, and approves it. Each step is
          recorded with who did it and when.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          {sources.investigationId !== null ? (
            <form action={draftComment}>
              <IssueFields location={location} />
              <input type="hidden" name="kind" value="investigation_summary" />
              <input type="hidden" name="sourceId" value={sources.investigationId} />
              <PendingButton size="sm" pendingLabel="Drafting…">
                Draft from investigation #{sources.investigationId}
              </PendingButton>
            </form>
          ) : null}
          {sources.missingInformationRunId !== null ? (
            <form action={draftComment}>
              <IssueFields location={location} />
              <input type="hidden" name="kind" value="missing_information" />
              <input
                type="hidden"
                name="sourceId"
                value={sources.missingInformationRunId}
              />
              <PendingButton size="sm" pendingLabel="Drafting…">
                Draft a request for missing information
              </PendingButton>
            </form>
          ) : null}
          {sources.investigationId === null &&
          sources.missingInformationRunId === null ? (
            <p className="text-xs text-muted-foreground">
              Investigate the issue, or confirm a duplicate, to draft a comment.
            </p>
          ) : null}
        </div>
        {proposals.length === 0 ? (
          <EmptyState
            compact
            icon={MessageSquareTextIcon}
            title="No comments proposed for this issue"
          />
        ) : (
          <ul className="divide-y rounded-lg border">
            {proposals.map((proposal) => (
              <Proposal
                key={proposal.id}
                location={location}
                proposal={proposal}
                names={names}
                publishingConfigured={publishingConfigured}
                now={now}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
