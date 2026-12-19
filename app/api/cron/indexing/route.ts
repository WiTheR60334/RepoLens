import { timingSafeEqual } from "node:crypto";

import { connection } from "next/server";

import { getDb } from "@/server/db/client";
import { getServerEnv } from "@/server/env";
import { resumeStalledInvestigations } from "@/server/investigation/dispatch";
import { runIndexingCatchUp } from "@/server/indexing/catch-up";
import { dispatchIndexRuns } from "@/server/indexing/dispatch";
import { logger } from "@/server/shared/logger";
import { runTriageCatchUp } from "@/server/triage/catch-up";
import { dispatchIssueSync, dispatchTriageRuns } from "@/server/triage/dispatch";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * GET /api/cron/indexing: daily catch-up, called by Vercel Cron with
 * `Authorization: Bearer $CRON_SECRET`. Resumes stalled index runs and
 * queues runs for tracked repositories that are behind; resumes stalled
 * triage runs and starts an incremental issue sync per tracked repository;
 * resumes stalled investigations.
 */
export async function GET(request: Request) {
  // Always run at request time; never prerendered or cached.
  await connection();
  const secret = getServerEnv().CRON_SECRET;
  if (secret === undefined) {
    return Response.json({ ok: false, result: "not_configured" }, { status: 503 });
  }
  if (!authorized(request.headers.get("authorization"), secret)) {
    return Response.json({ ok: false, result: "unauthorized" }, { status: 401 });
  }
  const db = getDb();
  const result = await runIndexingCatchUp(db, (ids) => dispatchIndexRuns(db, ids));
  logger.info("indexing.catch_up", result);
  const triage = await runTriageCatchUp(db, {
    dispatchRuns: (ids) => dispatchTriageRuns(db, ids),
    dispatchSync: (repositoryId) => dispatchIssueSync(db, repositoryId),
  });
  logger.info("triage.catch_up", triage);
  const investigations = await resumeStalledInvestigations(db);
  logger.info("investigation.catch_up", { resumed: investigations });
  return Response.json(
    { ok: true, ...result, triage, investigations: { resumed: investigations } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
