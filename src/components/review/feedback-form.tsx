import "server-only";

import { PendingButton } from "@/components/review/pending-button";
import {
  fieldClass,
  IssueFields,
  type IssueLocation,
} from "@/components/review/issue-fields";
import { ToneBadge } from "@/components/triage/triage-badges";
import {
  CLASSIFICATION_ISSUE_LABELS,
  FEEDBACK_VERDICT_LABELS,
  FEEDBACK_VERDICT_TONES,
  formatTimestamp,
  INVESTIGATION_ISSUE_LABELS,
} from "@/lib/review-display";
import { CATEGORY_LABELS, PRIORITY_LABELS } from "@/lib/triage-display";
import { submitReview } from "@/server/actions/review";
import type { AiFeedbackRow } from "@/server/db/schema";

/**
 * "Review this classification" / "Review this investigation": accuracy
 * verdict, what was wrong, corrections and a note. Shows everyone's reviews
 * of the same result, with who and when.
 */
export function FeedbackForm({
  location,
  target,
  targetId,
  feedback,
  userId,
  names,
}: {
  location: IssueLocation;
  target: "classification" | "investigation";
  targetId: number;
  /** Reviews of this result (by anyone). */
  feedback: readonly AiFeedbackRow[];
  userId: string;
  names: Record<string, string>;
}) {
  const mine = feedback.find((row) => row.userId === userId) ?? null;
  const tags =
    target === "classification"
      ? CLASSIFICATION_ISSUE_LABELS
      : INVESTIGATION_ISSUE_LABELS;
  const anchor =
    target === "classification" ? "classification-review" : "investigation-review";

  const form = (
    <form action={submitReview} className="flex flex-col gap-3">
      <IssueFields location={location} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="targetId" value={targetId} />
      <fieldset className="flex flex-col gap-1">
        <legend className="text-xs font-medium text-muted-foreground">
          How accurate was it?
        </legend>
        <div className="flex flex-wrap gap-3 text-sm">
          {Object.entries(FEEDBACK_VERDICT_LABELS).map(([value, label]) => (
            <label key={value} className="inline-flex items-center gap-1.5">
              <input
                type="radio"
                name="verdict"
                value={value}
                required
                defaultChecked={mine?.verdict === value}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-xs font-medium text-muted-foreground">
          What was wrong? (optional)
        </legend>
        <div className="grid gap-1 text-sm sm:grid-cols-2">
          {Object.entries(tags).map(([value, label]) => (
            <label key={value} className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                name="issues"
                value={value}
                defaultChecked={mine?.issues.includes(value as never) ?? false}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {target === "classification" ? (
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Correct category
            </span>
            <select
              name="correctedCategory"
              defaultValue={mine?.correctedCategory ?? ""}
              className={fieldClass}
            >
              <option value="">Keep</option>
              {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Correct priority
            </span>
            <select
              name="correctedPriority"
              defaultValue={mine?.correctedPriority ?? ""}
              className={fieldClass}
            >
              <option value="">Keep</option>
              {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Note (optional)</span>
        <textarea
          name="note"
          maxLength={1_000}
          rows={2}
          defaultValue={mine?.note ?? ""}
          className={fieldClass}
        />
      </label>
      <div>
        <PendingButton pendingLabel="Saving…">
          {mine ? "Update review" : "Save review"}
        </PendingButton>
      </div>
      <p className="text-xs text-muted-foreground">
        Saved with the model and prompt version for later evaluation. Nothing is changed
        on GitHub.
      </p>
    </form>
  );

  return (
    <div
      id={anchor}
      className="flex scroll-mt-28 flex-col gap-3 rounded-lg border bg-muted/20 p-3.5"
    >
      <h3 className="text-sm font-semibold">
        {target === "classification"
          ? "Review this classification"
          : "Review this investigation"}
      </h3>
      {feedback.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {feedback.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2">
              <ToneBadge tone={FEEDBACK_VERDICT_TONES[row.verdict] ?? "neutral"}>
                {FEEDBACK_VERDICT_LABELS[row.verdict] ?? row.verdict}
              </ToneBadge>
              <span className="text-muted-foreground">
                {row.userId === userId ? "You" : (names[row.userId] ?? "Someone")} ·{" "}
                {formatTimestamp(row.updatedAt)}
              </span>
              {row.correctedCategory ? (
                <span>Category → {CATEGORY_LABELS[row.correctedCategory]}</span>
              ) : null}
              {row.correctedPriority ? (
                <span>Priority → {PRIORITY_LABELS[row.correctedPriority]}</span>
              ) : null}
              {row.issues.map((tag) => (
                <span key={tag} className="text-muted-foreground">
                  {tags[tag] ?? tag}
                </span>
              ))}
              {row.note ? <span className="w-full break-words">“{row.note}”</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Not reviewed yet.</p>
      )}
      {mine ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Change your review
          </summary>
          <div className="mt-2">{form}</div>
        </details>
      ) : (
        form
      )}
    </div>
  );
}
