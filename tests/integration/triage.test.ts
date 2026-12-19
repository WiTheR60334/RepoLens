import { readFileSync } from "node:fs";

import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AiConfig } from "@/server/ai/config";
import { AiProviderError } from "@/server/ai/errors";
import { createAiGateway } from "@/server/ai/gateway";
import * as schema from "@/server/db/schema";
import {
  aiCalls,
  aiResponseCache,
  auditLog,
  duplicateReviews,
  duplicateSuggestions,
  githubInstallations,
  issueEmbeddings,
  issues,
  issueTriageRuns,
  repositories,
  userInstallations,
  users,
} from "@/server/db/schema";
import { GitHubRateLimitError } from "@/server/github-api/errors";
import { createDeliveryStore } from "@/server/github-app/webhooks/delivery-store";
import { createHandlers } from "@/server/github-app/webhooks/handlers";
import { receiveWebhook } from "@/server/github-app/webhooks/receive";
import { purgeRepositoryIndex } from "@/server/indexing/runs";
import { runTriageCatchUp } from "@/server/triage/catch-up";
import { dispatchTriageRun } from "@/server/triage/dispatch";
import {
  classifyTriageStep,
  embedTriageStep,
  failTriageRun,
  matchTriageStep,
  startTriageRun,
  TriageFatalError,
  type TriageDeps,
  type TriageStepOutcome,
} from "@/server/triage/engine";
import { evalDatasetSchema } from "@/server/triage/evaluation/dataset";
import { runDuplicateEvaluation } from "@/server/triage/evaluation/harness";
import {
  githubIssueSchema,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";
import { getIssueTriage } from "@/server/triage/queries";
import { reviewDuplicateSuggestion } from "@/server/triage/reviews";
import { requestTriageRun } from "@/server/triage/runs";
import {
  finishIssueSync,
  startIssueSync,
  syncIssuesPage,
  type IssueSyncDeps,
} from "@/server/triage/sync";
import {
  CLASSIFY_PROMPT_VERSION,
  DUPLICATE_PROMPT_VERSION,
} from "@/server/triage/versions";

import { createScriptedProvider } from "../helpers/scripted-provider";
import { silentLogger, WEBHOOK_SECRET, webhookRequest } from "../helpers/webhook-request";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set.");

const pool = new Pool({ connectionString: url, max: 8 });
const db = drizzle({ client: pool, schema });

beforeAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await pool.end();
});

const MODELS = {
  classifyModel: "test-classify",
  duplicateModel: "test-duplicate",
  embeddingModel: "test-embedding",
};

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    apiKey: "test",
    ...MODELS,
    investigationModel: "test-investigation",
    timeoutMs: 1_000,
    dailyRequestLimit: 1_000,
    maxInlineWaitMs: 0,
    maxAttempts: 1,
    ...overrides,
  };
}

let scripted: ReturnType<typeof createScriptedProvider>;
let deps: TriageDeps;
let repositoryId: number;
let installationRowId: number;

function makeDeps(config: Partial<AiConfig> = {}): TriageDeps {
  return {
    db,
    gateway: createAiGateway({
      db,
      provider: scripted.provider,
      config: aiConfig(config),
      logger: silentLogger().logger,
      sleep: async () => {},
    }),
    models: MODELS,
    candidateLimit: 5,
    logger: silentLogger().logger,
  };
}

beforeEach(async () => {
  await pool.query(
    "TRUNCATE ai_calls, ai_response_cache, duplicate_reviews, duplicate_suggestions, issue_triage_runs, issue_embeddings, issues, audit_log, webhook_deliveries, user_installations, repositories, github_installations, users RESTART IDENTITY CASCADE",
  );
  scripted = createScriptedProvider();
  deps = makeDeps();
  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 9001,
      accountId: 77,
      accountLogin: "octo-org",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  installationRowId = installation!.id;
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: 4242,
      installationId: installation!.id,
      ownerLogin: "octo-org",
      name: "widgets",
      fullName: "octo-org/widgets",
      visibility: "public",
      defaultBranch: "main",
      htmlUrl: "https://github.com/octo-org/widgets",
      selectedAt: new Date(),
    })
    .returning();
  repositoryId = repo!.id;
});

let nextIssueId = 1000;

