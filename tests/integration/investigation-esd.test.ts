import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AiConfig } from "@/server/ai/config";
import { createAiGateway } from "@/server/ai/gateway";
import * as schema from "@/server/db/schema";
import {
  codeChunks,
  githubInstallations,
  investigationEvidence,
  investigations,
  repositories,
  repositoryFiles,
} from "@/server/db/schema";
import {
  analyzeInvestigationStep,
  gatherInvestigationStep,
  prepareInvestigationStep,
  startInvestigation,
  type InvestigationDeps,
} from "@/server/investigation/engine";
import type { HistorySource } from "@/server/investigation/history";
import { buildInvestigationQuery } from "@/server/investigation/query";
import { findMissingReferences } from "@/server/investigation/references";
import type { ModelReport } from "@/server/investigation/report-schema";
import {
  codeSearchTerms,
  keywordHits,
  searchCode,
} from "@/server/investigation/retrieve-code";
import { requestInvestigation } from "@/server/investigation/runs";
import { CHUNKER_VERSION } from "@/server/investigation/versions";
import {
  githubIssueSchema,
  issueSnapshotFromGitHub,
  upsertIssue,
} from "@/server/triage/issues";

import {
  ESD_ISSUE_4,
  ESD_ISSUE_5,
  ESD_ISSUE_5_RUN_3_OUTPUT,
} from "../helpers/esd-fixtures";
import {
  ESD_CHUNK_COUNT,
  ESD_COMMIT_SHA,
  ESD_ISSUE_4_CHUNKS,
  ESD_TERM_DOCUMENT_FREQUENCY,
} from "../helpers/esd-issue-4-chunks";
import { createScriptedProvider } from "../helpers/scripted-provider";
import { silentLogger } from "../helpers/webhook-request";

/*
 * Regression cases from the first production investigations of
 * WiTheR60334/ESD (issues #4 and #5), run against a real Postgres:
 *  - #4: keyword ranking before (evidence-v1) and after (evidence-v2) on a
 *    corpus with the same term statistics as the production index;
 *  - #5: missing references and the stored report end to end.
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

let repositoryId: number;

beforeEach(async () => {
  await pool.query(
    "TRUNCATE investigation_evidence, investigations, code_chunks, repository_files, ai_calls, ai_response_cache, issue_triage_runs, issue_embeddings, issues, audit_log, repositories, github_installations, users RESTART IDENTITY CASCADE",
  );
  const [installation] = await db
    .insert(githubInstallations)
    .values({
      githubInstallationId: 9101,
      accountId: 88,
      accountLogin: "WiTheR60334",
      accountType: "User",
      repositorySelection: "selected",
    })
    .returning();
  const [repo] = await db
    .insert(repositories)
    .values({
      githubRepoId: 6006,
      installationId: installation!.id,
      ownerLogin: "WiTheR60334",
      name: "ESD",
      fullName: "WiTheR60334/ESD",
      visibility: "public",
      defaultBranch: "main",
      htmlUrl: "https://github.com/WiTheR60334/ESD",
      selectedAt: new Date(),
      indexedCommitSha: ESD_COMMIT_SHA,
    })
    .returning();
  repositoryId = repo!.id;
});

async function insertFile(path: string, content: string): Promise<number> {
  const [row] = await db
    .insert(repositoryFiles)
    .values({
      repositoryId,
      path,
      blobSha: `blob-${path}`,
      contentSha256: "x",
      sizeBytes: content.length,
      language: null,
      category: "source",
      lineCount: content.split("\n").length,
      status: "indexed",
      content,
      extractorVersion: 1,
      commitSha: ESD_COMMIT_SHA,
    })
    .onConflictDoNothing()
    .returning({ id: repositoryFiles.id });
  if (row) return row.id;
  const [existing] = await db
    .select({ id: repositoryFiles.id })
    .from(repositoryFiles)
    .where(eq(repositoryFiles.path, path));
  return existing!.id;
}

async function insertChunk(path: string, start: number, end: number, searchText: string) {
  const fileId = await insertFile(path, "(fixture)");
  await db.insert(codeChunks).values({
    repositoryId,
    fileId,
    path,
    blobSha: `blob-${path}`,
    commitSha: ESD_COMMIT_SHA,
    startLine: start,
    endLine: end,
    content: "(fixture)",
    searchText,
    chunkerVersion: CHUNKER_VERSION,
  });
}

/**
 * Rebuilds the ESD #4 corpus: the 55 real chunks with their term counts,
 * then filler chunks so that every term has its production document
 * frequency and the index has 388 chunks. Real chunks are inserted in
 * production's evidence-v2 order, so ties break by ID as they did there.
 */
