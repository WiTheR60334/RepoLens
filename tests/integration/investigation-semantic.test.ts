import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AiConfig } from "@/server/ai/config";
import { AiProviderError } from "@/server/ai/errors";
import { createAiGateway } from "@/server/ai/gateway";
import {
  normalizeVector,
  type AiProvider,
  type EmbedRequest,
} from "@/server/ai/provider";
import * as schema from "@/server/db/schema";
import {
  aiCalls,
  codeChunkEmbeddings,
  codeChunks,
  githubInstallations,
  investigationEvidence,
  investigations,
  repositories,
  repositoryFiles,
} from "@/server/db/schema";
import {
  CODE_EMBEDDING_TASK_TYPE,
  CODE_QUERY_TASK_TYPE,
  codeEmbeddingCoverage,
  syncCodeEmbeddings,
} from "@/server/investigation/code-embeddings";
import { syncCodeChunks } from "@/server/investigation/code-index";
import {
  analyzeInvestigationStep,
  gatherInvestigationStep,
  prepareInvestigationStep,
  startInvestigation,
  type InvestigationDeps,
  type InvestigationStepOutcome,
} from "@/server/investigation/engine";
import type { HistorySource } from "@/server/investigation/history";
import type { ModelReport } from "@/server/investigation/report-schema";
import { searchCode } from "@/server/investigation/retrieve-code";
import { buildInvestigationQuery } from "@/server/investigation/query";
import { requestInvestigation } from "@/server/investigation/runs";
import {
  githubIssueSchema,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";

import { silentLogger } from "../helpers/webhook-request";

/*
 * Semantic code search (evidence-v3) end to end, against Postgres +
 * pgvector. The embedding model is a stand-in that maps words to shared
 * "concept" dimensions, so an issue and a file can be close in meaning
 * without sharing a single word: exactly the case keyword search misses.
 */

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

const SHA = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const MODELS = {
  investigationModel: "test-investigation",
  embeddingModel: "test-embedding",
};

/** Words that mean the same thing to the stand-in model, one dimension each. */
const CONCEPTS: string[][] = [
  // Losing and regaining a connection.
  ["wifi", "offline", "drops", "connection", "reconnect", "backoff", "socket", "retry"],
  // Something never finishing.
  ["freezes", "frozen", "forever", "stuck", "pending", "await", "hang"],
  // Visual styling.
  ["color", "colour", "theme", "button", "css", "dark"],
  // Money.
  ["invoice", "billing", "charge", "price", "currency"],
];

function conceptVector(text: string, dims: number): number[] {
  const vector = new Array<number>(dims).fill(0);
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  for (const word of words) {
    CONCEPTS.forEach((group, index) => {
      if (group.some((member) => word.startsWith(member))) vector[index]! += 1;
    });
  }
  vector[dims - 1] = 0.05; // never a zero vector
  return normalizeVector(vector);
}

type EmbedLog = { taskType: string; texts: number };
let embedLog: EmbedLog[];
let embedErrors: (AiProviderError | null)[];
let answers: string[];

const provider: AiProvider = {
  name: "concepts",
  async generate() {
    const text = answers.shift();
    if (!text) throw new Error("no scripted answer");
    return { text, inputTokens: 10, outputTokens: 5 };
  },
  async embed(request: EmbedRequest) {
    embedLog.push({ taskType: request.taskType, texts: request.texts.length });
    const error = embedErrors.shift();
    if (error) throw error;
    return {
      vectors: request.texts.map((text) => conceptVector(text, request.dimensions)),
      inputTokens: null,
    };
  },
};

function aiConfig(): AiConfig {
  return {
    apiKey: "test",
    classifyModel: "test-classify",
    duplicateModel: "test-duplicate",
    ...MODELS,
    timeoutMs: 1_000,
    dailyRequestLimit: 1_000,
    maxInlineWaitMs: 0,
    maxAttempts: 1,
  };
}

const emptyHistory: HistorySource = {
  listIssueComments: async () => [],
  listTimeline: async () => [],
  listCommits: async () => [],
  getCommit: async () => {
    throw new Error("not expected");
  },
  listPullRequests: async () => [],
  getPullRequest: async () => {
    throw new Error("not expected");
  },
  listPullRequestFiles: async () => [],
};

function makeDeps(): InvestigationDeps {
  return {
    db,
    gateway: createAiGateway({
      db,
      provider,
      config: aiConfig(),
      logger: silentLogger().logger,
      sleep: async () => {},
    }),
    models: MODELS,
    openHistory: async () => emptyHistory,
    maxCodeExcerpts: 4,
    logger: silentLogger().logger,
    boundary: () => "feedfacecafebeef",
  };
}

let repositoryId: number;

beforeEach(async () => {
  await pool.query(
    "TRUNCATE investigation_evidence, investigations, code_chunk_embeddings, code_chunks, repository_files, ai_calls, ai_response_cache, issue_triage_runs, issue_embeddings, issues, audit_log, repositories, github_installations, users RESTART IDENTITY CASCADE",
  );
  embedLog = [];
  embedErrors = [];
  answers = [];
  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 9101,
      accountId: 78,
      accountLogin: "octo-org",
      accountType: "Organization",
      repositorySelection: "selected",
    })
    .returning();
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: 4343,
      installationId: installation!.id,
      ownerLogin: "octo-org",
      name: "app",
      fullName: "octo-org/app",
      visibility: "public",
      defaultBranch: "main",
      htmlUrl: "https://github.com/octo-org/app",
      selectedAt: new Date(),
      indexedCommitSha: SHA,
    })
    .returning();
  repositoryId = repo!.id;
});