function githubIssue(
  number: number,
  title: string,
  body: string,
  extra: Record<string, unknown> = {},
) {
  return githubIssueSchema.parse({
    id: (extra.id as number | undefined) ?? nextIssueId++,
    number,
    title,
    body,
    state: "open",
    state_reason: null,
    labels: [{ name: "bug" }],
    user: { login: "reporter" },
    html_url: `https://github.com/octo-org/widgets/issues/${number}`,
    comments: 0,
    created_at: new Date(Date.UTC(2026, 0, number)).toISOString(),
    updated_at: new Date(Date.UTC(2026, 0, number, 12)).toISOString(),
    closed_at: null,
    ...extra,
  });
}

async function seedIssue(number: number, title: string, body: string) {
  const { issue } = await upsertIssue(
    db,
    issueSnapshotFromGitHub(repositoryId, githubIssue(number, title, body)),
  );
  return issue;
}

/** Drives a run through every step, failing on any wait. */
async function drive(runId: number, owner = `wf-${runId}`, using: TriageDeps = deps) {
  const steps = [startTriageRun, embedTriageStep, classifyTriageStep, matchTriageStep];
  const outcomes: TriageStepOutcome[] = [];
  for (const step of steps) {
    for (;;) {
      const outcome = await step(using, runId, owner);
      outcomes.push(outcome);
      if (outcome.state === "continue") continue;
      break;
    }
    const last = outcomes.at(-1)!;
    if (last.state !== "done") return last;
  }
  return outcomes.at(-1)!;
}

async function queue(issueId: number, force = true) {
  const result = await requestTriageRun(db, { issueId, trigger: "manual", force });
  if (result.outcome === "issue_missing") throw new Error("missing");
  return result.run.id;
}

const UPLOAD_CRASH =
  "Uploading a PNG larger than 10 MB fails.\n\nError: PayloadTooLargeError: request entity too large\n\nSmaller files work. Version 3.2 on Ubuntu.";

async function seedCorpus() {
  const original = await seedIssue(
    1,
    "Large PNG uploads fail with request entity too large",
    UPLOAD_CRASH,
  );
  const unrelated = await seedIssue(
    2,
    "Dark mode for the settings page",
    "Please add a dark theme to the settings page; the white background is harsh at night.",
  );
  const similarWords = await seedIssue(
    3,
    "Large JPEG thumbnails look blurry",
    "Thumbnails generated for large JPEG uploads are blurry; quality seems too low.",
  );
  const duplicate = await seedIssue(
    4,
    "Cannot upload big PNG images: PayloadTooLargeError",
    "When I upload a 12 MB png I get\n\nError: PayloadTooLargeError: request entity too large\n\nA 2 MB file uploads fine.",
  );
  return { original, unrelated, similarWords, duplicate };
}

describe("migration 0005", () => {
  it("generates the full-text vector and stores 768-dimension embeddings", async () => {
    const issue = await seedIssue(
      1,
      "Crash on startup",
      "The app crashes when it starts",
    );
    const [row] = await db
      .execute<{ matches: boolean }>(
        `select search_vector @@ to_tsquery('english', 'crash') as matches from issues where id = ${issue.id}`,
      )
      .then((r) => r.rows);
    expect(row?.matches).toBe(true);
    await expect(
      db.insert(issueEmbeddings).values({
        issueId: issue.id,
        repositoryId,
        model: "m",
        dimensions: 3,
        taskType: "SEMANTIC_SIMILARITY",
        sourceSha256: "x",
        embedding: [1, 0, 0],
      }),
    ).rejects.toThrow();
  });
});

