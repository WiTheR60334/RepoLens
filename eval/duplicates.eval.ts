import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, expect, it } from "vitest";

import {
  DEFAULT_CLASSIFY_MODEL,
  DEFAULT_DUPLICATE_MODEL,
  DEFAULT_INVESTIGATION_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  type AiConfig,
} from "@/server/ai/config";
import { createAiGateway } from "@/server/ai/gateway";
import { createGeminiProvider } from "@/server/ai/gemini";
import * as schema from "@/server/db/schema";
import { evalDatasetSchema, validateDataset } from "@/server/triage/evaluation/dataset";
import {
  renderReportMarkdown,
  runDuplicateEvaluation,
} from "@/server/triage/evaluation/harness";

import { createOfflineProvider } from "../tests/helpers/offline-provider";
import { silentLogger } from "../tests/helpers/webhook-request";

/*
 * Duplicate-detection evaluation runner: `npm run eval:duplicates`.
 *
 *   EVAL_PROVIDER=offline (default)  deterministic lexical baseline, no key
 *   EVAL_PROVIDER=gemini             real Gemini; needs GEMINI_API_KEY
 *
 * Needs TEST_DATABASE_URL (a disposable Postgres with pgvector; its public
 * schema is dropped and recreated). Writes eval/reports/<dataset>.<provider>.{json,md}.
 */

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set.");
const providerName = process.env.EVAL_PROVIDER ?? "offline";
const datasetFile = process.env.EVAL_DATASET ?? "eval/datasets/duplicates-v1.json";

const pool = new Pool({ connectionString: url, max: 4 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

it(`evaluates duplicate detection with the ${providerName} provider`, async () => {
  const dataset = evalDatasetSchema.parse(JSON.parse(readFileSync(datasetFile, "utf8")));
  expect(validateDataset(dataset)).toEqual([]);

  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("DROP EXTENSION IF EXISTS vector");
  await migrate(db, { migrationsFolder: "./drizzle" });

  const live = providerName === "gemini";
  const apiKey = process.env.GEMINI_API_KEY;
  if (live && !apiKey) throw new Error("EVAL_PROVIDER=gemini needs GEMINI_API_KEY");
  const models = {
    classifyModel: process.env.GEMINI_CLASSIFY_MODEL || DEFAULT_CLASSIFY_MODEL,
    duplicateModel: process.env.GEMINI_DUPLICATE_MODEL || DEFAULT_DUPLICATE_MODEL,
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
  };
  const config: AiConfig = {
    apiKey: apiKey ?? null,
    ...models,
    investigationModel: DEFAULT_INVESTIGATION_MODEL,
    timeoutMs: 60_000,
    dailyRequestLimit: Number(process.env.EVAL_REQUEST_LIMIT ?? 1_000),
    maxInlineWaitMs: live ? 30_000 : 0,
    maxAttempts: live ? 4 : 1,
  };
  const provider = live
    ? createGeminiProvider({ apiKey: apiKey!, timeoutMs: config.timeoutMs })
    : createOfflineProvider();
  const deps = {
    db,
    gateway: createAiGateway({ db, provider, config, logger: silentLogger().logger }),
    models,
    candidateLimit: Number(process.env.TRIAGE_CANDIDATE_LIMIT ?? 8),
    logger: silentLogger().logger,
    onlyEarlierCandidates: true,
  };

  const report = await runDuplicateEvaluation({
    deps,
    dataset,
    providerLabel: live ? "gemini" : "offline (lexical baseline)",
    // Per-minute limits are waited out; a daily quota stops the run.
    waitUntil: async (until) => {
      const ms = until.getTime() - Date.now();
      if (!live || ms > 120_000) return false;
      await new Promise((resolve) => setTimeout(resolve, Math.max(ms, 0) + 500));
      return true;
    },
    // Gemini answers 503 when overloaded; the production workflow retries a
    // failed step (5 times), so the evaluation does the same.
    stepRetries: live ? 5 : 0,
    stepRetryDelayMs: 20_000,
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total) console.log(`triaged ${done}/${total}`);
    },
  });

  mkdirSync("eval/reports", { recursive: true });
  const base = `eval/reports/${dataset.name}-v${dataset.version}.${live ? "gemini" : "offline"}`;
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  const markdown = renderReportMarkdown(report);
  writeFileSync(`${base}.md`, markdown);
  console.log(markdown);
  expect(report.failures).toEqual([]);
}, 3_600_000);