const RECONNECT_TS = [
  "export async function reconnectSocket(socket: Socket, attempt = 0) {",
  "  // Exponential backoff between attempts.",
  "  const delay = Math.min(30_000, 2 ** attempt * 250);",
  "  await sleep(delay);",
  "  return socket.open();",
  "}",
].join("\n");
const BUTTON_TSX = [
  "export function Button({ dark }: { dark: boolean }) {",
  "  return <button className={dark ? 'bg-black' : 'bg-white'} />;",
  "}",
].join("\n");
const INVOICE_TS = [
  "export function invoiceTotal(lines: Line[], currency: string) {",
  "  return lines.reduce((sum, line) => sum + line.price, 0);",
  "}",
].join("\n");

async function seedFile(path: string, content: string) {
  await db.insert(repositoryFiles).values({
    repositoryId,
    path,
    blobSha: `blob-${path}-${content.length}`,
    contentSha256: "x",
    sizeBytes: content.length,
    language: "TypeScript",
    category: "source",
    lineCount: content.split("\n").length,
    status: "indexed",
    content,
    extractorVersion: 1,
    commitSha: SHA,
  });
}

async function seedRepository() {
  await seedFile("src/net/reconnect.ts", RECONNECT_TS);
  await seedFile("src/ui/button.tsx", BUTTON_TSX);
  await seedFile("src/billing/invoice.ts", INVOICE_TS);
}

/** Shares no word with any file, so only meaning can connect it to the code. */
async function seedIssue() {
  const { issue } = await upsertIssue(
    db,
    issueSnapshotFromGitHub(
      repositoryId,
      githubIssueSchema.parse({
        id: 7001,
        number: 9,
        title: "Page freezes when the wifi drops",
        body: "If the wifi drops for a moment, the page stays frozen forever.",
        state: "open",
        state_reason: null,
        labels: [],
        user: { login: "reporter" },
        html_url: "https://github.com/octo-org/app/issues/9",
        comments: 0,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        closed_at: null,
      }),
    ),
  );
  return issue;
}

function answer(codeKey: string | null): string {
  const report: ModelReport = {
    problem_summary: "The page waits on a connection that is re-established slowly.",
    evidence_sufficiency: codeKey ? "partial" : "insufficient",
    sufficiency_note: "",
    components: [],
    facts: [{ statement: "The reporter loses wifi briefly.", evidence_ids: ["ISSUE-9"] }],
    hypotheses: codeKey
      ? [
          {
            title: "Backoff grows too long",
            explanation: "The delay doubles per attempt.",
            likelihood: "medium",
            supporting_evidence_ids: [codeKey],
            contradicting_evidence_ids: [],
            how_to_verify: "Log the delay.",
          },
        ]
      : [],
    relevant_files: [],
    related_issues: [],
    related_changes: [],
    next_steps: [],
    confidence: "medium",
    limitations: [],
  };
  return JSON.stringify(report);
}

async function queue(issueId: number) {
  const result = await requestInvestigation(db, { issueId, requestedByUserId: null });
  if (result.outcome === "issue_missing") throw new Error("missing");
  return result.run.id;
}