describe("issue intake from webhooks", () => {
  const receive = (payload: Record<string, unknown>, autoTriage = true) =>
    receiveWebhook(webhookRequest("issues", payload), {
      secret: WEBHOOK_SECRET,
      store: createDeliveryStore(db),
      handlers: createHandlers({ autoTriage }),
      logger: silentLogger().logger,
      dispatchTriageRuns: async (ids) => {
        dispatched.push(...ids);
      },
    });
  let dispatched: number[];
  const repository = {
    id: 4242,
    name: "widgets",
    full_name: "octo-org/widgets",
    private: false,
    visibility: "public",
    html_url: "https://github.com/octo-org/widgets",
    owner: { login: "octo-org" },
  };
  const event = (action: string, issue: Record<string, unknown>) => ({
    action,
    issue,
    repository,
    installation: { id: 9001 },
  });

  beforeEach(() => {
    dispatched = [];
  });

  it("stores a new issue and queues one triage run, dispatched after commit", async () => {
    const issue = githubIssue(7, "Crash", "It crashes <!-- template --> on save", {
      id: 70,
    });
    const response = await receive(event("opened", issue));
    expect(response.body.outcome).toBe("issues.opened.triage_queued");
    const [stored] = await db.select().from(issues);
    expect(stored).toMatchObject({
      number: 7,
      body: "It crashes  on save",
      labels: ["bug"],
    });
    const runs = await db.select().from(issueTriageRuns);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      trigger: "opened",
      status: "queued",
      inputSha256: stored!.contentSha256,
    });
    expect(dispatched).toEqual([runs[0]!.id]);
  });

  it("re-triages an edit only when the searchable content changed", async () => {
    const issue = githubIssue(7, "Crash", "It crashes", { id: 71 });
    await receive(event("opened", issue));
    const [first] = await db.select().from(issueTriageRuns);
    await db
      .update(issueTriageRuns)
      .set({ status: "completed" })
      .where(eq(issueTriageRuns.id, first!.id));

    const sameContent = { ...issue, comments: 3, updated_at: "2026-02-01T00:00:00Z" };
    expect((await receive(event("edited", sameContent))).body.outcome).toBe(
      "issues.edited.stored",
    );
    const changed = {
      ...issue,
      body: "It crashes on save",
      updated_at: "2026-02-02T00:00:00Z",
    };
    expect((await receive(event("edited", changed))).body.outcome).toBe(
      "issues.edited.triage_queued",
    );
    expect(await db.select().from(issueTriageRuns)).toHaveLength(2);
  });

  it("ignores an older snapshot that arrives after a newer one", async () => {
    const newer = githubIssue(7, "New title", "body", {
      id: 72,
      updated_at: "2026-03-01T00:00:00Z",
    });
    const older = { ...newer, title: "Old title", updated_at: "2026-02-01T00:00:00Z" };
    await receive(event("edited", newer), false);
    await receive(event("edited", older), false);
    const [stored] = await db.select().from(issues);
    expect(stored!.title).toBe("New title");
  });

  it("does not queue triage when auto triage is off, for closed issues, or for pull requests", async () => {
    expect(
      (await receive(event("opened", githubIssue(8, "a", "b", { id: 80 })), false)).body
        .outcome,
    ).toBe("issues.opened.stored");
    expect(
      (
        await receive(
          event(
            "closed",
            githubIssue(8, "a", "b", {
              id: 80,
              state: "closed",
              updated_at: "2026-05-01T00:00:00Z",
            }),
          ),
        )
      ).body.outcome,
    ).toBe("issues.closed.stored");
    expect(
      (
        await receive(
          event(
            "opened",
            githubIssue(9, "PR", "b", { id: 90, pull_request: { url: "x" } }),
          ),
        )
      ).body.outcome,
    ).toBe("issues.pull_request");
    expect(await db.select().from(issueTriageRuns)).toHaveLength(0);
  });

  it("deletes deleted and transferred issues", async () => {
    await receive(event("opened", githubIssue(10, "a", "b", { id: 100 })), false);
    await receive(event("opened", githubIssue(11, "a", "b", { id: 110 })), false);
    expect((await receive(event("deleted", { id: 100, number: 10 }))).body.outcome).toBe(
      "issues.deleted",
    );
    expect(
      (await receive(event("transferred", githubIssue(11, "a", "b", { id: 110 })))).body
        .outcome,
    ).toBe("issues.transferred");
    expect(await db.select().from(issues)).toHaveLength(0);
  });
});

