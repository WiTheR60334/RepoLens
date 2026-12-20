import "server-only";

import { ExternalLinkIcon, SearchCodeIcon, ShieldAlertIcon } from "lucide-react";

import { AutoRefresh } from "@/components/repos/auto-refresh";
import { NoticeBanner } from "@/components/repos/notice-banner";
import { FeedbackForm } from "@/components/review/feedback-form";
import type { IssueLocation } from "@/components/review/issue-fields";
import { ToneBadge } from "@/components/triage/triage-badges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  CHANGE_RELATIONSHIP_LABELS,
  CONFIDENCE_DISPLAY,
  describeInvestigation,
  EVIDENCE_KIND_LABELS,
  evidenceAnchor,
  investigationNotice,
  ISSUE_RELATIONSHIP_LABELS,
  FACT_BASIS_SECTIONS,
  hypothesisStatus,
  LIKELIHOOD_LABELS,
  semanticCodeLabel,
  SUFFICIENCY_DISPLAY,
} from "@/lib/investigation-display";
import { investigateIssue } from "@/server/actions/investigation";
import type { Database } from "@/server/db/client";
import type { AiFeedbackRow, InvestigationEvidenceRow } from "@/server/db/schema";
import { getIssueInvestigations } from "@/server/investigation/queries";

type SearchParams = Record<string, string | string[] | undefined>;

function Cites({ ids }: { ids: readonly string[] }) {
  if (ids.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1 align-middle">
      {ids.map((id) => (
        <a
          key={id}
          href={`#${evidenceAnchor(id)}`}
          className="rounded border px-1 font-mono text-[11px] text-muted-foreground hover:text-foreground"
        >
          {id}
        </a>
      ))}
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </div>
  );
}

