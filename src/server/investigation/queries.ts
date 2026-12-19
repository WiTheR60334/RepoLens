import "server-only";

import { and, asc, desc, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  investigationEvidence,
  investigations,
  type InvestigationEvidenceRow,
  type InvestigationRow,
} from "@/server/db/schema";

/** Read model for the investigation panel on the issue page. */

export type InvestigationHistoryItem = Pick<
  InvestigationRow,
  | "id"
  | "status"
  | "phase"
  | "model"
  | "promptVersion"
  | "confidence"
  | "evidenceSufficiency"
  | "createdAt"
  | "finishedAt"
  | "errorCode"
>;

export type InvestigationView = {
  /** Newest first, including queued, running, failed and cancelled ones. */
  history: InvestigationHistoryItem[];
  /** The newest investigation (may be active). */
  latest: InvestigationRow | null;
  /** The completed investigation being shown: the requested one, or the newest completed. */
  shown: InvestigationRow | null;
  evidence: InvestigationEvidenceRow[];
};

export async function getIssueInvestigations(
  db: Database,
  issueId: number,
  selectedId?: number | null,
): Promise<InvestigationView> {
  const history = await db
    .select({
      id: investigations.id,
      status: investigations.status,
      phase: investigations.phase,
      model: investigations.model,
      promptVersion: investigations.promptVersion,
      confidence: investigations.confidence,
      evidenceSufficiency: investigations.evidenceSufficiency,
      createdAt: investigations.createdAt,
      finishedAt: investigations.finishedAt,
      errorCode: investigations.errorCode,
    })
    .from(investigations)
    .where(eq(investigations.issueId, issueId))
    .orderBy(desc(investigations.id))
    .limit(25);
  const latestId = history[0]?.id;
  const shownId =
    (selectedId && history.some((h) => h.id === selectedId && h.status === "completed")
      ? selectedId
      : history.find((h) => h.status === "completed")?.id) ?? null;
  const [latest] =
    latestId !== undefined
      ? await db.select().from(investigations).where(eq(investigations.id, latestId))
      : [];
  const [shown] =
    shownId !== null
      ? await db
          .select()
          .from(investigations)
          .where(and(eq(investigations.id, shownId), eq(investigations.issueId, issueId)))
      : [];
  const evidence = shown
    ? await db
        .select()
        .from(investigationEvidence)
        .where(eq(investigationEvidence.investigationId, shown.id))
        .orderBy(asc(investigationEvidence.rank))
    : [];
  return { history, latest: latest ?? null, shown: shown ?? null, evidence };
}