describe("triage pipeline", () => {
  it("embeds, classifies, retrieves and judges, recording models and prompt versions", async () => {
    const { original, duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    expect((await drive(runId)).state).toBe("done");

    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run).toMatchObject({
      status: "completed",
      phase: "done",
      category: "bug",
      classificationModel: "test-classify",
      classificationPromptVersion: CLASSIFY_PROMPT_VERSION,
      duplicateModel: "test-duplicate",
      duplicatePromptVersion: DUPLICATE_PROMPT_VERSION,
      embeddingModel: "test-embedding",
      retrievalVersion: "hybrid-rrf-v1",
    });
    expect(run!.errorMessages).toEqual([
      "Error: PayloadTooLargeError: request entity too large",
    ]);

    // Every issue of the repository got a vector, in one batch.
    expect(await db.select().from(issueEmbeddings)).toHaveLength(4);
    expect(scripted.embedded).toHaveLength(1);

    const suggestions = await db
      .select()
      .from(duplicateSuggestions)
      .where(eq(duplicateSuggestions.triageRunId, runId))
      .orderBy(asc(duplicateSuggestions.rank));
    expect(suggestions[0]).toMatchObject({
      candidateIssueId: original.id,
      verdict: "duplicate",
      rank: 1,
    });
    expect(suggestions[0]!.retrieval).toMatchObject({
      errorMessageMatch: true,
      vectorRank: 1,
    });
    expect(suggestions[0]!.explanation).not.toBe("");
    expect(suggestions.every((s) => s.candidateIssueId !== duplicate.id)).toBe(true);
    expect(run!.duplicateStatus).toBe("likely_duplicate");

    const calls = await db.select().from(aiCalls).orderBy(asc(aiCalls.id));
    expect(calls.map((c) => [c.purpose, c.status, c.promptVersion])).toEqual([
      ["embed", "ok", null],
      ["classify", "ok", CLASSIFY_PROMPT_VERSION],
      ["judge_duplicates", "ok", DUPLICATE_PROMPT_VERSION],
    ]);
    expect(calls.every((c) => c.triageRunId === runId)).toBe(true);
  });

  it("does not queue an unchanged issue again, and answers a forced re-run from the cache", async () => {
    const { duplicate } = await seedCorpus();
    await drive(await queue(duplicate.id));
    const before = scripted.generated.length;

    expect(
      (await requestTriageRun(db, { issueId: duplicate.id, trigger: "edited" })).outcome,
    ).toBe("unchanged");

    const rerun = await queue(duplicate.id, true);
    await drive(rerun);
    expect(scripted.generated.length).toBe(before);
    expect(scripted.embedded).toHaveLength(1);
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, rerun));
    expect(run).toMatchObject({ status: "completed", aiCalls: 0, aiCacheHits: 2 });
    const cache = await db.select().from(aiResponseCache);
    expect(cache.map((c) => c.hits).sort()).toEqual([1, 1]);
  });

  it("re-embeds only issues whose content changed", async () => {
    const { duplicate, unrelated } = await seedCorpus();
    await drive(await queue(duplicate.id));
    await upsertIssue(
      db,
      issueSnapshotFromGitHub(
        repositoryId,
        githubIssue(2, "Dark mode for every page", "Dark theme everywhere please.", {
          id: (
            await db
              .select({ g: issues.githubIssueId })
              .from(issues)
              .where(eq(issues.id, unrelated.id))
          )[0]!.g,
          updated_at: "2026-06-01T00:00:00Z",
        }),
      ),
    );
    await drive(await queue(duplicate.id));
    expect(scripted.embedded.map((r) => r.texts.length)).toEqual([4, 1]);
  });

  it("makes no duplicate call when retrieval finds nothing", async () => {
    const lonely = await seedIssue(
      1,
      "Only issue",
      "Builds crash with a stack overflow whenever the sitemap plugin renders more than ten thousand pages on Linux.",
    );
    const runId = await queue(lonely.id);
    await drive(runId);
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run).toMatchObject({
      status: "completed",
      duplicateStatus: "no_duplicates",
      candidatesConsidered: 0,
      duplicateModel: null,
    });
    expect(scripted.generated).toHaveLength(1);
  });

  it("reports insufficient evidence for a vague issue", async () => {
    await seedCorpus();
    const vague = await seedIssue(9, "help", "it doesnt work");
    const runId = await queue(vague.id);
    scripted.generateScript.push(
      {
        text: JSON.stringify({
          category: "other",
          summary: "The reporter says something does not work.",
          symptoms: [],
          components: [],
          error_messages: [],
          suggested_priority: "low",
          priority_rationale: "No detail.",
          missing_information: ["What fails", "Steps to reproduce"],
          has_sufficient_detail: false,
        }),
      },
      { text: JSON.stringify({ assessments: [] }) },
    );
    await drive(runId);
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run!.duplicateStatus).toBe("insufficient_evidence");
    expect(run!.missingInformation).toEqual(["What fails", "Steps to reproduce"]);
  });
});

