import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveInsightsScope } from "@/lib/insights/scope";
import * as schema from "@/server/db/schema";
import {
  aiCalls,
  duplicateReviews,
  duplicateSuggestions,
  githubInstallations,
  investigations,
  issues,
  issueTriageRuns,
  repositories,
  userInstallations,
  users,
  webhookDeliveries,
  type InvestigationReport,
} from "@/server/db/schema";
import { listRepositoriesForUser } from "@/server/github-app/installations";
import { getInsights } from "@/server/insights/queries";

/*
 * Stage 6: the Insights metrics read from a real Postgres with every
 * migration applied. Two repositories the user manages (A and B) and one in
 * an installation the user is not linked to (C) hold different data, so the
 * tests prove each number comes from stored rows of the chosen repositories
 * only.
 */

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set.");

const pool = new Pool({ connectionString: url, max: 8 });
const db = drizzle({ client: pool, schema });

const NOW = new Date("2026-12-20T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

let repoA: number;
let repoB: number;
let repoC: number;
const USER = "user-insights";
let githubIssueId = 50_000;

async function insertRepo(installationId: number, githubRepoId: number, name: string) {
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId,
      installationId,
      ownerLogin: "acme",
      name,
      fullName: `acme/${name}`,
      visibility: "public",
      htmlUrl: `https://github.com/acme/${name}`,
      selectedAt: daysAgo(30),
    })
    .returning();
  return repo!.id;
}

async function insertIssue(
  repositoryId: number,
  number: number,
  values: { state?: "open" | "closed"; createdDaysAgo: number; closedDaysAgo?: number },
) {
  const [row] = await db
    .insert(issues)
    .values({
      repositoryId,
      githubIssueId: githubIssueId++,
      number,
      title: `Issue ${number} of ${repositoryId}`,
      state: values.state ?? "open",
      htmlUrl: `https://github.com/acme/r/issues/${number}`,
      contentSha256: `sha-${repositoryId}-${number}`,
      githubCreatedAt: daysAgo(values.createdDaysAgo),
      githubUpdatedAt: daysAgo(values.createdDaysAgo),
      closedAt: values.closedDaysAgo === undefined ? null : daysAgo(values.closedDaysAgo),
    })
    .returning();
  return row!;
}

async function insertRun(
  repositoryId: number,
  issueId: number,
  values: Partial<typeof issueTriageRuns.$inferInsert>,
) {
  const [run] = await db
    .insert(issueTriageRuns)
    .values({
      repositoryId,
      issueId,
      trigger: "opened",
      pipelineVersion: "test",
      inputSha256: "x",
      status: "completed",
      phase: "done",
      ...values,
    })
    .returning();
  return run!;
}

function report(paths: string[]): InvestigationReport {
  return {
    problemSummary: "s",
    evidenceSufficiency: "sufficient",
    sufficiencyNote: "",
    components: [],
    facts: [],
    hypotheses: [],
    relevantFiles: paths.map((path, i) => ({
      evidenceId: `FILE-${path}#L1-L10`,
      path,
      startLine: 1,
      endLine: 10 + i,
      reason: "r",
    })),
    relatedIssues: [],
    relatedChanges: [],
    nextSteps: [],
    confidence: "medium",
    modelConfidence: "medium",
    limitations: [],
  };
}

beforeAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });

  await db.insert(users).values({ id: USER, name: "Insights", email: "i@example.com" });
  const [mine] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 1,
      accountId: 1,
      accountLogin: "acme",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  const [other] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 2,
      accountId: 2,
      accountLogin: "someone-else",
      accountType: "User",
      repositorySelection: "selected",
    })
    .returning();
  await db.insert(userInstallations).values({ userId: USER, installationId: mine!.id });
  repoA = await insertRepo(mine!.id, 101, "alpha");
  repoB = await insertRepo(mine!.id, 102, "beta");
  repoC = await insertRepo(other!.id, 103, "gamma");

  // Repository A: five issues.
  const a1 = await insertIssue(repoA, 1, {
    state: "closed",
    createdDaysAgo: 40,
    closedDaysAgo: 30,
  });
  const a2 = await insertIssue(repoA, 2, { createdDaysAgo: 10 });
  const a3 = await insertIssue(repoA, 3, { createdDaysAgo: 9 });
  const a4 = await insertIssue(repoA, 4, { createdDaysAgo: 2 });
  const a5 = await insertIssue(repoA, 5, { createdDaysAgo: 0.5 });

  await insertRun(repoA, a1.id, {
    category: "bug",
    components: ["CORS config"],
    duplicateStatus: "no_duplicates",
  });
  // #2: an older completed run, then the latest completed one, then a
  // failed run. Only the latest completed run counts.
  await insertRun(repoA, a2.id, { category: "question", components: ["old"] });
  const run2 = await insertRun(repoA, a2.id, {
    category: "bug",
    components: ["cors  CONFIG"],
    errorMessages: ["Access-Control-Allow-Origin missing"],
    duplicateStatus: "possibly_related",
  });
  await insertRun(repoA, a2.id, { status: "failed", category: "documentation" });
  const run3 = await insertRun(repoA, a3.id, {
    category: "bug",
    errorMessages: ["Access-Control-Allow-Origin missing"],
    duplicateStatus: "likely_duplicate",
  });
  const run4 = await insertRun(repoA, a4.id, {
    category: "documentation",
    duplicateStatus: "insufficient_evidence",
  });
  // #5 has a run still in progress: not triaged.
  await insertRun(repoA, a5.id, { status: "running", phase: "classifying" });

  const suggestion = (
    triageRunId: number,
    issueId: number,
    candidateIssueId: number,
    verdict: "duplicate" | "related" | "not_related",
    rank = 1,
  ) => ({
    triageRunId,
    issueId,
    candidateIssueId,
    rank,
    verdict,
    confidence: "high" as const,
    explanation: "e",
    retrieval: {
      vectorSimilarity: 0.9,
      vectorRank: 1,
      keywordRank: 1,
      keywordScore: 1,
      errorMessageMatch: false,
      sharedLabels: [],
      sharedComponents: [],
      fusedScore: 1,
    },
  });
  const [s32] = await db
    .insert(duplicateSuggestions)
    .values([
      suggestion(run3.id, a3.id, a2.id, "duplicate"),
      suggestion(run3.id, a3.id, a1.id, "related", 2),
      suggestion(run2.id, a2.id, a1.id, "related"),
      suggestion(run4.id, a4.id, a2.id, "duplicate"),
    ])
    .returning();
  await db.insert(duplicateReviews).values([
    {
      repositoryId: repoA,
      issueId: a3.id,
      candidateIssueId: a2.id,
      decision: "confirmed",
      suggestionId: s32!.id,
      reviewedByUserId: USER,
    },
  ]);
  // #4 → #2 was called a duplicate and was rejected by a person.
  const [s42] = await db
    .select()
    .from(duplicateSuggestions)
    .where(eq(duplicateSuggestions.issueId, a4.id));
  await db.insert(duplicateReviews).values({
    repositoryId: repoA,
    issueId: a4.id,
    candidateIssueId: a2.id,
    decision: "rejected",
    suggestionId: s42!.id,
    reviewedByUserId: USER,
  });

  // Reopens: #2 twice and #3 once in A; one skipped delivery; one for C.
  const delivery = (
    id: string,
    githubRepoId: number,
    number: number,
    receivedAt: Date,
    status: "processed" | "skipped" = "processed",
    action = "reopened",
  ) => ({
    deliveryId: id,
    eventName: "issues",
    action,
    githubRepoId,
    payloadSha256: id,
    payload: { action, issue: { number } },
    status,
    receivedAt,
  });
  await db
    .insert(webhookDeliveries)
    .values([
      delivery("d1", 101, 2, daysAgo(8)),
      delivery("d2", 101, 2, daysAgo(1)),
      delivery("d3", 101, 3, daysAgo(1)),
      delivery("d4", 101, 4, daysAgo(1), "skipped"),
      delivery("d5", 101, 4, daysAgo(1), "processed", "opened"),
      delivery("d6", 103, 1, daysAgo(1)),
    ]);

  // Investigations of A.
  await db.insert(investigations).values([
    {
      repositoryId: repoA,
      issueId: a2.id,
      trigger: "manual",
      pipelineVersion: "t",
      inputSha256: "x",
      status: "completed",
      phase: "done",
      createdAt: daysAgo(3),
      startedAt: daysAgo(3),
      finishedAt: new Date(daysAgo(3).getTime() + 8_000),
      evidenceSufficiency: "partial",
      confidence: "low",
      report: report(["api/cors/config.ts"]),
      validation: { validatorVersion: "v", checked: 8, valid: 6, removed: 2, issues: [] },
    },
    {
      repositoryId: repoA,
      issueId: a3.id,
      trigger: "manual",
      pipelineVersion: "t",
      inputSha256: "x",
      status: "completed",
      phase: "done",
      createdAt: daysAgo(1),
      startedAt: daysAgo(1),
      finishedAt: new Date(daysAgo(1).getTime() + 12_000),
      evidenceSufficiency: "sufficient",
      confidence: "high",
      report: report(["api/cors/server.ts", "README.md"]),
      validation: { validatorVersion: "v", checked: 4, valid: 4, removed: 0, issues: [] },
    },
    {
      repositoryId: repoA,
      issueId: a4.id,
      trigger: "manual",
      pipelineVersion: "t",
      inputSha256: "x",
      status: "failed",
      phase: "analyzing",
      createdAt: daysAgo(1),
      errorCode: "auth",
    },
  ]);

  const call = (
    repositoryId: number | null,
    purpose: "classify" | "investigate",
    status: "ok" | "cached" | "error",
    latencyMs: number | null,
  ) => ({
    purpose,
    provider: "gemini",
    model: "m",
    inputSha256: "x",
    status,
    inputTokens: status === "ok" ? 100 : null,
    outputTokens: status === "ok" ? 10 : null,
    latencyMs,
    repositoryId,
  });
  await db
    .insert(aiCalls)
    .values([
      call(repoA, "classify", "ok", 1000),
      call(repoA, "classify", "ok", 3000),
      call(repoA, "classify", "cached", null),
      call(repoA, "investigate", "error", 500),
      call(repoB, "classify", "ok", 9999),
      call(null, "classify", "ok", 9999),
    ]);

  // Repository B: one closed documentation issue.
  const b1 = await insertIssue(repoB, 1, {
    state: "closed",
    createdDaysAgo: 5,
    closedDaysAgo: 4,
  });
  await insertRun(repoB, b1.id, {
    category: "documentation",
    components: ["CORS config"],
  });

  // Repository C (not the user's): lots of open bugs.
  for (let n = 1; n <= 4; n++) {
    const c = await insertIssue(repoC, n, { createdDaysAgo: 1 });
    await insertRun(repoC, c.id, { category: "bug" });
  }
});