async function seedEsdIssue4Corpus() {
  const real = [...ESD_ISSUE_4_CHUNKS].sort(
    (a, b) => a.productionRankAfter - b.productionRankAfter,
  );
  for (const chunk of real) {
    const text = Object.entries(chunk.terms)
      .flatMap(([term, count]) => Array<string>(count).fill(term))
      .join(" ");
    await insertChunk(chunk.path, chunk.startLine, chunk.endLine, text);
  }
  const fillerCount = ESD_CHUNK_COUNT - real.length;
  const fillers: string[][] = Array.from({ length: fillerCount }, () => ["unrelated"]);
  let offset = 0;
  for (const [term, df] of Object.entries(ESD_TERM_DOCUMENT_FREQUENCY)) {
    const present = real.filter((chunk) => chunk.terms[term]).length;
    for (let i = 0; i < df - present; i++) {
      fillers[(offset + i) % fillerCount]!.push(term);
    }
    offset += df - present;
  }
  for (const [i, words] of fillers.entries()) {
    await insertChunk(`zz-filler/f${i}.js`, 1, 10, words.join(" "));
  }
}

/** evidence-v1 keyword ranking, kept here only to measure the change. */
async function legacyKeywordRanking(terms: readonly string[]): Promise<string[]> {
  const expr = terms.map((term) => `'${term}'`).join(" | ");
  const result = await db.execute<{ path: string; start_line: number }>(sql`
    select c.path, c.start_line
    from code_chunks c
    where c.repository_id = ${repositoryId}
      and c.search_vector @@ to_tsquery('simple', ${expr})
    order by ts_rank_cd(c.search_vector, to_tsquery('simple', ${expr}), 32) desc, c.id
    limit 40
  `);
  return result.rows.map((row) => `${row.path}#${row.start_line}`);
}

const label = (chunk: { path: string; startLine: number }) =>
  `${chunk.path}#${chunk.startLine}`;
const isReadme = (key: string) => /(^|\/)README\.md#/.test(key);
const isUnrelatedCode = (key: string) =>
  /\/(tools\/carry|src\/api\/client)\.js#/.test(key);