describe("provider errors and quotas", () => {
  it("pauses on a rate limit with the provider's retry time, then resumes the same phase", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    const retryAt = new Date(Date.now() + 90_000);
    scripted.generateScript.push({
      error: new AiProviderError("rate_limited", "slow down", { status: 429, retryAt }),
    });
    const paused = await drive(runId);
    expect(paused).toEqual({
      state: "waiting",
      until: retryAt.toISOString(),
      reason: "rate_limited",
    });
    const [waiting] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(waiting).toMatchObject({
      status: "running",
      phase: "classifying",
      waitReason: "rate_limited",
    });
    expect(waiting!.waitingUntil).toEqual(retryAt);

    // After the sleep the workflow repeats the step and carries on.
    expect((await classifyTriageStep(deps, runId, `wf-${runId}`)).state).toBe("done");
    expect((await matchTriageStep(deps, runId, `wf-${runId}`)).state).toBe("done");
    const [done] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(done).toMatchObject({ status: "completed", waitingUntil: null });
    const errors = await db.select().from(aiCalls).where(eq(aiCalls.status, "error"));
    expect(errors.map((e) => e.errorCode)).toEqual(["rate_limited"]);
  });

  it("waits for the daily quota reset when embeddings are exhausted", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    const reset = new Date(Date.now() + 6 * 3600_000);
    scripted.embedScript.push({
      error: new AiProviderError("quota_exhausted", "daily", {
        status: 429,
        retryAt: reset,
      }),
    });
    expect(await drive(runId)).toMatchObject({
      state: "waiting",
      reason: "quota_exhausted",
      until: reset.toISOString(),
    });
  });

  it("enforces RepoLens's own daily request budget before calling the provider", async () => {
    const { duplicate } = await seedCorpus();
    const limited = makeDeps({ dailyRequestLimit: 2 });
    const runId = await queue(duplicate.id);
    const outcome = await drive(runId, `wf-${runId}`, limited);
    expect(outcome).toMatchObject({ state: "waiting", reason: "budget_exhausted" });
    // embed + classify used the budget; the judge was never called.
    expect(scripted.generated).toHaveLength(1);
  });

  it("retries a transient failure inside the step", async () => {
    const { duplicate } = await seedCorpus();
    const retrying = makeDeps({ maxAttempts: 3, maxInlineWaitMs: 10_000 });
    scripted.generateScript.push({
      error: new AiProviderError("unavailable", "503", { status: 503 }),
    });
    const runId = await queue(duplicate.id);
    expect((await drive(runId, `wf-${runId}`, retrying)).state).toBe("done");
    expect(scripted.generated).toHaveLength(3);
  });

  it("throws a transient failure that outlasts the retries, for the workflow to retry", async () => {
    const { duplicate } = await seedCorpus();
    scripted.generateScript.push({
      error: new AiProviderError("unavailable", "503", { status: 503 }),
    });
    const runId = await queue(duplicate.id);
    await expect(drive(runId)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("repairs an invalid answer once, then degrades gracefully", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    scripted.generateScript.push({ text: "not json" }, { text: '{"category":"bug"}' });
    expect((await drive(runId)).state).toBe("done");
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run).toMatchObject({
      status: "completed",
      category: null,
      errorCode: "classification_invalid_output",
    });
    expect(scripted.generated[1]!.prompt).toContain(
      "did not match the required JSON schema",
    );
    // Duplicate search still ran on the raw text.
    expect(run!.duplicateStatus).toBe("likely_duplicate");
  });

  it("keeps retrieval candidates as insufficient evidence when the judgement is unusable", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    scripted.generateScript.push("offline", {
      error: new AiProviderError("blocked", "SAFETY"),
    });
    await drive(runId);
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run).toMatchObject({
      status: "completed",
      duplicateStatus: "insufficient_evidence",
      errorCode: "judgement_blocked",
    });
    const suggestions = await db
      .select()
      .from(duplicateSuggestions)
      .where(eq(duplicateSuggestions.triageRunId, runId));
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((s) => s.verdict === "insufficient_evidence")).toBe(true);
  });

  it("fails the run on a refused API key", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    scripted.embedScript.push({
      error: new AiProviderError("auth", "bad key", { status: 403 }),
    });
    const error = await drive(runId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TriageFatalError);
    await failTriageRun(deps, runId, `wf-${runId}`, {
      code: (error as TriageFatalError).code,
      message: "x",
    });
    const [run] = await db
      .select()
      .from(issueTriageRuns)
      .where(eq(issueTriageRuns.id, runId));
    expect(run).toMatchObject({ status: "failed", errorCode: "auth" });
  });

  it("fails fast when Gemini is not configured", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    await expect(
      startTriageRun({ ...deps, gateway: null }, runId, "wf"),
    ).rejects.toMatchObject({ code: "not_configured" });
  });
});

