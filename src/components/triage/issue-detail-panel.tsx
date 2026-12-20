import "server-only";

import {
  CircleCheckIcon,
  CircleDotIcon,
  CopyCheckIcon,
  ExternalLinkIcon,
  SparklesIcon,
} from "lucide-react";

import { SignInPrompt } from "@/components/auth/user-menu";
import { LinkedWorkCard } from "@/components/history/linked-work-card";
import { InvestigationPanel } from "@/components/investigation/investigation-panel";
import { AutoRefresh } from "@/components/repos/auto-refresh";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { CommentProposalsCard } from "@/components/review/comment-proposals";
import { FeedbackForm } from "@/components/review/feedback-form";
import { IssueFields, type IssueLocation } from "@/components/review/issue-fields";
import { PendingButton } from "@/components/review/pending-button";
import { ReanalysisCard, ReviewActivityCard } from "@/components/review/review-panels";
import { NotAvailable } from "@/components/triage/issues-panel";
import { ToneBadge } from "@/components/triage/triage-badges";
import { SectionNav } from "@/components/layout/section-nav";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  CATEGORY_LABELS,
  DUPLICATE_STATUS_DISPLAY,
  PRIORITY_LABELS,
  VERDICT_DISPLAY,
  degradedNote,
  describeRun,
  formatSimilarity,
  triageNotice,
} from "@/lib/triage-display";
import { formatTimestamp, reviewNotice } from "@/lib/review-display";
import { draftComment } from "@/server/actions/review";
import { reviewSuggestion, triageIssue } from "@/server/actions/triage";
import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { findRepositoryForUser } from "@/server/github-app/installations";
import { getIssueHistory } from "@/server/history/queries";
import { isInvestigationConfigured } from "@/server/investigation/runtime";
import {
  getInvestigationState,
  getIssueReview,
  userNames,
} from "@/server/review/queries";
import { isCommentPublishingConfigured } from "@/server/review/runtime";
import { getIssueTriage, type SuggestionView } from "@/server/triage/queries";
import { isTriageConfigured } from "@/server/triage/runtime";

type SearchParams = Record<string, string | string[] | undefined>;