afterAll(async () => {
  await pool.end();
});

describe("repository scope", () => {
  it("offers only tracked repositories the user manages", async () => {
    const repos = await listRepositoriesForUser(db, USER);
    const scope = resolveInsightsScope(repos, undefined);
    expect(scope.kind === "all" && scope.repositoryIds.sort()).toEqual(
      [repoA, repoB].sort(),
    );
    expect(resolveInsightsScope(repos, String(repoC)).kind).toBe("unavailable");
    expect(resolveInsightsScope(repos, String(repoB))).toMatchObject({
      kind: "repository",
      repositoryIds: [repoB],
    });
  });
});

describe("getInsights for one repository", () => {
  it("counts issues and categories from the latest completed triage", async () => {
    const s = await getInsights(db, [repoA], NOW);
    expect(s.totals).toEqual({ total: 5, open: 4, closed: 1, triaged: 4, untriaged: 1 });
    expect(Object.fromEntries(s.categories.map((c) => [c.category, c.total]))).toEqual({
      bug: 3,
      feature_request: 0,
      documentation: 1,
      question: 0,
      other: 0,
    });
  });

  it("clusters confirmed and unrejected duplicates only", async () => {
    const s = await getInsights(db, [repoA], NOW);
    expect(s.clusters).toHaveLength(1);
    expect(s.clusters[0]!.issues.map((i) => i.number)).toEqual([2, 3]);
    expect(s.clusters[0]).toMatchObject({ confirmed: true, confirmedLinks: 1 });
  });

  it("measures age, weekly trends and reopens", async () => {
    const s = await getInsights(db, [repoA], NOW);
    expect(Object.fromEntries(s.age.buckets.map((b) => [b.key, b.count]))).toMatchObject({
      lt1d: 1,
      "1to7d": 1,
      "7to30d": 2,
    });
    expect(s.age.medianDaysToClose).toBe(10);
    expect(s.reopens.reopenEvents).toBe(3);
    expect(s.reopens.reopenedIssues).toBe(2);
    // #1 closed; #2 and #3 were closed before they were reopened.
    expect(s.reopens.everClosedIssues).toBe(3);
    expect(s.reopens.mostReopened[0]).toMatchObject({ number: 2, reopens: 2 });
    const last = s.reopens.weeks[s.reopens.weeks.length - 1]!;
    expect(last).toEqual({ weekStart: "2026-12-14", opened: 2, closed: 0, reopened: 2 });
  });

  it("finds affected areas and recurring patterns", async () => {
    const s = await getInsights(db, [repoA], NOW);
    expect(s.codeAreas.map((a) => [a.label, a.issues])).toEqual([
      ["api/cors", 2],
      ["/", 1],
    ]);
    expect(s.components.map((c) => [c.label, c.issues])).toEqual([["CORS config", 2]]);
    expect(
      s.patterns.map((p) => [p.kind, p.label, p.issues, p.recurredAfterClose]),
    ).toEqual([
      // Same size: a pattern that came back after a close ranks first.
      ["component", "CORS config", 2, true],
      ["error_message", "Access-Control-Allow-Origin missing", 2, false],
      ["code_area", "api/cors", 2, false],
    ]);
  });

  it("summarises investigations, feedback and model calls", async () => {
    const s = await getInsights(db, [repoA], NOW);
    expect(s.investigations).toMatchObject({
      total: 3,
      issuesInvestigated: 2,
      medianDurationSeconds: 10,
      sufficiency: { sufficient: 1, partial: 1, insufficient: 0 },
    });
    expect(s.investigations.byStatus.failed).toBe(1);
    expect(s.feedback).toMatchObject({
      reviews: 2,
      confirmed: 1,
      rejected: 1,
      scored: 2,
      agreed: 1,
      agreementRate: 0.5,
      duplicatePrecision: 0.5,
      // #3 → #1 and #2 → #1 are "related" with no decision.
      awaitingReview: 2,
    });
    expect(s.ai).toMatchObject({
      calls: 4,
      ok: 2,
      cached: 1,
      errors: 1,
      inputTokens: 200,
      outputTokens: 20,
      avgLatencyMs: 2000,
      citationsChecked: 12,
      citationsRemoved: 2,
      triageInsufficientRate: 0.25,
    });
  });
});