describe("leases and dispatch", () => {
  it("lets only the owning workflow advance a run", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    expect((await startTriageRun(deps, runId, "wf-a")).state).toBe("done");
    expect(await startTriageRun(deps, runId, "wf-b")).toEqual({
      state: "stopped",
      reason: "superseded",
    });
    expect(await embedTriageStep(deps, runId, "wf-b")).toEqual({
      state: "stopped",
      reason: "superseded",
    });
  });

  it("cancels a run whose repository is no longer tracked", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    await db
      .update(repositories)
      .set({ selectedAt: null })
      .where(eq(repositories.id, repositoryId));
    expect(await startTriageRun(deps, runId, "wf")).toEqual({
      state: "stopped",
      reason: "cancelled",
    });
  });

  it("dispatches a run once, and the catch-up re-dispatches one that went quiet", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    const started: number[] = [];
    const startWorkflow = async (id: number) => {
      started.push(id);
      return { runId: `wf-${started.length}` };
    };
    expect((await dispatchTriageRun(db, runId, { startWorkflow })).dispatched).toBe(true);
    expect((await dispatchTriageRun(db, runId, { startWorkflow })).dispatched).toBe(
      false,
    );

    await db
      .update(issueTriageRuns)
      .set({
        dispatchedAt: new Date(Date.now() - 3600_000),
        heartbeatAt: new Date(Date.now() - 3600_000),
      })
      .where(eq(issueTriageRuns.id, runId));
    const syncs: number[] = [];
    const result = await runTriageCatchUp(db, {
      dispatchRuns: async (ids) => {
        for (const id of ids) await dispatchTriageRun(db, id, { startWorkflow });
      },
      dispatchSync: async (id) => syncs.push(id),
    });
    expect(result).toEqual({ resumed: 1, syncs: 1 });
    expect(started).toEqual([runId, runId]);
    expect(syncs).toEqual([repositoryId]);
  });

  it("does not re-dispatch a run that is waiting for a quota reset", async () => {
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    await db
      .update(issueTriageRuns)
      .set({
        status: "running",
        dispatchedAt: new Date(Date.now() - 3600_000),
        heartbeatAt: new Date(Date.now() - 3600_000),
        waitingUntil: new Date(Date.now() + 3600_000),
      })
      .where(eq(issueTriageRuns.id, runId));
    const result = await runTriageCatchUp(db, {
      dispatchRuns: async () => {},
      dispatchSync: async () => {},
    });
    expect(result.resumed).toBe(0);
  });
});