describe("ESD #4: documentation typo ranking", () => {
  it("ranked unrelated carry.js and client.js first before, and README files first after", async () => {
    await seedEsdIssue4Corpus();
    const query = buildInvestigationQuery({ ...ESD_ISSUE_4, comments: [] });
    const terms = codeSearchTerms(query);

    // Before: evidence-v1 rewarded repeated generic words.
    const before = (await legacyKeywordRanking(terms)).filter(
      (key) => !key.startsWith("zz-filler/"),
    );
    // After: evidence-v2, the ranking searchCode uses.
    const hits = await keywordHits(db, repositoryId, terms, 60, { documentation: true });
    const rows = await db.select().from(codeChunks);
    const byId = new Map(rows.map((row) => [row.id, label(row)]));
    const after = hits
      .map((hit) => byId.get(hit.id)!)
      .filter((key) => !key.startsWith("zz-filler/"));

    const rankOf = (list: string[], key: string) => list.indexOf(key) + 1;
    const watched = [
      "react-lab3/tools/carry.js#1",
      "js-lab2/tools/carry.js#1",
      "oauth-lab/src/api/client.js#1",
      "oauth-lab/tools/carry.js#66",
      "react-lab1/README.md#1",
      "react-lab2/README.md#1",
      "react-lab3/README.md#1",
    ];
    console.info(
      "ESD #4 keyword rank before → after:\n" +
        watched
          .map((key) => `  ${key}: ${rankOf(before, key)} → ${rankOf(after, key) || "-"}`)
          .join("\n"),
    );

    // The production problem reproduces with evidence-v1: carry.js first,
    // above every README. (Exact positions differ slightly from production,
    // where ts_rank_cd also saw the real word positions.)
    expect(before[0]).toBe("react-lab3/tools/carry.js#1");
    expect(rankOf(before, "js-lab2/tools/carry.js#1")).toBeLessThan(
      Math.min(...before.filter(isReadme).map((key) => rankOf(before, key))),
    );

    // evidence-v2 puts every React lab README chunk above every carry.js and
    // client.js chunk. (Small READMEs that only say "lab", "react" and
    // "readme", such as react-lab4/mock/README.md, may still rank lower.)
    const reactLabReadmes = after.filter((key) => /^react-lab\d\/README\.md#/.test(key));
    expect(reactLabReadmes).toHaveLength(5);
    const lastReadme = Math.max(...reactLabReadmes.map((key) => rankOf(after, key)));
    const firstUnrelated = Math.min(
      ...after.filter(isUnrelatedCode).map((key) => rankOf(after, key)),
    );
    expect(lastReadme).toBeLessThan(firstUnrelated);
    expect(after.slice(0, 4)).toEqual(
      expect.arrayContaining([
        "react-lab1/README.md#1",
        "react-lab2/README.md#1",
        "react-lab3/README.md#1",
      ]),
    );

    // Same order as production's evidence-v2 run over the real index.
    const production = [...ESD_ISSUE_4_CHUNKS]
      .filter((chunk) => chunk.productionRankAfter > 0)
      .sort((a, b) => a.productionRankAfter - b.productionRankAfter)
      .map(label);
    expect(after.filter((key) => production.includes(key))).toEqual(
      production.filter((key) => after.includes(key)),
    );

    // What the investigation is given: the three React READMEs, no carry.js.
    const excerpts = (await searchCode(db, repositoryId, query, { limit: 10 })).map(
      (hit) => label(hit.chunk),
    );
    expect(excerpts).toEqual(
      expect.arrayContaining([
        "react-lab1/README.md#1",
        "react-lab2/README.md#1",
        "react-lab3/README.md#1",
      ]),
    );
    expect(excerpts.some(isUnrelatedCode)).toBe(false);
  });

  it("does not boost documentation for an issue that is not about documentation", async () => {
    await seedEsdIssue4Corpus();
    const hits = await keywordHits(db, repositoryId, ["readme", "file"], 5, {
      documentation: false,
    });
    const boosted = await keywordHits(db, repositoryId, ["readme", "file"], 5, {
      documentation: true,
    });
    expect(boosted[0]!.score).toBeCloseTo(hits[0]!.score * 1.5, 6);
  });
});

describe("ESD #5: missing references", () => {
  it("reports CorsConfigurationSource and setAllowedHeaders as not found, and finds what exists", async () => {
    const fileId = await insertFile(
      "api-contract/mock/server.js",
      'createServer((req, res) => {\n  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");\n});',
    );
    await db.insert(codeChunks).values({
      repositoryId,
      fileId,
      path: "api-contract/mock/server.js",
      blobSha: "b",
      commitSha: ESD_COMMIT_SHA,
      startLine: 1,
      endLine: 3,
      content: "x",
      searchText:
        "api contract mock server js createserver create server setheader set header",
      chunkerVersion: CHUNKER_VERSION,
    });
    const query = buildInvestigationQuery({ ...ESD_ISSUE_5, comments: [] });
    expect(await findMissingReferences(db, repositoryId, query.namedReferences)).toEqual([
      { kind: "identifier", value: "CorsConfigurationSource" },
      { kind: "identifier", value: "withDefaults" },
      { kind: "identifier", value: "setAllowedHeaders" },
    ]);
    expect(
      await findMissingReferences(db, repositoryId, [
        { kind: "identifier", value: "createServer" },
        { kind: "identifier", value: "set_header" },
        { kind: "path", value: "mock/server.js" },
        { kind: "path", value: "src/main/java/SecurityConfig.java" },
      ]),
    ).toEqual([{ kind: "path", value: "src/main/java/SecurityConfig.java" }]);
  });
});

describe("ESD #5: end to end", () => {
  const MODELS = {
    investigationModel: "test-investigation",
    embeddingModel: "test-embedding",
  };
  const aiConfig: AiConfig = {
    apiKey: "test",
    classifyModel: "c",
    duplicateModel: "d",
    ...MODELS,
    timeoutMs: 1_000,
    dailyRequestLimit: 1_000,
    maxInlineWaitMs: 0,
    maxAttempts: 1,
  };
  const noHistory: HistorySource = {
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

  it("stores the reported failure apart from the unverified Spring Boot hypothesis, at medium confidence", async () => {
    const mock = [
      "// The mock API on its own, like a real backend:  node mock/server.js",
      'import { createServer } from "node:http";',
      'const ORIGIN = "http://localhost:5173";',
      "createServer((req, res) => {",
      '  if (req.method === "OPTIONS") {',
      '    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");',
      "  }",
      "});",
    ].join("\n");
    const check = [
      "// CORS conformance checks",
      'const HINT = "Configure CORS in Spring Security (http.cors(...)).";',
      't.check("X02", "preflight: POST /api/courses with Authorization and Content-Type → allowed", async () => {',
      '  await preflight("/api/courses", "POST", "authorization,content-type");',
      "});",
    ].join("\n");
    await insertFile("api-contract/mock/server.js", mock);
    await insertFile("api-contract/conformance/cors.conf.js", check);
    const { issue } = await upsertIssue(
      db,
      issueSnapshotFromGitHub(
        repositoryId,
        githubIssueSchema.parse({
          id: 99005,
          number: 5,
          title: ESD_ISSUE_5.title,
          body: ESD_ISSUE_5.body,
          state: "open",
          state_reason: null,
          labels: [],
          user: { login: "reporter" },
          html_url: "https://github.com/WiTheR60334/ESD/issues/5",
          comments: 0,
          created_at: "2026-12-18T09:40:00Z",
          updated_at: "2026-12-18T09:40:00Z",
          closed_at: null,
        }),
      ),
    );
    const queued = await requestInvestigation(db, {
      issueId: issue.id,
      requestedByUserId: null,
    });
    if (queued.outcome === "issue_missing") throw new Error("missing");
    const id = queued.run.id;

    const scripted = createScriptedProvider();
    const deps: InvestigationDeps = {
      db,
      gateway: createAiGateway({
        db,
        provider: scripted.provider,
        config: aiConfig,
        logger: silentLogger().logger,
        sleep: async () => {},
      }),
      models: MODELS,
      openHistory: async () => noHistory,
      maxCodeExcerpts: 6,
      logger: silentLogger().logger,
      boundary: () => "feedfacecafebeef",
    };
    for (const step of [
      startInvestigation,
      prepareInvestigationStep,
      gatherInvestigationStep,
    ]) {
      for (;;) {
        const outcome = await step(deps, id, "wf-esd5");
        if (outcome.state === "continue") continue;
        expect(outcome).toEqual({ state: "done" });
        break;
      }
    }

    const [gathered] = await db
      .select()
      .from(investigations)
      .where(eq(investigations.id, id));
    // No triage here, so the names come in the order the issue writes them.
    expect(gathered!.retrievalStats).toMatchObject({
      missingReferences: [
        { kind: "identifier", value: "withDefaults" },
        { kind: "identifier", value: "CorsConfigurationSource" },
        { kind: "identifier", value: "setAllowedHeaders" },
      ],
      indexedFileCount: 2,
    });
    const keys = (
      await db
        .select()
        .from(investigationEvidence)
        .where(eq(investigationEvidence.investigationId, id))
        .orderBy(asc(investigationEvidence.rank))
    ).map((row) => row.evidenceKey);
    const mockKey = keys.find((key) =>
      key.startsWith("FILE-api-contract/mock/server.js"),
    )!;
    const checkKey = keys.find((key) =>
      key.startsWith("FILE-api-contract/conformance/"),
    )!;
    expect(mockKey).toBeDefined();
    expect(checkKey).toBeDefined();

    // Production's answer for investigation 3, pointed at this run's excerpts.
    const answer: ModelReport = JSON.parse(
      JSON.stringify(ESD_ISSUE_5_RUN_3_OUTPUT)
        .replaceAll("FILE-api-contract/mock/server.js#L1-L29", mockKey)
        .replaceAll("FILE-api-contract/conformance/cors.conf.js#L1-L61", checkKey),
    );
    answer.facts = answer.facts.filter(
      (fact) => !fact.evidence_ids[0]!.includes("openapi"),
    );
    answer.relevant_files = [];
    scripted.generateScript.push({ text: JSON.stringify(answer) });
    expect(await analyzeInvestigationStep(deps, id, "wf-esd5")).toEqual({
      state: "done",
    });

    const prompt = scripted.generated.at(-1)!.prompt;
    expect(prompt).toContain(
      "Not found in the indexed repository (checked by RepoLens; their code was not shown to you): identifier withDefaults, identifier CorsConfigurationSource, identifier setAllowedHeaders",
    );

    const [run] = await db.select().from(investigations).where(eq(investigations.id, id));
    const report = run!.report!;
    expect(run!.confidence).toBe("medium");
    expect(report.modelConfidence).toBe("high");
    expect(report.evidenceSufficiency).toBe("partial");
    expect(report.facts.map((fact) => fact.basis)).toEqual([
      "issue_report",
      "repository",
      "repository",
    ]);
    expect(report.hypotheses[0]).toMatchObject({
      support: "issue_report",
      verified: false,
      unverifiedReferences: ["CorsConfigurationSource", "setAllowedHeaders"],
    });
    expect(report.components[0]).toMatchObject({
      name: "CorsConfigurationSource",
      notFoundInRepository: true,
    });
    expect(report.limitations.join("\n")).toContain(
      "not found in the indexed repository (2 files at commit 90db6fb)",
    );
    expect(run!.validatorVersion).toBe("citations-v2");
    expect(run!.retrievalVersion).toBe("evidence-v2");
  });
});
