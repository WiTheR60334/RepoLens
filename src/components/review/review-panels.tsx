import "server-only";

import { HistoryIcon } from "lucide-react";

import { PendingButton } from "@/components/review/pending-button";
import {
  fieldClass,
  IssueFields,
  type IssueLocation,
} from "@/components/review/issue-fields";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  describeActivity,
  formatTimestamp,
  REANALYSIS_REASON_LABELS,
  RUN_STATUS_LABELS,
} from "@/lib/review-display";
import { requestReanalysisAction } from "@/server/actions/review";
import type { ActivityItem, ReanalysisView } from "@/server/review/queries";

function ReanalysisForm({
  location,
  target,
  disabled,
}: {
  location: IssueLocation;
  target: "triage" | "investigation";
  disabled: boolean;
}) {
  return (
    <form
      action={requestReanalysisAction}
      className="flex flex-1 flex-col gap-2 rounded-lg border bg-muted/20 p-3.5"
    >
      <IssueFields location={location} />
      <input type="hidden" name="target" value={target} />
      <h3 className="text-sm font-medium">
        {target === "triage" ? "Triage again" : "Investigate again"}
      </h3>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Why?</span>
        <select name="reason" required defaultValue="" className={fieldClass}>
          <option value="" disabled>
            Choose a reason
          </option>
          {Object.entries(REANALYSIS_REASON_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Note (optional)</span>
        <textarea name="note" rows={2} maxLength={1_000} className={fieldClass} />
      </label>
      <div>
        <PendingButton pendingLabel="Requesting…" disabled={disabled}>
          Request reanalysis
        </PendingButton>
      </div>
    </form>
  );
}

/** Ask for a fresh triage or investigation, and see earlier requests. */
export function ReanalysisCard({
  location,
  requests,
  names,
  triageConfigured,
  investigationConfigured,
  active,
}: {
  location: IssueLocation;
  requests: readonly ReanalysisView[];
  names: Record<string, string>;
  triageConfigured: boolean;
  investigationConfigured: boolean;
  active: { triage: boolean; investigation: boolean };
}) {
  return (
    <Card id="reanalysis" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Request reanalysis</CardTitle>
        <CardDescription>
          Run triage or the investigation again with your reason recorded. Triage asks the
          model again instead of reusing its cached answer. Earlier results stay in the
          history.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <ReanalysisForm
            location={location}
            target="triage"
            disabled={!triageConfigured || active.triage}
          />
          <ReanalysisForm
            location={location}
            target="investigation"
            disabled={!investigationConfigured || active.investigation}
          />
        </div>
        {!triageConfigured || !investigationConfigured ? (
          <p className="text-xs text-muted-foreground">
            Reanalysis needs GEMINI_API_KEY on this deployment.
          </p>
        ) : null}
        {requests.length > 0 ? (
          <ul className="flex flex-col gap-1 text-xs">
            {requests.map((request) => (
              <li key={request.id} className="flex flex-wrap gap-x-2">
                <span className="font-medium">
                  {request.target === "triage" ? "Triage" : "Investigation"}
                </span>
                <span>{REANALYSIS_REASON_LABELS[request.reason] ?? request.reason}</span>
                <span className="text-muted-foreground">
                  by{" "}
                  {request.requestedByUserId
                    ? (names[request.requestedByUserId] ?? "someone")
                    : "someone"}{" "}
                  · {formatTimestamp(request.createdAt)}
                </span>
                <span>
                  ·{" "}
                  {request.runStatus
                    ? (RUN_STATUS_LABELS[request.runStatus] ?? request.runStatus)
                    : "Run no longer available"}
                  {request.outcome === "already_active"
                    ? " (joined a running analysis)"
                    : ""}
                  {request.runErrorCode ? ` (${request.runErrorCode})` : ""}
                </span>
                {request.note ? (
                  <span className="w-full break-words text-muted-foreground">
                    “{request.note}”
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The audit trail of review actions on one issue. */
export function ReviewActivityCard({ activity }: { activity: readonly ActivityItem[] }) {
  return (
    <Card id="activity" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Review activity</CardTitle>
        <CardDescription>
          Every review decision on this issue, from RepoLens&apos;s append-only audit log.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {activity.length === 0 ? (
          <EmptyState compact icon={HistoryIcon} title="No review activity yet" />
        ) : (
          <ol className="flex flex-col gap-1 text-sm">
            {activity.map((item) => (
              <li key={item.id} className="flex flex-wrap gap-x-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatTimestamp(item.createdAt)}
                </span>
                <span>
                  <span className="font-medium">{item.actorName ?? item.actor}</span>{" "}
                  {describeActivity(item)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