describe("human review", () => {
  async function addManager(id: string) {
    await db.insert(users).values({ id, name: id, email: `${id}@example.test` });
    await db
      .insert(userInstallations)
      .values({ userId: id, installationId: installationRowId });
  }

  it("records a confirmation per issue pair, in the audit log, and keeps it across re-triage", async () => {
    await addManager("maintainer");
    const { original, duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    await drive(runId);
    const [top] = await db
      .select()
      .from(duplicateSuggestions)
      .where(
        and(
          eq(duplicateSuggestions.triageRunId, runId),
          eq(duplicateSuggestions.candidateIssueId, original.id),
        ),
      );

    expect(
      await reviewDuplicateSuggestion(db, {
        userId: "maintainer",
        suggestionId: top!.id,
        action: "confirmed",
        note: "Same 10 MB limit",
      }),
    ).toBe("confirmed");
    const [review] = await db.select().from(duplicateReviews);
    expect(review).toMatchObject({
      issueId: duplicate.id,
      candidateIssueId: original.id,
      decision: "confirmed",
      note: "Same 10 MB limit",
    });
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "duplicate.confirmed"));
    expect(audit).toMatchObject({
      actor: "user:maintainer",
      targetId: String(duplicate.id),
    });

    // Nothing about the issue itself changed: no close, no label.
    const [stillOpen] = await db.select().from(issues).where(eq(issues.id, duplicate.id));
    expect(stillOpen).toMatchObject({ state: "open", labels: ["bug"] });

    await drive(await queue(duplicate.id, true));
    const view = await getIssueTriage(db, repositoryId, duplicate.number);
    expect(
      view!.suggestions.find((s) => s.candidateIssueId === original.id)!.review,
    ).toMatchObject({
      decision: "confirmed",
    });

    expect(
      await reviewDuplicateSuggestion(db, {
        userId: "maintainer",
        suggestionId: top!.id,
        action: "rejected",
      }),
    ).toBe("rejected");
    expect((await db.select().from(duplicateReviews))[0]!.decision).toBe("rejected");
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: "maintainer",
        suggestionId: top!.id,
        action: "cleared",
      }),
    ).toBe("cleared");
    expect(await db.select().from(duplicateReviews)).toHaveLength(0);
    expect(await db.select().from(auditLog)).toHaveLength(3);

    // Undo of nothing, and a double-submitted confirmation, record nothing extra.
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: "maintainer",
        suggestionId: top!.id,
        action: "cleared",
      }),
    ).toBe("unchanged");
    const twice = await Promise.all(
      [1, 2].map(() =>
        reviewDuplicateSuggestion(db, {
          userId: "maintainer",
          suggestionId: top!.id,
          action: "confirmed",
        }),
      ),
    );
    expect(twice.sort()).toEqual(["confirmed", "unchanged"]);
    const audits = await db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(audits.map((a) => a.action)).toEqual([
      "duplicate.confirmed",
      "duplicate.rejected",
      "duplicate.cleared",
      "duplicate.confirmed",
    ]);
    expect(audits[2]!.metadata).toMatchObject({
      issueNumber: duplicate.number,
      candidateIssueNumber: original.number,
      previousDecision: "rejected",
    });
  });

  it("refuses reviews from people who do not manage the repository", async () => {
    await db.insert(users).values({ id: "stranger", name: "s", email: "s@example.test" });
    const { duplicate } = await seedCorpus();
    const runId = await queue(duplicate.id);
    await drive(runId);
    const [suggestion] = await db.select().from(duplicateSuggestions);
    expect(
      await reviewDuplicateSuggestion(db, {
        userId: "stranger",
        suggestionId: suggestion!.id,
        action: "confirmed",
      }),
    ).toBe("not_found");
    expect(await db.select().from(duplicateReviews)).toHaveLength(0);
  });
});

describe("issue sync", () => {
  function syncDeps(
    pages: unknown[][],
    options: { maxIssues?: number; fail?: unknown } = {},
  ): IssueSyncDeps & { requests: unknown[] } {
    const requests: unknown[] = [];
    return {
      requests,
      db,
      maxIssues: options.maxIssues ?? 2_000,
      logger: silentLogger().logger,
      openSource: async () => ({
        async listIssues(request) {
          requests.push(request);
          if (options.fail) throw options.fail;
          return pages[request.page - 1] ?? [];
        },
      }),
    };
  }

  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      githubIssue(from + i, `Issue ${from + i}`, "body", { id: 50_000 + from + i }),
    );

  it("stores pages of issues, skips pull requests, and records the sync", async () => {
    const pages = [
      [...page(1, 99), githubIssue(500, "A PR", "x", { id: 99_999, pull_request: {} })],
      page(100, 3),
    ];
    const sync = syncDeps(pages);
    const start = await startIssueSync(sync, repositoryId, "sync-1");
    expect(start).toMatchObject({ state: "started", since: null });
    if (start.state !== "started") throw new Error();
    const first = await syncIssuesPage(sync, repositoryId, "sync-1", {
      since: null,
      page: 1,
    });
    expect(first).toMatchObject({ state: "continue", fetched: 99, next: { page: 2 } });
    expect(
      await syncIssuesPage(sync, repositoryId, "sync-1", { since: null, page: 2 }),
    ).toMatchObject({ state: "done", fetched: 3 });
    await finishIssueSync(sync, repositoryId, "sync-1", start.startedAt);
    expect(await db.select().from(issues)).toHaveLength(102);
    const [repo] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, repositoryId));
    expect(repo).toMatchObject({ issuesSyncWorkflowRunId: null });
    expect(repo!.issuesSyncedAt!.toISOString()).toBe(start.startedAt);

    // The next sync asks only for issues updated since (with a small overlap).
    const next = await startIssueSync(sync, repositoryId, "sync-2");
    if (next.state !== "started") throw new Error();
    expect(new Date(next.since!).getTime()).toBe(
      new Date(start.startedAt).getTime() - 5 * 60_000,
    );
  });

  it("stops at the issue cap", async () => {
    const sync = syncDeps([page(1, 100), page(101, 100)], { maxIssues: 100 });
    await startIssueSync(sync, repositoryId, "s");
    expect(
      await syncIssuesPage(sync, repositoryId, "s", { since: null, page: 1 }),
    ).toMatchObject({ state: "done" });
  });

  it("waits for GitHub's rate-limit reset", async () => {
    const resetAt = new Date(Date.now() + 600_000);
    const sync = syncDeps([], {
      fail: new GitHubRateLimitError({
        kind: "primary",
        retryAfterSeconds: 600,
        resetAt,
        rateLimit: null,
      }),
    });
    await startIssueSync(sync, repositoryId, "s");
    expect(
      await syncIssuesPage(sync, repositoryId, "s", { since: null, page: 1 }),
    ).toEqual({
      state: "waiting",
      until: resetAt.toISOString(),
    });
  });

  it("allows one sync at a time", async () => {
    const sync = syncDeps([]);
    expect((await startIssueSync(sync, repositoryId, "a")).state).toBe("started");
    expect(await startIssueSync(sync, repositoryId, "b")).toEqual({
      state: "stopped",
      reason: "not_available",
    });
    expect(
      await syncIssuesPage(sync, repositoryId, "b", { since: null, page: 1 }),
    ).toEqual({ state: "stopped", reason: "lease_lost" });
  });
});