function EvidenceList({ evidence }: { evidence: InvestigationEvidenceRow[] }) {
  return (
    <ul className="divide-y rounded-lg border">
      {evidence.map((item) => (
        <li
          key={item.id}
          id={evidenceAnchor(item.evidenceKey)}
          className="flex flex-col gap-1 px-3 py-2 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{item.evidenceKey}</span>
            <Badge variant="outline" className="font-normal">
              {EVIDENCE_KIND_LABELS[item.kind] ?? item.kind}
            </Badge>
            {item.cited ? <ToneBadge tone="positive">Cited</ToneBadge> : null}
            {item.injectionFlags.length > 0 ? (
              <ToneBadge tone="warning">
                <ShieldAlertIcon aria-hidden className="size-3" />
                Contains AI-directed text (ignored)
              </ToneBadge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1 break-words">
            {item.url ? (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
              >
                {item.title}
                <ExternalLinkIcon aria-hidden className="size-3" />
              </a>
            ) : (
              item.title
            )}
          </div>
          {item.signals.reasons.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Found by: {item.signals.reasons.join(" · ")}
            </p>
          ) : null}
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Show what the model saw
            </summary>
            <pre className="mt-1 max-h-80 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
              {item.excerpt}
            </pre>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** The investigation card on an issue page: start button, report, evidence and history. */
export async function InvestigationPanel({
  db,
  repositoryId,
  issue,
  configured,
  query,
  review,
}: {
  db: Database;
  repositoryId: number;
  issue: { id: number; number: number };
  configured: boolean;
  query: SearchParams;
  /** Stage 7: the accuracy review form under the report. */
  review?: {
    location: IssueLocation;
    userId: string;
    feedback: readonly AiFeedbackRow[];
    names: Record<string, string>;
  };
}) {
  const selected =
    typeof query.investigation_id === "string" ? Number(query.investigation_id) : null;
  const view = await getIssueInvestigations(
    db,
    issue.id,
    Number.isSafeInteger(selected) ? selected : null,
  );
  const state = describeInvestigation(view.latest);
  const notice = investigationNotice(query.investigation);
  const shown = view.shown;
  const report = shown?.report ?? null;
  const validation = shown?.validation ?? null;
  const sufficiency = report
    ? SUFFICIENCY_DISPLAY[report.evidenceSufficiency]
    : undefined;
  const confidence = report ? CONFIDENCE_DISPLAY[report.confidence] : undefined;
  const fileUrl = (evidenceId: string) =>
    view.evidence.find((item) => item.evidenceKey === evidenceId)?.url ?? null;

  return (
    <>
      {notice ? <NoticeBanner notice={notice} /> : null}
      {state.active ? <AutoRefresh /> : null}
      <Card id="investigation" className="scroll-mt-28">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Investigation
            <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
            {sufficiency ? (
              <ToneBadge tone={sufficiency.tone}>{sufficiency.label}</ToneBadge>
            ) : null}
            {confidence ? (
              <ToneBadge tone={confidence.tone}>{confidence.label}</ToneBadge>
            ) : null}
          </CardTitle>
          <CardDescription>
            RepoLens gathers the issue, its comments, related issues, source code, commits
            and pull requests, asks Gemini for a report, and checks every citation against
            that evidence before showing it. Hypotheses are possibilities to verify, not
            findings. Nothing is changed on GitHub or in the code.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <form action={investigateIssue} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="repositoryId" value={repositoryId} />
            <input type="hidden" name="number" value={issue.number} />
            <Button
              type="submit"
              size="sm"
              variant={view.latest ? "outline" : "default"}
              disabled={state.active || !configured}
            >
              <SearchCodeIcon data-icon="inline-start" aria-hidden />
              {view.latest ? "Investigate again" : "Investigate"}
            </Button>
            {!configured ? (
              <span className="text-xs text-muted-foreground">
                Needs GEMINI_API_KEY on this deployment.
              </span>
            ) : null}
          </form>

          {report && shown ? (
            <>
              <Section title="Problem summary">
                <p className="text-sm">{report.problemSummary}</p>
                {report.sufficiencyNote ? (
                  <p className="text-xs text-muted-foreground">
                    {report.sufficiencyNote}
                  </p>
                ) : null}
              </Section>

              {report.evidenceSufficiency === "insufficient" ? (
                <p className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-foreground">
                  The evidence is not enough to explain this issue. Treat anything below
                  as a starting point, and see the next steps for what would help.
                </p>
              ) : null}

              {FACT_BASIS_SECTIONS.map(({ basis, title }) => {
                // Reports from citations-v1 have no basis: shown as before.
                const facts = report.facts.filter(
                  (fact) => (fact.basis ?? "repository") === basis,
                );
                if (facts.length === 0) return null;
                return (
                  <Section
                    key={basis}
                    title={
                      report.facts.some((fact) => fact.basis)
                        ? title
                        : "Established from the evidence"
                    }
                  >
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                      {facts.map((fact, i) => (
                        <li key={i}>
                          {fact.statement} <Cites ids={fact.evidenceIds} />
                        </li>
                      ))}
                    </ul>
                  </Section>
                );
              })}

              {report.components.length > 0 ? (
                <Section title="Relevant components">
                  <ul className="flex flex-col gap-1 text-sm">
                    {report.components.map((component, i) => (
                      <li key={i}>
                        <span className="font-medium">{component.name}</span>
                        {component.notFoundInRepository ? (
                          <>
                            {" "}
                            <ToneBadge tone="warning">
                              Not found in the indexed repository
                            </ToneBadge>
                          </>
                        ) : component.basis === "issue_report" ? (
                          <>
                            {" "}
                            <Badge variant="outline" className="font-normal">
                              Named in the issue
                            </Badge>
                          </>
                        ) : null}
                        {component.reason ? ` — ${component.reason}` : ""}{" "}
                        <Cites ids={component.evidenceIds} />
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              <Section title="Root-cause hypotheses (not confirmed)">
                {report.hypotheses.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No hypothesis could be supported by the evidence.
                  </p>
                ) : (
                  <ol className="flex flex-col gap-3">
                    {report.hypotheses.map((hypothesis, i) => (
                      <li key={i} className="flex flex-col gap-1 rounded-lg border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {i + 1}. {hypothesis.title}
                          </span>
                          <Badge variant="outline" className="font-normal">
                            {LIKELIHOOD_LABELS[hypothesis.likelihood]}
                          </Badge>
                          {(() => {
                            const status = hypothesisStatus(hypothesis);
                            return status ? (
                              <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
                            ) : null;
                          })()}
                        </div>
                        <p className="text-sm">{hypothesis.explanation}</p>
                        {hypothesis.supportingEvidenceIds.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Supported by <Cites ids={hypothesis.supportingEvidenceIds} />
                          </p>
                        ) : null}
                        {hypothesis.contradictingEvidenceIds.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Argues against{" "}
                            <Cites ids={hypothesis.contradictingEvidenceIds} />
                          </p>
                        ) : null}
                        {hypothesis.verification ? (
                          <p className="text-xs">
                            How to check: {hypothesis.verification}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </Section>

              {report.relevantFiles.length > 0 ? (
                <Section title="Relevant files and lines">
                  <ul className="flex flex-col gap-1 text-sm">
                    {report.relevantFiles.map((file, i) => {
                      const base = fileUrl(file.evidenceId)?.replace(/#L\d+-L\d+$/, "");
                      const label = `${file.path}:${file.startLine}-${file.endLine}`;
                      return (
                        <li key={i} className="break-words">
                          {base ? (
                            <a
                              href={`${base}#L${file.startLine}-L${file.endLine}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-mono text-xs hover:underline"
                            >
                              {label}
                            </a>
                          ) : (
                            <span className="font-mono text-xs">{label}</span>
                          )}
                          {file.reason ? ` — ${file.reason}` : ""}{" "}
                          <Cites ids={[file.evidenceId]} />
                        </li>
                      );
                    })}
                  </ul>
                </Section>
              ) : null}

              {report.relatedIssues.length > 0 ? (
                <Section title="Related historical issues">
                  <ul className="flex flex-col gap-1 text-sm">
                    {report.relatedIssues.map((entry, i) => (
                      <li key={i}>
                        <Badge variant="outline" className="mr-1 font-normal">
                          {ISSUE_RELATIONSHIP_LABELS[entry.relationship]}
                        </Badge>
                        #{entry.number} {entry.explanation}{" "}
                        <Cites ids={[entry.evidenceId]} />
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              {report.relatedChanges.length > 0 ? (
                <Section title="Related commits and pull requests">
                  <ul className="flex flex-col gap-1 text-sm">
                    {report.relatedChanges.map((entry, i) => (
                      <li key={i}>
                        <Badge variant="outline" className="mr-1 font-normal">
                          {CHANGE_RELATIONSHIP_LABELS[entry.relationship]}
                        </Badge>
                        <span className="font-mono text-xs">
                          {entry.kind === "commit"
                            ? entry.ref.slice(0, 12)
                            : `#${entry.ref}`}
                        </span>{" "}
                        {entry.explanation} <Cites ids={[entry.evidenceId]} />
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              {report.nextSteps.length > 0 ? (
                <Section title="Suggested next debugging steps">
                  <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
                    {report.nextSteps.map((step, i) => (
                      <li key={i}>
                        {step.step}
                        {step.rationale ? (
                          <span className="text-muted-foreground"> {step.rationale}</span>
                        ) : null}{" "}
                        <Cites ids={step.evidenceIds} />
                      </li>
                    ))}
                  </ol>
                </Section>
              ) : null}

              <Section title="Confidence and limitations">
                <p className="text-sm">
                  Confidence {report.confidence}
                  {report.modelConfidence !== report.confidence
                    ? ` (the model said ${report.modelConfidence}; lowered by RepoLens for the evidence and citation checks)`
                    : ""}
                  .
                </p>
                {report.limitations.length > 0 ? (
                  <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
                    {report.limitations.map((limitation, i) => (
                      <li key={i}>{limitation}</li>
                    ))}
                  </ul>
                ) : null}
              </Section>

              {validation ? (
                <Section title="Citation check">
                  <p className="text-sm">
                    {validation.checked} citation{validation.checked === 1 ? "" : "s"} and
                    references checked against the evidence; {validation.removed} removed
                    or marked as unverified.
                    {validation.narrowed
                      ? ` ${validation.narrowed} cited a narrower line range inside an excerpt that was shown.`
                      : ""}
                  </p>
                  {validation.issues.length > 0 ? (
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">
                        What was removed
                      </summary>
                      <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
                        {validation.issues.map((issue, i) => (
                          <li key={i}>
                            {issue.location}: {issue.kind.replaceAll("_", " ")} (
                            {issue.detail})
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </Section>
              ) : null}

              {review ? (
                <FeedbackForm
                  location={review.location}
                  target="investigation"
                  targetId={shown.id}
                  feedback={review.feedback.filter((f) => f.investigationId === shown.id)}
                  userId={review.userId}
                  names={review.names}
                />
              ) : null}

              <Section title={`Evidence (${view.evidence.length})`}>
                <EvidenceList evidence={view.evidence} />
              </Section>

              <p className="text-xs text-muted-foreground">
                Investigation {shown.id} · {shown.pipelineVersion} · model{" "}
                {shown.model ?? "not called"}
                {shown.promptVersion ? ` (${shown.promptVersion})` : ""} · embeddings{" "}
                {shown.embeddingModel ?? "–"} · retrieval {shown.retrievalVersion ?? "–"}{" "}
                · validator {shown.validatorVersion ?? "–"} · code at{" "}
                {shown.retrievalStats?.codeCommitSha?.slice(0, 12) ?? "not indexed"} ·{" "}
                {semanticCodeLabel(shown.retrievalStats?.semanticCode)} · {shown.aiCalls}{" "}
                model requests, {shown.aiCacheHits} cached
              </p>
            </>
          ) : null}

          {view.history.length > 1 ? (
            <Section title="History">
              <ul className="flex flex-col gap-1 text-xs">
                {view.history.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-2">
                    {item.status === "completed" ? (
                      <a
                        href={`?investigation_id=${item.id}`}
                        className={
                          item.id === shown?.id
                            ? "font-medium"
                            : "text-muted-foreground hover:underline"
                        }
                      >
                        #{item.id} ·{" "}
                        {item.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                      </a>
                    ) : (
                      <span className="text-muted-foreground">
                        #{item.id} ·{" "}
                        {item.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      {item.status}
                      {item.model ? ` · ${item.model}` : ""}
                      {item.promptVersion ? ` (${item.promptVersion})` : ""}
                      {item.confidence ? ` · confidence ${item.confidence}` : ""}
                      {item.evidenceSufficiency
                        ? ` · evidence ${item.evidenceSufficiency}`
                        : ""}
                      {item.errorCode ? ` · ${item.errorCode}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