async function drive(id: number, deps: InvestigationDeps) {
  let last: InvestigationStepOutcome = { state: "done" };
  for (const step of [
    startInvestigation,
    prepareInvestigationStep,
    gatherInvestigationStep,
    analyzeInvestigationStep,
  ]) {
    for (;;) {
      last = await step(deps, id, `wf-${id}`);
      if (last.state === "continue") continue;
      break;
    }
    if (last.state !== "done") return last;
  }
  return last;
}

async function evidenceOf(id: number) {
  return db
    .select()
    .from(investigationEvidence)
    .where(eq(investigationEvidence.investigationId, id))
    .orderBy(asc(investigationEvidence.rank));
}

describe("semantic code search", () => {
  it("finds code by meaning when the issue names no path, identifier or shared word", async () => {
    await seedRepository();
    const issue = await seedIssue();
    const reconnectKey = "FILE-src/net/reconnect.ts#L1-L6";
    answers.push(answer(reconnectKey));

    // Keyword search alone finds nothing: no word of the issue is in the code.
    await syncCodeChunks(db, repositoryId);
    const lexical = await searchCode(
      db,
      repositoryId,
      buildInvestigationQuery({
        number: 9,
        title: issue.title,
        body: issue.body,
        comments: [],
        triage: null,
      }),
      { limit: 4 },
    );
    expect(lexical).toEqual([]);

    const id = await queue(issue.id);
    expect(await drive(id, makeDeps())).toEqual({ state: "done" });

    const evidence = await evidenceOf(id);
    const code = evidence.filter((row) => row.kind === "code");
    expect(code[0]!.evidenceKey).toBe(reconnectKey);
    expect(code[0]!.signals.semanticRank).toBe(1);
    expect(code[0]!.signals.semanticSimilarity).toBeGreaterThan(0.5);
    expect(code[0]!.signals.reasons[0]).toMatch(
      /^semantic match #1 \(similarity 0\.\d\d\)$/,
    );
    // Unrelated files rank below it (they are only weakly similar).
    for (const other of code.slice(1)) {
      expect(other.signals.semanticSimilarity!).toBeLessThan(
        code[0]!.signals.semanticSimilarity!,
      );
    }

    const [run] = await db.select().from(investigations).where(eq(investigations.id, id));
    expect(run!.status).toBe("completed");
    expect(run!.retrievalVersion).toBe("evidence-v3");
    expect(run!.retrievalStats!.semanticCode).toEqual({
      status: "used",
      reason: null,
      model: "test-embedding",
      embeddedChunks: 3,
      totalChunks: 3,
      hitsInEvidence: code.length,
    });
    expect(run!.report!.hypotheses[0]!.supportingEvidenceIds).toEqual([reconnectKey]);

    // Chunks as documents, the issue as a code query, each recorded as a call.
    expect(embedLog.map((call) => call.taskType)).toEqual([
      "SEMANTIC_SIMILARITY",
      CODE_EMBEDDING_TASK_TYPE,
      CODE_QUERY_TASK_TYPE,
    ]);
    expect(embedLog[1]!.texts).toBe(3);
    const calls = await db.select().from(aiCalls).where(eq(aiCalls.investigationId, id));
    expect(calls.filter((call) => call.purpose === "embed")).toHaveLength(3);
    expect(run!.aiCalls).toBe(4);
  });

  it("embeds only chunks of changed files on later investigations", async () => {
    await seedRepository();
    const issue = await seedIssue();
    answers.push(answer("FILE-src/net/reconnect.ts#L1-L6"));
    await drive(await queue(issue.id), makeDeps());
    const vectorsBefore = await db
      .select({ id: codeChunkEmbeddings.id, chunkId: codeChunkEmbeddings.chunkId })
      .from(codeChunkEmbeddings);
    expect(vectorsBefore).toHaveLength(3);

    // Unchanged repository: only the query is embedded.
    embedLog = [];
    answers.push(answer("FILE-src/net/reconnect.ts#L1-L6"));
    await drive(await queue(issue.id), makeDeps());
    expect(embedLog.map((call) => call.taskType)).toEqual([CODE_QUERY_TASK_TYPE]);

    // One file changes: its chunk is cut again and only it is embedded.
    await db
      .update(repositoryFiles)
      .set({ blobSha: "blob-new", content: `${INVOICE_TS}\n// tax` })
      .where(eq(repositoryFiles.path, "src/billing/invoice.ts"));
    embedLog = [];
    answers.push(answer("FILE-src/net/reconnect.ts#L1-L6"));
    await drive(await queue(issue.id), makeDeps());
    expect(embedLog).toEqual([
      { taskType: CODE_EMBEDDING_TASK_TYPE, texts: 1 },
      { taskType: CODE_QUERY_TASK_TYPE, texts: 1 },
    ]);
    const vectorsAfter = await db
      .select({ chunkId: codeChunkEmbeddings.chunkId })
      .from(codeChunkEmbeddings);
    expect(vectorsAfter).toHaveLength(3);
    const kept = vectorsBefore.filter((before) =>
      vectorsAfter.some((after) => after.chunkId === before.chunkId),
    );
    expect(kept).toHaveLength(2);
  });

  it("goes ahead without semantic search when embedding quota runs out, and says so", async () => {
    await seedRepository();
    const issue = await seedIssue();
    answers.push(answer(null));
    // The issue's own vector succeeds; the code batch hits the daily quota.
    embedErrors.push(
      null,
      new AiProviderError("quota_exhausted", "quota", {
        retryAt: new Date(Date.now() + 3_600_000),
      }),
    );

    const id = await queue(issue.id);
    expect(await drive(id, makeDeps())).toEqual({ state: "done" });
    const [run] = await db.select().from(investigations).where(eq(investigations.id, id));
    expect(run!.status).toBe("completed");
    expect(run!.retrievalStats!.semanticCode).toMatchObject({
      status: "skipped",
      reason: "no code chunk has been embedded yet",
      embeddedChunks: 0,
      totalChunks: 3,
    });
    expect(run!.retrievalStats!.notes).toEqual(
      expect.arrayContaining([
        "Semantic code search was not used (no code chunk has been embedded yet), so code was found by paths and keywords only.",
      ]),
    );
    expect(run!.report!.limitations.join("\n")).toContain(
      "Semantic code search was not used",
    );
  });

  it("skips semantic search when the query cannot be embedded, keeping lexical retrieval", async () => {
    await seedRepository();
    const issue = await seedIssue();
    answers.push(answer(null));
    embedErrors.push(null, null, new AiProviderError("unavailable", "503"));

    const id = await queue(issue.id);
    expect(await drive(id, makeDeps())).toEqual({ state: "done" });
    const [run] = await db.select().from(investigations).where(eq(investigations.id, id));
    expect(run!.retrievalStats!.semanticCode).toMatchObject({
      status: "skipped",
      reason: "the query could not be embedded (unavailable)",
      embeddedChunks: 3,
    });
    expect((await evidenceOf(id)).filter((row) => row.kind === "code")).toEqual([]);
  });

  it("caps embedding requests per step and reports partial coverage", async () => {
    await seedRepository();
    await syncCodeChunks(db, repositoryId);
    const gateway = makeDeps().gateway!;
    const first = await syncCodeEmbeddings(
      db,
      gateway,
      repositoryId,
      MODELS.embeddingModel,
      { repositoryId },
      { maxRequests: 1, batchSize: 2 },
    );
    expect(first).toEqual({ requests: 1, embedded: 2, complete: false });
    expect(await codeEmbeddingCoverage(db, repositoryId, MODELS.embeddingModel)).toEqual({
      embeddedChunks: 2,
      totalChunks: 3,
    });

    // An investigation now reports the partial coverage it searched, then
    // completes the embedding for the next one.
    const issue = await seedIssue();
    answers.push(answer("FILE-src/net/reconnect.ts#L1-L6"));
    const id = await queue(issue.id);
    await drive(id, makeDeps());
    const [run] = await db.select().from(investigations).where(eq(investigations.id, id));
    // The prepare step embedded the last chunk before gathering.
    expect(run!.retrievalStats!.semanticCode).toMatchObject({
      status: "used",
      embeddedChunks: 3,
      totalChunks: 3,
    });

    const second = await syncCodeEmbeddings(
      db,
      gateway,
      repositoryId,
      MODELS.embeddingModel,
      { repositoryId },
      { maxRequests: 1, batchSize: 2 },
    );
    expect(second).toEqual({ requests: 0, embedded: 0, complete: true });
  });

  it("deletes a chunk's vector with the chunk", async () => {
    await seedRepository();
    await syncCodeChunks(db, repositoryId);
    await syncCodeEmbeddings(
      db,
      makeDeps().gateway!,
      repositoryId,
      MODELS.embeddingModel,
      {
        repositoryId,
      },
    );
    await db.delete(codeChunks).where(eq(codeChunks.path, "src/ui/button.tsx"));
    expect(await db.select().from(codeChunkEmbeddings)).toHaveLength(2);
  });
});