describe("repository filtering", () => {
  it("repository B sees only its own rows", async () => {
    const s = await getInsights(db, [repoB], NOW);
    expect(s.totals).toEqual({ total: 1, open: 0, closed: 1, triaged: 1, untriaged: 0 });
    expect(s.clusters).toEqual([]);
    expect(s.reopens.reopenEvents).toBe(0);
    expect(s.investigations.total).toBe(0);
    expect(s.feedback.reviews).toBe(0);
    expect(s.ai.calls).toBe(1);
    // "CORS config" appears once in B: not a recurring pattern there.
    expect(s.patterns).toEqual([]);
  });

  it("all repositories combine A and B but never C", async () => {
    const s = await getInsights(db, [repoA, repoB], NOW);
    expect(s.totals.total).toBe(6);
    expect(s.categories.find((c) => c.category === "bug")!.total).toBe(3);
    expect(s.reopens.reopenEvents).toBe(3);
    expect(s.ai.calls).toBe(5);
    const cors = s.patterns.find((p) => p.label === "CORS config")!;
    expect(cors.issueRefs).toEqual([
      { repositoryId: repoA, number: 1 },
      { repositoryId: repoA, number: 2 },
      { repositoryId: repoB, number: 1 },
    ]);
  });

  it("an empty scope reads nothing", async () => {
    const s = await getInsights(db, [], NOW);
    expect(s.totals.total).toBe(0);
    expect(s.ai.calls).toBe(0);
  });
});