describe("data lifecycle", () => {
  it("deletes mirrored issues and triage results when a repository stops being public (D1)", async () => {
    const { duplicate } = await seedCorpus();
    await drive(await queue(duplicate.id));
    await purgeRepositoryIndex(db, [repositoryId], "not_public");
    expect(await db.select().from(issues)).toHaveLength(0);
    expect(await db.select().from(issueEmbeddings)).toHaveLength(0);
    expect(await db.select().from(issueTriageRuns)).toHaveLength(0);
  });
});

describe("duplicate-detection evaluation (offline baseline)", () => {
  it("runs the labelled dataset through the pipeline and computes precision and recall", async () => {
    const dataset = evalDatasetSchema.parse(
      JSON.parse(
        readFileSync(
          new URL("../../eval/datasets/duplicates-v1.json", import.meta.url),
          "utf8",
        ),
      ),
    );
    // Offline answers, except two overloaded (503) answers at the start, which
    // the harness retries at step level as the workflow would.
    const flaky = createScriptedProvider();
    flaky.generateScript.push(
      { error: new AiProviderError("unavailable", "503", { status: 503 }) },
      { error: new AiProviderError("unavailable", "503", { status: 503 }) },
    );
    const provider = flaky.provider;
    const report = await runDuplicateEvaluation({
      deps: {
        db,
        gateway: createAiGateway({
          db,
          provider,
          config: aiConfig({ dailyRequestLimit: 10_000 }),
          logger: silentLogger().logger,
        }),
        models: MODELS,
        candidateLimit: 8,
        logger: silentLogger().logger,
        onlyEarlierCandidates: true,
      },
      dataset,
      providerLabel: "offline",
      stepRetries: 2,
      stepRetryDelayMs: 0,
    });
    expect(report.failures).toEqual([]);
    expect(report.usage).toMatchObject({ stepRetries: 2, errors: 2 });
    expect(report.judgedPairs).toBeGreaterThan(0);
    const confusion = report.verdictConfusion.duplicate;
    expect(Object.values(confusion).reduce((a, b) => a + b, 0)).toBe(16);
    expect(report.dataset).toMatchObject({ issues: 52, goldPairs: 16 });
    // Regression floors for the deterministic offline baseline. Retrieval
    // must surface the labelled duplicates for the judge to see them.
    expect(report.duplicates.retrievalRecallAtK).toBeGreaterThanOrEqual(0.9);
    expect(
      report.duplicates.strict.truePositives + report.duplicates.strict.falseNegatives,
    ).toBe(16);
    expect(report.duplicates.strict.precision).not.toBeNull();
    // The dataset is hard on purpose: hard negatives are retrieved as
    // candidates, so precision depends on the judge, not on retrieval.
    expect(report.duplicates.hardNegativesRetrieved).toBeGreaterThanOrEqual(10);
    expect(report.classification.total).toBe(52);
    // Candidates come only from earlier issues.
    const suggestionRows = await db.select().from(duplicateSuggestions);
    const created = new Map(
      (await db.select().from(issues)).map((i) => [i.id, i.githubCreatedAt.getTime()]),
    );
    expect(
      suggestionRows.every(
        (s) => created.get(s.candidateIssueId)! < created.get(s.issueId)!,
      ),
    ).toBe(true);
  });
});