function List({ title, items }: { title: string; items: readonly string[] | null }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      <ul className="list-disc pl-5 text-sm">
        {items.map((item) => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReviewForm({
  location,
  suggestion,
  names,
}: {
  location: IssueLocation;
  suggestion: SuggestionView;
  names: Record<string, string>;
}) {
  const { repositoryId, number } = location;
  const hidden = (
    <>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="number" value={number} />
      <input type="hidden" name="suggestionId" value={suggestion.id} />
    </>
  );
  if (suggestion.review) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <ToneBadge
          tone={suggestion.review.decision === "confirmed" ? "warning" : "positive"}
        >
          {suggestion.review.decision === "confirmed"
            ? "Confirmed: duplicate"
            : "Rejected: not a duplicate"}
        </ToneBadge>
        <span className="text-muted-foreground">
          by{" "}
          {suggestion.review.reviewedByUserId
            ? (names[suggestion.review.reviewedByUserId] ?? "someone")
            : "someone"}{" "}
          · {formatTimestamp(suggestion.review.updatedAt)}
        </span>
        <form action={reviewSuggestion}>
          {hidden}
          <input type="hidden" name="action" value="cleared" />
          <PendingButton variant="ghost">Undo</PendingButton>
        </form>
        {suggestion.review.decision === "confirmed" ? (
          <form action={draftComment}>
            <IssueFields location={location} />
            <input type="hidden" name="kind" value="duplicate_notice" />
            <input type="hidden" name="sourceId" value={suggestion.id} />
            <PendingButton pendingLabel="Drafting…">
              Draft a duplicate comment
            </PendingButton>
          </form>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={reviewSuggestion}>
        {hidden}
        <input type="hidden" name="action" value="confirmed" />
        <PendingButton>Approve: duplicate</PendingButton>
      </form>
      <form action={reviewSuggestion}>
        {hidden}
        <input type="hidden" name="action" value="rejected" />
        <PendingButton variant="ghost">Reject: not a duplicate</PendingButton>
      </form>
    </div>
  );
}

function Suggestion({
  location,
  suggestion,
  names,
}: {
  location: IssueLocation;
  suggestion: SuggestionView;
  names: Record<string, string>;
}) {
  const verdict =
    VERDICT_DISPLAY[suggestion.verdict] ?? VERDICT_DISPLAY.insufficient_evidence!;
  const r = suggestion.retrieval;
  const found = [
    r.vectorRank !== null
      ? `semantic #${r.vectorRank} (similarity ${formatSimilarity(r.vectorSimilarity)})`
      : null,
    r.keywordRank !== null ? `keyword #${r.keywordRank}` : null,
    r.errorMessageMatch ? "same error message" : null,
    r.sharedLabels.length ? `labels: ${r.sharedLabels.join(", ")}` : null,
    r.sharedComponents.length ? `components: ${r.sharedComponents.join(", ")}` : null,
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{suggestion.rank}.</span>
        <a
          href={suggestion.candidate.htmlUrl}
          target="_blank"
          rel="noreferrer"
          className="text-sm font-medium hover:underline"
        >
          #{suggestion.candidate.number} {suggestion.candidate.title}
        </a>
        <Badge variant="outline" className="font-normal">
          {suggestion.candidate.state}
          {suggestion.candidate.stateReason
            ? ` (${suggestion.candidate.stateReason})`
            : ""}
        </Badge>
        <ToneBadge tone={verdict.tone}>{verdict.label}</ToneBadge>
        <Badge variant="outline" className="font-normal">
          Model confidence: {suggestion.confidence}
        </Badge>
      </div>
      <p className="text-sm">{suggestion.explanation}</p>
      <List title="Shared" items={suggestion.sharedSignals} />
      <List title="Differences" items={suggestion.differences} />
      <p className="text-xs text-muted-foreground">Found by: {found.join(" · ")}</p>
      <ReviewForm location={location} suggestion={suggestion} names={names} />
    </li>
  );
}

/** /repos/[repositoryId]/issues/[number]: one issue's triage. */
export async function IssueDetailPanel({
  params,
  searchParams,
}: {
  params: Promise<{ repositoryId: string; number: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ repositoryId: rawId, number: rawNumber }, query] = await Promise.all([
    params,
    searchParams,
  ]);
  const user = await getSignedInUser();
  if (user === null)
    return <SignInPrompt reason="Sign in with GitHub to see triage results." />;
  const repositoryId = Number(rawId);
  const number = Number(rawNumber);
  const db = getDb();
  const repo =
    Number.isSafeInteger(repositoryId) && Number.isSafeInteger(number)
      ? await findRepositoryForUser(db, user.id, repositoryId)
      : null;
  if (repo === null || repo.selectedAt === null) return <NotAvailable />;
  const view = await getIssueTriage(db, repo.id, number);
  if (view === null) return <NotAvailable />;

  const { issue, run, lastCompleted, suggestions } = view;
  const state = describeRun(run);
  const notice = triageNotice(query.triage);
  const shown = lastCompleted;
  const duplicate = shown?.duplicateStatus
    ? DUPLICATE_STATUS_DISPLAY[shown.duplicateStatus]
    : undefined;
  const visible = suggestions.filter((s) => s.verdict !== "not_related" || s.review);
  const hidden = suggestions.length - visible.length;
  const degraded = degradedNote(shown?.errorCode ?? null);
  const location: IssueLocation = {
    repositoryId: repo.id,
    number: issue.number,
    issueId: issue.id,
  };
  const [review, investigation, history] = await Promise.all([
    getIssueReview(db, issue.id),
    getInvestigationState(db, issue.id),
    getIssueHistory(db, repo.id, issue.id),
  ]);
  const reviewMessage = reviewNotice(query.review);
  const now = new Date();
  const names: Record<string, string> = {
    ...(await userNames(
      db,
      suggestions.map((s) => s.review?.reviewedByUserId),
    )),
    ...review.names,
  };

  return (
    <div className="flex flex-col gap-6">
      {notice ? <NoticeBanner notice={notice} /> : null}
      {reviewMessage ? <NoticeBanner notice={reviewMessage} /> : null}
      {state.active ? <AutoRefresh /> : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {issue.state === "open" ? (
              <Badge variant="success" className="font-normal">
                <CircleDotIcon aria-hidden />
                Open
              </Badge>
            ) : (
              <Badge variant="outline" className="font-normal">
                <CircleCheckIcon aria-hidden />
                Closed
              </Badge>
            )}
            <span>{repo.fullName}</span>
            {issue.authorLogin ? (
              <>
                <span aria-hidden>·</span>
                <span>opened by {issue.authorLogin}</span>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <time dateTime={issue.githubCreatedAt.toISOString()}>
              {issue.githubCreatedAt.toISOString().slice(0, 10)}
            </time>
          </div>
          <CardTitle className="text-lg break-words">
            <span className="font-normal text-muted-foreground">#{issue.number}</span>{" "}
            {issue.title}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <a
              href={issue.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              Open on GitHub
              <ExternalLinkIcon data-icon="inline-end" aria-hidden />
            </a>
            <form action={triageIssue}>
              <input type="hidden" name="repositoryId" value={repo.id} />
              <input type="hidden" name="number" value={issue.number} />
              {run ? <input type="hidden" name="force" value="true" /> : null}
              <Button type="submit" size="sm" variant="outline" disabled={state.active}>
                <SparklesIcon data-icon="inline-start" aria-hidden />
                {run ? "Triage again" : "Triage"}
              </Button>
            </form>
          </div>
        </CardContent>
      </Card>

      <SectionNav
        sections={[
          { id: "investigation", label: "Investigation" },
          ...(shown
            ? [
                { id: "classification", label: "Classification" },
                { id: "duplicates", label: "Duplicates" },
              ]
            : []),
          { id: "linked-work", label: "Linked work" },
          { id: "comments", label: "Comments" },
          { id: "reanalysis", label: "Reanalysis" },
          { id: "activity", label: "Activity" },
        ]}
      />

      <InvestigationPanel
        db={db}
        repositoryId={repo.id}
        issue={{ id: issue.id, number: issue.number }}
        configured={isInvestigationConfigured()}
        query={query}
        review={{
          location,
          userId: user.id,
          feedback: review.feedback.filter((f) => f.targetType === "investigation"),
          names,
        }}
      />

      {shown ? (
        <Card id="classification" className="scroll-mt-28">
          <CardHeader>
            <CardTitle>Classification</CardTitle>
            <CardDescription>
              Suggestions for a maintainer to check, not decisions.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {degraded ? (
              <p className="text-sm text-muted-foreground">{degraded}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {shown.category ? (
                <Badge variant="secondary">{CATEGORY_LABELS[shown.category]}</Badge>
              ) : null}
              {shown.suggestedPriority ? (
                <Badge variant="outline">
                  Suggested priority: {PRIORITY_LABELS[shown.suggestedPriority]}
                </Badge>
              ) : null}
              {shown.hasSufficientDetail === false ? (
                <ToneBadge tone="neutral">Not enough detail to triage reliably</ToneBadge>
              ) : null}
            </div>
            {shown.summary ? <p className="text-sm">{shown.summary}</p> : null}
            {shown.priorityRationale ? (
              <p className="text-xs text-muted-foreground">
                Priority: {shown.priorityRationale}
              </p>
            ) : null}
            <List title="Symptoms" items={shown.symptoms} />
            <List title="Components" items={shown.components} />
            <List
              title="Error messages (quoted from the issue)"
              items={shown.errorMessages}
            />
            <List title="Missing information" items={shown.missingInformation} />
            <FeedbackForm
              location={location}
              target="classification"
              targetId={shown.id}
              feedback={review.feedback.filter((f) => f.triageRunId === shown.id)}
              userId={user.id}
              names={names}
            />
          </CardContent>
        </Card>
      ) : null}

      {shown ? (
        <Card id="duplicates" className="scroll-mt-28">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              Possible duplicates
              {duplicate ? (
                <ToneBadge tone={duplicate.tone}>{duplicate.label}</ToneBadge>
              ) : null}
            </CardTitle>
            <CardDescription>
              Found by semantic and keyword search, then judged by Gemini. Similar wording
              does not make two issues duplicates; approve or reject each suggestion.
              Decisions are kept in RepoLens; a confirmed duplicate can be turned into a
              comment that you approve before it is posted.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {shown.duplicateStatus === "insufficient_evidence" ? (
              <p className="text-sm text-muted-foreground">
                There is not enough information to say whether this issue duplicates
                another. Asking the reporter for the missing details would help.
              </p>
            ) : null}
            {visible.length === 0 ? (
              <EmptyState
                compact
                icon={CopyCheckIcon}
                title={
                  suggestions.length === 0
                    ? "No candidate issues were found"
                    : "No candidate was judged related"
                }
              />
            ) : (
              <ul className="divide-y rounded-lg border">
                {visible.map((suggestion) => (
                  <Suggestion
                    key={suggestion.id}
                    location={location}
                    suggestion={suggestion}
                    names={names}
                  />
                ))}
              </ul>
            )}
            {hidden > 0 ? (
              <p className="text-xs text-muted-foreground">
                {hidden} more candidate{hidden === 1 ? " was" : "s were"} judged not
                related and {hidden === 1 ? "is" : "are"} hidden.
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <LinkedWorkCard
        history={history}
        syncedAt={repo.historySyncedAt}
        syncError={repo.historySyncError}
      />

      <CommentProposalsCard
        location={location}
        proposals={review.proposals}
        names={names}
        sources={{
          investigationId: investigation.latestCompletedId,
          missingInformationRunId:
            shown && shown.missingInformation && shown.missingInformation.length > 0
              ? shown.id
              : null,
        }}
        publishingConfigured={isCommentPublishingConfigured()}
        now={now}
      />

      <ReanalysisCard
        location={location}
        requests={review.reanalysis}
        names={names}
        triageConfigured={isTriageConfigured()}
        investigationConfigured={isInvestigationConfigured()}
        active={{ triage: state.active, investigation: investigation.active }}
      />

      <ReviewActivityCard activity={review.activity} />

      {shown ? (
        <p className="text-xs text-muted-foreground">
          Run {shown.id} · pipeline {shown.pipelineVersion} · classification{" "}
          {shown.classificationModel ?? "–"} ({shown.classificationPromptVersion ?? "–"})
          · duplicates {shown.duplicateModel ?? "not needed"}
          {shown.duplicatePromptVersion ? ` (${shown.duplicatePromptVersion})` : ""} ·
          embeddings {shown.embeddingModel ?? "–"} · {shown.aiCalls} model requests,{" "}
          {shown.aiCacheHits} cached
        </p>
      ) : null}
    </div>
  );
}
