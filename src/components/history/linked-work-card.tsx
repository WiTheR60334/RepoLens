import "server-only";

import { ExternalLinkIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  LINK_ORIGIN_LABELS,
  LINK_RELATION_LABELS,
  PULL_STATE_LABELS,
  reopenSummary,
} from "@/lib/history-display";
import { formatTimestamp } from "@/lib/review-display";
import type { IssueHistoryView } from "@/server/history/queries";

const MAX_FILES_SHOWN = 12;

/**
 * Commits and pull requests linked to the issue, from the history sync.
 * GitHub-stated links (events) and links read in a pull request's text are
 * labelled differently; every item links to its source on GitHub.
 */
export function LinkedWorkCard({
  history,
  syncedAt,
  syncError,
}: {
  history: IssueHistoryView;
  syncedAt: Date | null;
  syncError: string | null;
}) {
  const summary = reopenSummary(history.events);
  return (
    <Card id="linked-work" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Linked commits and pull requests</CardTitle>
        <CardDescription>
          From GitHub&apos;s issue events and pull request descriptions, read by the issue
          sync
          {syncedAt ? ` (last complete read ${formatTimestamp(syncedAt)})` : ""}. Links
          are facts about history, not evidence that a change fixed the problem.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {syncError ? (
          <p className="text-xs text-muted-foreground">
            The last history read stopped early: {syncError}
          </p>
        ) : null}
        {summary ? <p className="text-sm">{summary}</p> : null}
        {history.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {syncedAt
              ? "No commit or pull request is linked to this issue."
              : "History has not been read yet. It is read after the next issue sync."}
          </p>
        ) : (
          <ul className="flex flex-col gap-4">
            {history.items.map((item) => (
              <li key={`${item.kind}:${item.ref}`} className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium break-all hover:underline"
                  >
                    {item.kind === "commit"
                      ? `Commit ${item.ref.slice(0, 12)}`
                      : `Pull request #${item.ref}`}
                    <ExternalLinkIcon className="size-3.5" aria-hidden />
                  </a>
                  {item.state ? (
                    <Badge variant="outline" className="font-normal">
                      {PULL_STATE_LABELS[item.state]}
                    </Badge>
                  ) : null}
                  {item.relations.map((relation) => (
                    <Badge
                      key={`${relation.relation}:${relation.origin}`}
                      variant={relation.origin === "github" ? "secondary" : "outline"}
                      className="font-normal"
                      title={LINK_ORIGIN_LABELS[relation.origin]}
                    >
                      {LINK_RELATION_LABELS[relation.relation]} ·{" "}
                      {LINK_ORIGIN_LABELS[relation.origin]}
                    </Badge>
                  ))}
                </div>
                {item.title ? <p className="text-sm break-words">{item.title}</p> : null}
                <p className="text-xs text-muted-foreground">
                  {[
                    item.author ? `by ${item.author}` : null,
                    item.occurredAt ? formatTimestamp(item.occurredAt) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {item.files && item.files.length > 0 ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      {item.fileCount ?? item.files.length} changed{" "}
                      {(item.fileCount ?? item.files.length) === 1 ? "file" : "files"}
                    </summary>
                    <ul className="mt-1 flex flex-col gap-0.5 pl-4 font-mono">
                      {item.files.slice(0, MAX_FILES_SHOWN).map((path) => (
                        <li key={path} className="break-all">
                          {item.fileUrlBase ? (
                            <a
                              href={`${item.fileUrlBase}${path}`}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:underline"
                            >
                              {path}
                            </a>
                          ) : (
                            <a
                              href={`${item.url}/files`}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:underline"
                            >
                              {path}
                            </a>
                          )}
                        </li>
                      ))}
                      {item.files.length > MAX_FILES_SHOWN ? (
                        <li className="font-sans text-muted-foreground">
                          and {item.files.length - MAX_FILES_SHOWN} more
                        </li>
                      ) : null}
                    </ul>
                  </details>
                ) : item.detailsError ? (
                  <p className="text-xs text-muted-foreground">
                    Changed files could not be read ({item.detailsError}).
                  </p>
                ) : item.files === null ? (
                  <p className="text-xs text-muted-foreground">
                    Changed files are read by a later sync.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
