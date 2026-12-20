# RepoLens project plan

RepoLens: _Investigate smarter. Resolve faster._ A repository intelligence and issue investigation platform.

The full architecture and roadmap were approved on 17 Dec 2026 ("RepoLens architecture and implementation plan"). This file tracks progress against it. Each stage ends with lint, format check, type check, unit tests, integration tests and a production build passing, and waits for approval before the next stage starts.

The approved plan numbered repository bootstrap as Stage 0 and the database foundation as Stage 1. Both are delivered together here as **Stage 1: Project foundation**.

On 18 Dec 2026 intelligent issue triage was requested as Stage 4, so it swapped places with code search (originally Stage 4, now Stage 6). The other stage numbers are unchanged.

On 19 Dec 2026 the AI investigation engine was requested as Stage 5. It pulls the investigation engine forward from Stage 7, together with the parts of history and correlation (old Stage 5) and code retrieval (Stage 6) that an investigation needs. Semantic code search with embeddings stays in Stage 6.

**Numbering change, 20 Dec 2026.** The engineering intelligence dashboard was requested as Stage 6. Until then, Stage 6 meant semantic code search (see the Stage 5 notes above and "Code ranking" in ARCHITECTURE.md, which say "semantic code search is Stage 6"). The dashboard is the approved plan's Stage 9 (engineering insights), so the two swap: **Stage 6 is now the engineering intelligence dashboard and semantic code search moves to Stage 9**. Mentions of "Stage 6" in the Stage 4 and Stage 5 sections below were written before the swap and mean semantic code search. Please confirm the new order or say where semantic code search should go.

**Eight stages, 20 Dec 2026.** The work is now numbered in eight stages: 1 foundation, 2 GitHub integration, 3 indexing, 4 triage, 5 investigation, 6 insights dashboard, 7 human review and feedback, 8 final testing, security and deployment. Mapping from the ten-stage table used until now: old 8 (human review and feedback) is **Stage 7**; old 10 (demo, evaluation and hardening) is **Stage 8**. Old 7 (history and correlation beyond Stage 5) and old 9 (semantic code search with embeddings) have no stage in the eight-stage plan; they are listed below as unscheduled until you place them. Earlier sections keep the numbers they were written with.

## Status

| Stage | Scope                                    | Status                               |
| ----- | ---------------------------------------- | ------------------------------------ |
| 1     | Project foundation                       | **Complete, merged 18 Dec 2026**     |
| 2     | GitHub integration                       | **Complete, verified on production** |
| 3     | Repository indexing engine (durable)     | **Complete, live on production**     |
| 4     | Intelligent issue triage                 | **Complete, merged 18 Dec 2026**     |
| 5     | AI investigation engine                  | **Complete, merged 20 Dec 2026**     |
| 6     | Engineering intelligence dashboard       | **Complete, merged 20 Dec 2026**     |
| 7     | Human review and feedback                | **In review**                        |
| 8     | Final testing, security and deployment   | **In review**                        |
| –     | History and correlation (beyond Stage 5) | **In review** (see below)            |
| –     | Code search: semantic (embeddings)       | **In review** (see below)            |

Stage 3 was requested on 18 Dec 2026 as the repository indexing engine. It merges the approved plan's Stage 3 (durable workflow dispatch, used here by indexing) with the fetch, filter, diff and store half of its Stage 4. Chunking, embeddings (D5) and retrieval are now Stage 4; turning `issues` events into workflow runs moves with them, since triage needs search first.

## Stage 1: Project foundation

### Completed

- [x] Next.js 16.5 App Router app with TypeScript (create-next-app recommended defaults: Turbopack, Cache Components, Partial Prefetching)
- [x] Tailwind CSS v4 and shadcn/ui (base-nova style on Base UI); components: button, card, badge, sheet, separator, skeleton
- [x] Folder structure from the approved plan: `app/` routes, `src/server` (server-only domain code), `src/components`, `src/lib` (client-safe), `drizzle/`, `tests/`
- [x] Drizzle ORM 0.45 with node-postgres and `@vercel/functions` `attachDatabasePool`, the connection method Neon recommends for Vercel Fluid compute
- [x] Database client with a lazily created, hot-reload-safe pool and an idle-error handler
- [x] `GET /api/health`: database reachability and latency, 200 or 503, `Cache-Control: no-store`, no connection details exposed
- [x] Zod validation: environment schema, health response contract
- [x] Environment validation in `src/server/env.ts`, enforced at server start through `instrumentation.ts`; errors name the variable, never the value
- [x] `.env.example` with names only (a unit test checks it has no values and covers the schema)
- [x] Initial migrations: `0000_enable_pgvector`, `0001_create_audit_log`, `0002_audit_log_append_only` (trigger rejects UPDATE and DELETE)
- [x] ESLint 10 flat config (Next core-web-vitals + TypeScript + Prettier), with rules that block server imports and `process.env` reads in client-safe code
- [x] Prettier
- [x] TypeScript strict mode plus `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`
- [x] Vitest 5 with `unit` and `integration` projects
- [x] Structured JSON logger with key-based secret redaction
- [x] Responsive dashboard shell: sidebar from the `md` breakpoint, slide-out menu below it, overview page with honest empty states and a live system status card
- [x] Landing page
- [x] GitHub Actions CI workflow (lint, format, types, unit, integration against pgvector Postgres 18, build)
- [x] `PROJECT_PLAN.md`, `ARCHITECTURE.md`, `README.md`

### Verified

| Check                          | Result                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `npm run lint`                 | Pass, 0 warnings                                                                        |
| `npm run format:check`         | Pass                                                                                    |
| `npm run typecheck`            | Pass                                                                                    |
| `npm test`                     | 37 unit tests pass                                                                      |
| `npm run test:integration`     | 7 tests pass against local Postgres 16 + pgvector 0.6 (migrations, trigger, health)     |
| `npm run build`                | Pass with no env vars set; `/dashboard` is partially prerendered, `/api/health` dynamic |
| `npm run db:migrate`           | Applies all three migrations to an empty database                                       |
| `next start` with no env       | Boot fails with `DATABASE_URL: is required`                                             |
| `next start` with database     | `/api/health` 200 `{"status":"ok"...}`; dashboard shows "Connected"                     |
| `next start`, database stopped | `/api/health` 503 `reason: "unreachable"`; dashboard shows "Unavailable"; pool recovers |

After the repository was attached: GitHub Actions passed on PR 1 and on `main` (including the integration tests against `pgvector/pgvector:pg18`), and the Vercel preview and production builds succeeded.

### Not verified in this stage

- **Neon itself.** No Neon credentials were available, so the health check and migrations were tested against a local Postgres with pgvector, not against Neon.
- **Live health on Vercel.** Preview and production deployments build successfully; `/api/health` on them depends on `DATABASE_URL` being set in Vercel and was not checked from the build environment.

### Deferred, with reason

- `users`, `accounts`, `sessions`, `repositories`, `github_installations` tables move to Stage 2, because the auth library (decision D2) defines the user and session tables.

## Stage 2: GitHub integration

Scope as requested on 18 Dec 2026: GitHub App install flow, callback with secure state validation, installations and repositories in Neon, installation tokens, repository selection, webhook endpoint with signature verification, `issues`, `push`, `installation` and `installation_repositories` events stored and processed idempotently, error and rate-limit handling, minimum permissions, and a separate public repository demo. This pulls webhook intake forward from the approved plan's Stage 3; Stage 3 is now the durable part (outbox, Vercel Workflow dispatch, retry of pending events). Sign-in (D2) is included because the install flow and D3 both need a signed-in user.

### Completed

- [x] GitHub sign-in with Better Auth and a GitHub OAuth App (`read:user`, `user:email` only); database sessions; tokens encrypted at rest (D2)
- [x] Migration `0003_github_integration`: `users`, `accounts`, `sessions`, `verifications`, `github_installations`, `user_installations`, `repositories`, `webhook_deliveries`
- [x] GitHub App install flow: `/api/github/install` → GitHub → `/api/github/installation-callback` → GitHub user authorization → `/api/github/authorize-callback`
- [x] Secure state: HMAC-signed, 15-minute expiry, bound to user, purpose and an HttpOnly nonce cookie; a second state carries the installation ID
- [x] Installation ownership proven with a short-lived GitHub App user token (`/user` and `/user/installations`), then revoked; `installation_id` is never trusted on its own
- [x] Installation tokens from `@octokit/auth-app`, cached in memory, always narrowed to read-only permissions (and to one repository for selection)
- [x] Repository selection on `/repos`: re-reads the repository from GitHub, public and not archived only (D1), enforced again by a database CHECK; link to change App access on GitHub
- [x] `POST /api/webhooks/github`: HMAC-SHA256 verification on raw bytes in constant time, delivery-ID claim with `ON CONFLICT DO NOTHING`, guarded reclaim of failed or abandoned deliveries, handler and status in one transaction
- [x] Handlers for `installation` (created, deleted, suspend, unsuspend, new_permissions_accepted), `installation_repositories`, `push` (default-branch head) and `issues` (recorded for tracked repositories)
- [x] Private repositories (D1): payloads not stored, never selectable, deselected if they turn private
- [x] Rate limits: GitHub headers parsed into typed errors (primary and secondary), at most one short in-request retry, `429` with `Retry-After` from the demo API
- [x] Public demo (`/demo`, `/api/demo/repository`): URL validation and normalization, metadata plus one page of open issues, user token when signed in (D3) or anonymous, quota and reset time shown, short anonymous cache, no database or App code (enforced by a test)
- [x] `docs/github-app.md`: exact OAuth App and GitHub App settings, permissions and events
- [x] Navigation: Repositories and Public demo are live; Settings now points at Stage 8 (approval settings). Removed from the menu on 20 Dec 2026, see "Dashboard UI polish"

### Verified

| Check                      | Result                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run lint`             | Pass, 0 warnings                                                                                                                                                                                                         |
| `npm run format:check`     | Pass                                                                                                                                                                                                                     |
| `npm run typecheck`        | Pass                                                                                                                                                                                                                     |
| `npm test`                 | 156 unit tests pass                                                                                                                                                                                                      |
| `npm run test:integration` | 31 tests pass against local Postgres 16 + pgvector                                                                                                                                                                       |
| `npm run build`            | Pass with no env vars set; `/repos` and `/demo` partially prerendered, all API routes dynamic                                                                                                                            |
| `next start`, webhooks     | Signed `installation` delivery stored; same delivery again → `duplicate`; wrong secret → 401; `ping` → skipped                                                                                                           |
| `next start`, install flow | With a session: install redirects to GitHub with state and cookie; valid state → GitHub authorization; missing cookie or edited state → `invalid_state`; fake code → GitHub refuses the exchange → `verification_failed` |
| `next start`, sign-in      | Better Auth builds the GitHub authorize URL with `read:user user:email` and a state cookie                                                                                                                               |
| `next start`, demo         | Anonymous lookup of `octocat/Hello-World` returned metadata and 30 issues with quota shown; earlier, the sandbox's shared IP quota was used up and the page reported `rate_limited` with the reset time                  |

### Not verified in this stage

- **A real GitHub App and OAuth App.** None are registered yet, so the full round trip (real install, real user authorization, real webhook deliveries from GitHub) has not run. Everything up to GitHub's boundary was exercised, and GitHub-side calls are covered by tests with fakes.
- **Neon.** Migration `0003` was applied to local Postgres only. It has not been run on any Neon branch; production needs it before this code is deployed with GitHub variables set.
- **Sign-in with a real GitHub account**, for the same reason as the first point.

### Deferred, with reason

- Outbox, workflow dispatch, admin "retry pending events": Stage 3, as planned.
- Comment-write token: Stage 8, together with approval records. The App registration includes Issues: write so it need not be re-approved later, but no code mints a write token.
- `repository` webhook event (publicized/privatized): not requested; visibility is re-checked at selection and refreshed from `push` and `issues` events, and Stage 4 re-checks before indexing.
- Deleting GitHub-derived data on uninstall: repositories are marked removed; there is no indexed data to delete until Stage 4.

## Stage 3: Repository indexing engine

Scope as requested on 18 Dec 2026: repository metadata and default branch, tree and source files, pagination and large repositories, exclusion of binaries, generated output, dependencies and oversized files, content extraction, file paths with content hashes and commit SHAs, incremental indexing that detects added, modified and deleted files and skips unchanged ones, status and progress in Postgres, durable Vercel workflows, retries, API limits and partial failures, safe resumption after interruptions, configurable size and type limits, unit and integration tests, and proof that indexing an unchanged repository twice does no duplicate work.

### Completed

- [x] Migration `0004_repository_indexing` (additive only): `index_runs`, `index_run_files`, `repository_files`, and seven metadata columns on `repositories`
- [x] Vercel Workflow SDK 5.13 (`workflow`, `withWorkflow` in `next.config.ts`): `indexRepositoryWorkflow` with five durable steps (start, plan, fetch batch, finalize, fail)
- [x] Metadata and default branch re-read from GitHub at the start of every run (by repository ID, so renames are followed); D1 checked again: a repository that turned private is deselected and its index deleted
- [x] The run pins one commit and its root tree; blobs are fetched by SHA, so a push during a run cannot mix two versions
- [x] Tree listing in one recursive request; when GitHub truncates it (over 100,000 entries or 7 MB), the tree is walked subtree by subtree, never descending into excluded directories; hard cap of 2,000 listing requests
- [x] Filtering before any download: 46 excluded directory names (dependencies, build output, caches, VCS), 19 lock files, minified, bundled, source-map and code-generated file names, secret files (`.env*`, keys) never read, an extension allowlist of about 90 types, empty files, and a size limit
- [x] Content checks after download: binary (any NUL byte), invalid UTF-8, minified (long average and longest lines), generated (`@generated`, `DO NOT EDIT`, ... in the header). These are stored as `skipped` rows without content so they are never downloaded again
- [x] Extraction: BOM removed, line endings normalized to LF, SHA-256 of the text, line count, language and category (source, test, config, docs)
- [x] Limits, all configurable: 256 KiB per file, 5,000 files and 50 MiB per repository (kept in priority order: source, tests, config, docs; shallow paths first), 50 files per step, 4 parallel downloads, 500 GitHub requests per hour held in reserve; extra or removed extensions and extra excluded directories
- [x] Incremental indexing by Git blob SHA against the stored index: added, modified, deleted, unchanged; a file is downloaded only when its blob changed. Renamed or copied files reuse stored content instead of downloading. An extractor version on each row re-processes files when the extraction rules change
- [x] Progress in Postgres: phase, counts (in tree, excluded, over limit, added, modified, deleted, unchanged, to fetch, indexed, skipped, failed), bytes, GitHub requests, rate-limit wait, error code
- [x] Resumable by design: the work list is stored when a run is planned; each batch commits its files and progress in one transaction; every step is idempotent; a workflow run ID is the lease, so a replacement driver continues from the stored phase and a superseded one stops without writing
- [x] Rate limits: a primary or secondary limit pauses the run with a durable `sleep()` until GitHub's reset (no compute while waiting), keeping what the batch already fetched; the run also pauses before it eats into the reserve
- [x] Failures: transient errors are retried by Octokit (2 retries) and per file (3 attempts) and by the workflow step (5 retries); a whole batch failing (an outage) retries the step without using up file attempts; files GitHub cannot serve are recorded as failed and retried by the next run; permanent problems (private, archived, uninstalled, suspended, tree too large) fail the run with a code shown in the UI
- [x] Triggers: tracking a repository, a push to a tracked repository's default branch (webhook, dispatched after the delivery commits), "Index now" / "Retry" on `/repos`, and a daily catch-up at `/api/cron/indexing` (Vercel Cron, `CRON_SECRET`) that resumes stalled runs and queues repositories behind their last push
- [x] One active run per repository (partial unique index); a push during a run queues one follow-up run when the first completes
- [x] Index deleted when the App loses access (uninstall, repository removed) or a repository stops being public (D1). Untracking cancels the run but keeps the index, so tracking again is incremental
- [x] `/repos` shows each tracked repository's state (queued, progress `n/total`, rate-limit wait with resume time, indexed commit with file counts and changes, failure reason) and refreshes itself while a run is active
- [x] `GITHUB_API_URL` (optional) for GitHub Enterprise Server or a local fake GitHub

### Verified

| Check                                | Result                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`                       | Pass, 0 warnings                                                                                                                                                                                                                                                                                         |
| `npm run format:check`               | Pass                                                                                                                                                                                                                                                                                                     |
| `npm run typecheck`                  | Pass                                                                                                                                                                                                                                                                                                     |
| `npm test`                           | 252 unit tests pass (filters, extraction, diff, tree walk, step order, GitHub source over HTTP, status text, env)                                                                                                                                                                                        |
| `npm run test:integration`           | 57 tests pass against local Postgres 16 + pgvector, 26 of them new for indexing                                                                                                                                                                                                                          |
| `npm run build`                      | Pass; the workflow compiles (`1 workflow`) and adds `/.well-known/workflow/v1/flow`                                                                                                                                                                                                                      |
| Real workflow runtime, first index   | `next start` with the local Workflow world, a fake GitHub serving this repository over HTTP, and the real App token flow: 122 files listed, 4 excluded, 118 indexed in about 3 s, 121 GitHub requests                                                                                                    |
| **Same unchanged repository, twice** | Signed `push` webhook with the same head: run completed with 118 unchanged, **0 files downloaded, 0 rows written, 3 GitHub requests** (metadata, branch, tree). Also an integration test: identical rows, IDs and timestamps after the second run                                                        |
| Incremental change                   | 2 modified, 1 added, 1 deleted, 1 renamed: 4 files to fetch, 3 downloaded (rename reused), deleted and old path removed                                                                                                                                                                                  |
| Rate limit in a real run             | Fake GitHub returned 403 with `x-ratelimit-remaining: 0`: the batch kept its finished file, the workflow slept 26 s until the reset and completed                                                                                                                                                        |
| **Process killed mid-run**           | Server killed with 20 of 80 files committed. After the lease went stale, the catch-up endpoint re-dispatched the run to a new workflow: it continued from the stored work list, downloaded the remaining 60 (plus the 4 lost in flight), never re-listed the tree, and completed. No file was duplicated |
| `/repos`                             | "Index now" queued a run, the row showed `Indexing n/80 files` and refreshed to `Indexed 91aafbf · 198 files · 0 added, 80 changed`                                                                                                                                                                      |

### Not verified in this stage

- **Vercel's managed Workflow world.** The workflow ran on the local world only. On Vercel it needs Project Settings → Environment Variables → **"Enable access to System Environment Variables"** turned on (Workflow reads `VERCEL_DEPLOYMENT_ID`); without it every run fails. I could not read that setting through the API.
- **Real GitHub.** Indexing ran against a fake GitHub API built from a real Git repository (same endpoints, rate-limit headers and token minting). The first real run should be checked on a preview deployment with ESD.
- **Neon.** Migration `0004` was applied to local Postgres only.

### Needs your approval before merge

- **Apply migration `0004_repository_indexing` to Neon production** (and development). It only adds tables and nullable columns, so the current production code keeps working with it applied.
- **Set `CRON_SECRET`** in Vercel (production) for the daily catch-up; without it the endpoint answers 503 and everything else works.
- **Turn on system environment variables** in the Vercel project, as above.

### Deferred, with reason

- Chunking, embeddings (D5) and retrieval: Stage 4, which needs the D5 decision.
- Turning `issues` deliveries into workflow runs: Stage 4/6, when there is something to run (search, then triage).
- An admin view of individual runs and failed files: the data is stored (`index_runs`, failed `index_run_files` rows); a page for it can come with Stage 10 hardening.
- Per-repository ignore files (for example a `.repolensignore`): not requested; the global settings cover it for now.

## Stage 4: Intelligent issue triage

Scope as requested on 18 Dec 2026: classify issues (bug, feature request, documentation, question, other); extract a summary, symptoms, relevant components, error messages and a suggested priority; embed issue text with Gemini and store vectors in pgvector; find duplicates by combining vector similarity, keyword search and metadata; have Gemini judge whether candidates are really related; return ranked results with explanations; let people confirm or reject suggestions; never close or merge issues automatically; track model and prompt versions; handle provider errors and quota limits; cache where it helps; include an insufficient-evidence state; and measure precision and recall on an evaluation dataset.

### Completed

- [x] Migration `0005_issue_triage` (additive only): `issues` (with a generated full-text `search_vector`), `issue_embeddings` (`vector(768)`), `issue_triage_runs`, `duplicate_suggestions`, `duplicate_reviews`, `ai_calls`, `ai_response_cache`, and five nullable issue-sync columns on `repositories`
- [x] Gemini through `@google/genai`, behind a small provider interface so tests use scripted or offline providers. Defaults, each overridable by environment variable: `gemini-3.5-flash-lite` to classify and to judge duplicates (Gemini 3.8 Flash allows only about 20 requests a day on the free tier), `gemini-embedding-001` at 768 dimensions, L2-normalised (D5)
- [x] One AI gateway for every model call. It records each call in `ai_calls` (purpose, model, prompt version, input hash, tokens, latency, outcome), caches answers by hash of model, prompt version and input, enforces a rolling daily request budget (`AI_DAILY_REQUEST_LIMIT`, default 500), validates structured output against a Zod schema with one repair attempt, and retries transient errors with backoff
- [x] Provider errors are classified: rate limit (uses Gemini's `RetryInfo` delay), daily quota (waits until the quota resets at midnight Pacific time), capacity, timeout, network, safety block, invalid output, and permanent errors (bad key, unknown model, bad request). A wait longer than a few seconds pauses the durable workflow with `sleep()` and the run shows "waiting for quota" with the resume time; permanent errors fail the run with a code
- [x] Classification with structured extraction. Error messages the model quotes are kept only if they appear in the issue text. Secrets that look like tokens are redacted before any text reaches the model, and issue text is fenced as untrusted input in every prompt
- [x] Hybrid retrieval: pgvector cosine distance, Postgres full-text search (title weighted above body), and exact error-message matches, fused with reciprocal rank fusion plus small boosts for shared specific labels and components. The top 8 candidates go to the judge
- [x] Gemini judgement for each candidate: `duplicate`, `related`, `not_related` or `insufficient_evidence`, with confidence, an explanation, shared signals and differences. The judge never sees the similarity scores. Code decides the final order and the overall finding: a low-confidence "duplicate" is shown as "related", candidates the model skipped are "insufficient evidence", and a vague issue is "insufficient evidence" rather than "no duplicates"
- [x] **Insufficient-evidence state** at two levels: per suggestion, and for the whole issue when it does not say enough to compare
- [x] Versions stored on every run: pipeline, classification model and prompt, duplicate model and prompt, embedding model, retrieval version. An unchanged issue under the same versions is not triaged again; a new prompt or model version makes it eligible for a re-run
- [x] Caching: embeddings are reused while an issue's text is unchanged (re-embedding only changed issues), model answers are cached by input hash, and an unchanged issue is not re-triaged
- [x] Triggers: an issue opened, edited (title or body changed) or reopened in a tracked repository, and "Triage now" / "Re-run" on the issue page. Tracking a repository imports its existing issues (up to `TRIAGE_MAX_ISSUES_PER_REPOSITORY`, default 500, newest first, pull requests skipped) so they can be found as duplicates; they are embedded but not classified or judged until someone asks, so the first import does not spend the daily budget. The daily cron resumes stalled triage runs and imports issues updated since the last sync
- [x] Durable workflows `triageIssueWorkflow` and `syncRepositoryIssuesWorkflow`, using the Stage 3 pattern: the run row is the outbox, the workflow run ID is the lease, one active run per issue, and every step is idempotent
- [x] Human review on `/repos/[id]/issues/[number]`: Confirm duplicate, Not a duplicate, or Undo for each suggestion, with an optional note. Decisions are stored per issue pair, survive re-runs, and are written to the audit log. **Nothing is changed on GitHub**: no labels, comments, closing or merging
- [x] Issue list at `/repos/[id]/issues` with category, priority and duplicate finding, and an "Issues and triage" link on each tracked repository
- [x] Evaluation dataset `eval/datasets/duplicates-v1.json`: 52 hand-written issues for a fictional project, with gold categories, 10 duplicate groups (16 duplicate pairs), 5 related-but-different pairs, 14 hard negatives (similar words, different problem) and 4 vague issues
- [x] Evaluation harness (`npm run eval:duplicates`) that runs the real pipeline issue by issue in creation order, comparing each issue only with earlier ones, and reports pair precision, recall and F1, retrieval recall@k, MRR, hard-negative and related false positives, a similarity-only threshold baseline, insufficient-evidence precision and recall, and classification accuracy. A manual GitHub Actions workflow ("Duplicate detection eval") runs it against real Gemini

### Verified

| Check                       | Result                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`              | Pass, 0 warnings                                                                                                                                                                                                                                                                                                             |
| `npm run format:check`      | Pass                                                                                                                                                                                                                                                                                                                         |
| `npm run typecheck`         | Pass                                                                                                                                                                                                                                                                                                                         |
| `npm test`                  | 358 unit tests pass, 106 new (review notices, last-sync text, confusion matrix, response schema sent to Gemini, error classification, Gemini provider over HTTP, text normalisation and redaction, fusion and ranking, metrics, step driver, display)                                                                        |
| `npm run test:integration`  | 89 tests pass against local Postgres 16 + pgvector, 32 new for triage                                                                                                                                                                                                                                                        |
| `npm run build`             | Pass; three workflows compile; both issue pages partially prerendered                                                                                                                                                                                                                                                        |
| Full pipeline               | Webhook `issues.opened` → run queued → embed, classify, retrieve, judge → completed with versions recorded; AI calls logged in order                                                                                                                                                                                         |
| Unchanged and cached        | Same issue again → `unchanged`, no run. Forced re-run → 0 provider calls, 2 cache hits. Editing one issue re-embeds only that issue                                                                                                                                                                                          |
| Provider failures           | Rate limit → run waits with resume time, then completes. Daily quota → waits until reset. Budget exhausted → waits. Transient errors retried. Invalid JSON → one repair, then classification marked degraded. Judge blocked → candidates "insufficient evidence". Bad key → run fails with `auth`. No key → `not_configured` |
| Insufficient evidence       | Vague issue → overall `insufficient_evidence`                                                                                                                                                                                                                                                                                |
| Reviews                     | Confirm, reject, undo; stored per pair and audited; users without access to the repository are refused                                                                                                                                                                                                                       |
| Offline evaluation baseline | Hashing embedder and word-overlap judge (no Gemini): retrieval recall@8 **100%**, recall@3 93.8%, MRR 1.0. Strict duplicate precision 45.5%, recall 31.3%. Report in `eval/reports/lumen-duplicates-v1.offline.md`                                                                                                           |
| **Gemini evaluation**       | See "Gemini evaluation" below                                                                                                                                                                                                                                                                                                |
| Neon                        | Migration `0005` applied to production, development and this PR's preview branch in one transaction each and recorded in Drizzle's journal; production's new tables, columns and indexes match the local test database                                                                                                       |

The offline numbers measure the retrieval stage and give a floor for the judge. They are not the Gemini results.

### Manual tests on production (18 Dec 2026, WiTheR60334/ESD)

| Check                         | Result           | Evidence                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Classification and extraction | **Pass**         | #2 → bug, medium, with summary, symptoms and components; #4 → documentation, low, with missing information listed; #5 → bug, medium, components `api-contract`, `CORS group (X02)`, `CorsConfigurationSource`, and the error line quoted verbatim                                                                  |
| Duplicate found               | **Pass**         | #3 → `likely_duplicate`; candidate #2 judged `duplicate`, high confidence, cosine 0.953, keyword rank 1                                                                                                                                                                                                            |
| Insufficient evidence         | **Pass**         | #4 (vague typo report) → `insufficient_evidence`, though both candidates were judged `not_related` with high confidence: the issue itself was too thin                                                                                                                                                             |
| **Negative test**             | **Pass**         | #5, a detailed CORS bug unrelated to the React matrix issues: 4 candidates retrieved (#2, #1, #3, #4), all judged `not_related` with high confidence → **`no_duplicates`**. The unrelated candidates had cosine similarity 0.78 to 0.83, which a similarity cut-off would have flagged; no thresholds were changed |
| Confirm stored and audited    | **Pass**         | `duplicate_reviews` row 1: issue #3 → #2 `confirmed`; `audit_log` rows 8 and 9 `duplicate.confirmed` by the signing-in user                                                                                                                                                                                        |
| Confirm persists on refresh   | **Pass**         | The page reads the review from `duplicate_reviews` on every request (`getIssueTriage`); the row is in the database, and re-runs keep it (integration test)                                                                                                                                                         |
| Nothing changed on GitHub     | **Pass**         | GitHub API: #1 to #4 open, no labels, no comments, `updated_at` equal to `created_at` (all before the 09:35 confirmation). RepoLens has no code that writes to issues; the only issue call is `GET /repositories/{id}/issues`                                                                                      |
| Undo                          | **Pass (tests)** | Integration test: confirm → reject → undo (clears the row) → each writes `duplicate.confirmed` / `rejected` / `cleared` with the previous decision. Not clicked on production, to keep your confirmation                                                                                                           |
| Retries in production         | **Pass**         | Run for #5: classify and judge each got HTTP 503 once and succeeded on the retry (`ai_calls`)                                                                                                                                                                                                                      |

**Bug found and fixed:** the confirmation was recorded twice in the audit log 0.7 s apart (rows 8 and 9), a double-submitted form. Reviews of one issue are now serialised and a repeated decision records nothing (`review_unchanged`); covered by an integration test with two concurrent confirmations.

**"Last sync: Never":** expected behaviour, not a database fault. ESD was tracked at 05:56, before Stage 4 was deployed, so no full sync ran until the Sync issues click at 09:37:10 (`repositories.issues_synced_at` is set to that time; issue #1 was imported by it). Issues #2 to #5 arrived by webhook, which is not a sync. The page now says "Last full sync" and explains this when no full sync has run.

### Gemini evaluation

Method: `npm run eval:duplicates` with `EVAL_PROVIDER=gemini` in the "Duplicate detection eval" GitHub workflow (secret `GEMINI_API_KEY`), on `eval/datasets/duplicates-v1.json` (52 issues, 16 duplicate pairs, 5 related pairs, 14 hard negatives, 4 vague issues), unchanged since it was written. Each issue is triaged with the production code in creation order against earlier issues only. Models: Flash-Lite for classification and judging, `gemini-embedding-001` at 768 dimensions. Reports are in `eval/reports/gemini-runs/`.

| Run                                                     | Issues scored | Recall@8 | Precision | Recall    | F1        | Notes                                                                                                     |
| ------------------------------------------------------- | ------------- | -------- | --------- | --------- | --------- | --------------------------------------------------------------------------------------------------------- |
| Offline stand-in (hashing embedder, word-overlap judge) | 52/52         | 100%     | 45.5%     | 31.3%     | 37.0%     | Deterministic; 2 hard negatives and 1 related pair called duplicates                                      |
| Gemini run 2 (08:58 UTC)                                | **52/52**     | 100%     | **100%**  | **62.5%** | **76.9%** | Complete; 0 false duplicates; the 6 missed pairs were all "related"                                       |
| Gemini run 3 (09:44 UTC)                                | 49/52         | 93.8%    | 91.7%     | 68.8%     | 78.6%     | 3 issues lost to repeated HTTP 503 (model overloaded); one gold pair (#47 → #25) unscored for that reason |
| Gemini run 4 (09:59 UTC)                                | 37/52         | n/a      | n/a       | n/a       | n/a       | Invalid: the daily Flash-Lite quota ran out after issue #37                                               |

Run 3 confusion matrix (pair label × verdict; "not retrieved" includes the 3 failed issues):

| Label                   | duplicate | related | not related | insufficient evidence | not retrieved |
| ----------------------- | --------- | ------- | ----------- | --------------------- | ------------- |
| duplicate (16)          | 11        | 4       | 0           | 0                     | 1             |
| related (5)             | 1         | 3       | 1           | 0                     | 0             |
| hard negative (14)      | 0         | 1       | 11          | 1                     | 1             |
| unlabelled judged pairs | 0         | 11      | 305         | 9                     | n/a           |

Run 3 usage: 101 successful requests (52 classify, 48 judge, 1 embedding batch), 102,367 input and 52,572 output tokens; 70 failed attempts (56 HTTP 503 "unavailable", 14 rate limited), all retried except the 3 issues above. Classification accuracy 90.4% in runs 2 and 3; vague issues flagged with recall 100%.

Similarity alone is not enough: on run 3's data the best cosine threshold, chosen on the test set itself, reaches F1 81.5% only by being tuned on the answers; at a fixed 0.80 it has 30% precision.

Limitations: one synthetic dataset of 52 issues written for this project, so the numbers have wide error bars (one pair moves recall by 6 points); the free tier's per-minute and daily limits and frequent 503s make runs slow and sometimes incomplete; model answers vary slightly between runs (temperature 0 is not fully deterministic), as runs 2 and 3 show.

### Known limitations

- **Shared quota.** The evaluation workflow uses the same key, and so the same daily free quota, as production. Run 4 used up today's Flash-Lite quota, so new issues on production wait for the reset at 08:00 UTC (13:30 IST); they are not lost. A separate key or project for CI avoids this.
- **Free tier.** About 500 Flash-Lite requests a day and frequent 503s at busy times. Each new issue costs 2 to 3 requests.
- Recall: about a third of true duplicates are labelled "related" rather than "duplicate" (a low-confidence "duplicate" is shown as "related" by design). They are still shown to the reviewer.
- Older issues imported by a full sync are embedded and searchable but not classified until someone presses Triage now.
- The issue pages were tested by you on production; I have not clicked through them myself.

### Outstanding bugs

None known. The double-submit audit entry above is fixed in this change.

### Found by the first Gemini run, and fixed

- Gemini rejected the judge's response schema with HTTP 400 "too many states for serving" (nested arrays with length, count and pattern limits). The schema sent to the model now leaves out those limits; Zod still validates the answer and clips long text and lists instead of rejecting it. Candidate IDs are checked in code.
- `gemini-3.8-flash`'s free daily quota (about 20 requests) is too small for judging; the default is now `gemini-3.5-flash-lite` (about 500 a day). `GEMINI_DUPLICATE_MODEL` overrides it.

### Done before merge, with your approval (18 Dec 2026)

- Migration `0005_issue_triage` applied to Neon production, development and preview.
- `GEMINI_API_KEY` set in Vercel and as a GitHub Actions secret.

### Deferred, with reason

- Posting results back to GitHub (labels, comments): not requested, and the request rules out closing or merging. Suggestions stay in RepoLens until a person acts.
- Using confirmed and rejected reviews to tune retrieval or prompts: Stage 8 (human review and feedback). The decisions are stored for it.
- An HNSW vector index: an exact scan is fast at a few thousand issues per repository; the 768-dimension column fits an HNSW index when it is needed.
- Triage in demo mode: needs D4.

## Stage 5: AI investigation engine

Scope as requested on 19 Dec 2026: investigate an issue using its description and comments, relevant source files, related and resolved historical issues, pull requests, commits and code changes, with a retrieval-augmented pipeline (understand the issue, identify components, retrieve related issues with vector and keyword search, retrieve source files, commits and pull requests, assemble evidence with stable IDs, send it to Gemini, generate a structured report, validate citations, save the investigation). The report has a problem summary, components, root-cause hypotheses, supporting evidence, files and line ranges, related incidents, related commits and PRs, next debugging steps, and confidence and limitations. Never invent paths, lines, commits or PRs; verify every citation server-side; separate hypotheses from facts; say when evidence is insufficient; treat repository content as untrusted and defend against prompt injection; keep investigation history and model versions; test evidence validation and incorrect citations; never modify code or create PRs.

"When a user opens an issue" is read as: a person presses **Investigate** on the issue page. Investigations are not started automatically from webhooks, because each one costs a Gemini request and up to about 25 GitHub requests.

### Completed

- [x] Migration `0006_stage5_investigations` (additive, plus one widened CHECK): `code_chunks`, `investigations`, `investigation_evidence`; `ai_calls.investigation_id` and the `investigate` purpose
- [x] Durable workflow `investigateIssueWorkflow` with four idempotent, lease-guarded steps (start, prepare, gather, analyze), the same pattern as triage. Gemini quota and GitHub rate limits pause the run with a durable sleep; the daily cron re-dispatches stalled investigations
- [x] **1. Understand the issue** without a model call: triage summary, symptoms, components and error messages when available; file paths and line numbers from stack traces and GitHub links; identifiers; `#N` references; commit SHAs; keywords
- [x] **2-4. Retrieval.** Related issues with the Stage 4 hybrid retrieval (pgvector cosine + Postgres full-text + exact error text) plus issues referenced by number; resolved issues are marked. Source code from `code_chunks` (line-range chunks of the index, about 60 lines at declaration or blank-line boundaries, rebuilt only when a file's blob SHA changes): paths and lines named in the issue, then keyword search over identifiers split into words with the `simple` text-search configuration, fused with RRF, at most two excerpts per file
- [x] **5. Commits and pull requests**, read-only from GitHub: the issue's timeline (linked PRs, referencing and closing commits), the timelines of related resolved issues ("how was this fixed last time?"), the history of the most relevant files, and recent commits and PRs. Ranked in code with explainable signals (linked, closes `#N`, touched a relevant file, shared terms); only the best few are fetched in detail (changed files and short patches)
- [x] **6. Evidence with stable IDs**: `ISSUE-12`, `COMMENT-987654`, `FILE-src/a.ts#L10-L58`, `COMMIT-1a2b3c4d5e6f`, `PR-45`. The same item gets the same ID in every investigation. Stored per investigation exactly as the model saw it (redacted, capped, code with line numbers), with how it was found
- [x] **7-8. Gemini report** as structured JSON: problem summary, evidence sufficiency, components, facts, hypotheses (likelihood, supporting and contradicting evidence, how to verify), files and line ranges, related issues, related commits and PRs, next steps, confidence, limitations. `GEMINI_INVESTIGATION_MODEL` (default Flash-Lite for the free tier)
- [x] **9. Server-side citation validation** (`validate.ts`, pure and unit-tested): unknown evidence IDs and IDs of the wrong kind are dropped; file paths must match a code excerpt and line ranges must lie inside the lines shown; commit SHAs and PR numbers come from the evidence, never from the model's text; free text is scanned for SHAs, `#N`/PR/issue numbers, file locations, evidence IDs and links that are not in the evidence, which are replaced with a visible "[unverified … removed]" marker; facts and components without a surviving citation are removed; hypotheses without one are kept but marked unsupported and low likelihood. Confidence is then capped by code: insufficient evidence → low, partial → at most medium, more than a quarter of citations removed → one level lower. Every removal is listed in the stored validation summary and shown on the page
- [x] **Insufficient evidence**: with nothing but the issue itself (no code, related issues or history), no model is called and an "insufficient evidence" report with next steps is stored. The model can also answer `insufficient` or `partial`, and code caps sufficiency when no source code was retrieved
- [x] **Prompt-injection defences**: instructions only in the system prompt; every piece of repository text in a block fenced by a random per-prompt boundary that content cannot close (markers inside content are defused); invisible and bidi-control characters removed and secrets redacted; text that reads like instructions to an AI is flagged per evidence item, marked in the prompt as data, listed in the report's limitations and shown on the page; the model has no tools, links in its answer that are not in the evidence are removed, and the UI renders text only
- [x] **10. History and versions**: every investigation is kept (one active per issue). Each stores pipeline, model, prompt, embedding model, retrieval, chunker and validator versions, the code commit used, the evidence, the model's raw parsed answer (for audit) and the validated report. The issue page lists past investigations and can show any of them
- [x] Read-only by construction: the GitHub history source only has GET methods; tokens are read-only (`metadata`, `contents`, `issues`, `pull_requests`), narrowed to one repository. Nothing writes to GitHub or the code
- [x] UI on the issue page: Investigate / Investigate again, live status (including waits), the report with clickable evidence IDs, file links to the exact lines at the indexed commit, the citation check, every evidence item with "what the model saw", and history

### Verified

| Check                      | Result                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`             | Pass, 0 warnings                                                                                                                                                                                                                                                                                                                                                                       |
| `npm run format:check`     | Pass                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm run typecheck`        | Pass                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm test`                 | 414 unit tests pass, 56 new: 23 for citation validation (unknown IDs, wrong kinds, invented paths, out-of-range and invalid lines, invented SHAs/PRs/issues/links in text, uncited facts, unsupported hypotheses, confidence caps), 13 for injection and fencing, 20 for retrieval, chunking, IDs and step order                                                                       |
| `npm run test:integration` | 98 tests pass against local Postgres 16 + pgvector, 9 new: full pipeline with all five evidence kinds, history kept across runs with identical evidence IDs, no re-chunking of unchanged files, insufficient evidence without a model call, injection flagged, GitHub unavailable, GitHub rate limit and Gemini quota waits, unusable model answer, one active run per issue and lease |
| `npm run build`            | Pass; four workflows compile                                                                                                                                                                                                                                                                                                                                                           |
| Issue page                 | Rendered with a real database and the integration scenario: report, removed citations listed, evidence list (screenshot in the project files)                                                                                                                                                                                                                                          |

Also fixed: `tests/unit/public-demo.test.ts` failed on `main` from 19 Dec because it used a fixed date that is now in the past (Octokit's throttling compares GitHub's reset time with the real clock). It now uses the current time.

### Not verified in this stage

- **Real Gemini and real GitHub.** The pipeline ran against a scripted model and a fake GitHub history source. Report quality depends on the model; the validator guarantees that what is shown is traceable to evidence, not that the reasoning is right. The first real investigations should be checked on production.
- **Neon.** Migration `0006` was applied on 19 Dec to Neon production, development and this PR's preview branch, and checked on each (7 migrations recorded, the three tables, `ai_calls.investigation_id` and the widened purpose CHECK present).

### Needs your approval before merge

- ~~Apply migration `0006_stage5_investigations` to Neon~~ Done on 19 Dec (production, development and preview).
- Optionally set `GEMINI_INVESTIGATION_MODEL` to a larger model if the key is on a paid tier.

### First real investigations (production, verified 20 Dec 2026)

Checked against the `investigations` and `investigation_evidence` rows in Neon production. All runs are on `WiTheR60334/ESD`, code index at commit `90db6fb` (313 files in the tree, 307 indexed, 6 excluded by policy, tree not truncated, 388 chunks), model `gemini-3.5-flash-lite`, pipeline `investigate-v1+evidence-v1+chunks-1+citations-v1`.

| Run        | Issue                                           | Sufficiency | Confidence (model → final) | Evidence     | Citations checked / removed | Gemini calls |
| ---------- | ----------------------------------------------- | ----------- | -------------------------- | ------------ | --------------------------- | ------------ |
| 1 (19 Dec) | #5 CORS preflight omits Content-Type            | sufficient  | high → medium              | 16 (4 cited) | 11 / 4                      | 1            |
| 2 (20 Dec) | #4 Documentation typo in React lab instructions | partial     | low → low                  | 17 (5 cited) | 13 / 0                      | 2 (1 retry)  |
| 3 (20 Dec) | #5 CORS preflight omits Content-Type            | sufficient  | high → high                | 16 (4 cited) | 9 / 0                       | 1            |

Run 2 made a second Gemini call because the first returned `unavailable`.

**Provenance.** In runs 2 and 3, every cited evidence ID exists in that run's evidence set. Every cited code excerpt matches a `code_chunks` row with the same path and line range at commit `90db6fb`. The cited commit `8e8f539` does modify README files in `js-lab1`, `js-lab2`, `react-lab3` and `react-lab4`, as the report says. In run 1, the model cited narrower line ranges than the excerpts it was shown (for example `cors.conf.js#L38-L40` inside the `#L1-L61` excerpt). The validator removed those 4 citations, as designed, and lowered the confidence from high to medium because more than a quarter of the citations were removed.

**Finding 1: generic words outrank the right files (#4).** The keyword query was `documentation instructions lab react typo application contains correction correctly file incorrect itself needs path readme setup`. `ts_rank_cd` on an OR query rewards how often any term occurs, not how many different terms match or how rare they are. `react-lab3/tools/carry.js` matched 5 terms (13 occurrences, mostly `file`, `path`, `lab`, `react`) and scored 0.565. `react-lab3/README.md` matched 6 terms (9 occurrences) and scored 0.474. `react` occurs in 256 of 388 chunks and `lab` in 179, so they carry almost no signal. `typo`, `documentation` and `incorrect` occur nowhere in the code. This ranking is what the current lexical retrieval is expected to produce. The model ignored the unrelated files and cited only the React READMEs.

**Finding 2: a reporter's claim was reported as a supported, high-confidence cause (#5).** ESD contains no Java or Spring code: 0 `.java` files, and no chunk contains `CorsConfigurationSource` or `setAllowedHeaders`. The indexing policy does not exclude `.java` files. The only source of the root cause is the issue body itself ("which sets `setAllowedHeaders(List.of("Authorization"))`"). The report cites only `ISSUE-5` for its hypothesis and its `CorsConfigurationSource` component, yet marks the hypothesis supported with high likelihood, gives high confidence, and states the cause as fact in its summary. The validator checks provenance (each citation is real), not grounding (whether the cited text independently establishes the claim). The current confidence caps do not cover a claim whose only support is the issue under investigation. The repository does establish the following:

- The contract requires `Authorization, Content-Type` (`api-contract/openapi.yaml` lines 101-107).
- Check X02 requires `content-type` in `Access-Control-Allow-Headers` (`api-contract/conformance/cors.conf.js` lines 22-24 and 38-39).
- The mock sends both headers (`api-contract/mock/server.js` line 19).

**Proposed fixes, within Stage 5 and without semantic code search (approved 20 Dec; implemented, see "Validation improvements after the first real investigations" below):**

1. Weight keyword terms by rarity. Drop or down-weight terms present in most chunks of the repository, and rank by the number of distinct rare terms matched, not by raw occurrences.
2. Count path words above body words. When the issue names documentation (`README`, `docs`), boost Markdown and docs files.
3. Treat the issue under investigation and its comments as claims. A hypothesis or component whose only support is the target issue is marked unverified, and confidence is capped at medium. High confidence requires at least one cited code, commit or PR item that supports the top hypothesis.
4. Add a limitation automatically when an identifier named in the issue (for example `CorsConfigurationSource`) occurs nowhere in the indexed repository, stating the commit and file count that were searched.
5. Accept a narrower line range inside a shown excerpt as a citation of that excerpt, still requiring the lines to have been shown.

### Known limitations

- Code retrieval is lexical (paths, identifiers, keywords). A symptom described only in prose, with no names, may miss the right file; semantic code search is Stage 6.
- Each investigation reads GitHub live (about 10 to 25 requests). Commits and PRs are not mirrored in the database yet.
- Comments of related issues are not read, only their text and state; timelines are read for up to three resolved related issues.
- Free-text scanning can be over-cautious: a correct file name the model writes without a slash or line number is not checked, and a real reference phrased unusually may be marked unverified.
- The claim/evidence split is by citation kind, not meaning. A hypothesis that cites a code excerpt counts as repository-supported even if that excerpt does not prove it. The validator cannot judge reasoning; it catches the case where nothing independent is cited, or where the hypothesis names code the index does not contain.
- Missing-reference checks cover file paths, identifiers in code formatting and identifier-like triage components only. Names written in plain prose are not checked. "Not found" means not in the indexed files at the indexed commit.
- Keyword ranking still matches words, not meaning. In ESD #4, small READMEs that only share "lab", "react" and "readme" (for example `react-lab4/mock/README.md`) still rank below `oauth-lab/src/api/client.js`.

### Deferred, with reason

- Automatic investigation on `issues.opened`: costs quota per issue; easy to add behind a setting when wanted.
- Feedback on reports (helpful / wrong): Stage 8.

### Validation improvements after the first real investigations (PR pending review)

Approved on 20 Dec 2026 after the ESD #4 and #5 investigations. No database migration: the new fields live in the existing `report`, `validation` and `retrieval_stats` JSON columns. Versions move to `investigate-v2`, `evidence-v2` and `citations-v2`, so new runs are distinguishable from old ones.

- [x] Code keyword ranking weights distinct terms by rarity in the repository (BM25-style IDF), counts path matches twice, and boosts README and Markdown files for documentation issues. Path search, keyword search and RRF are kept; no embeddings.
- [x] Facts, components and hypotheses carry a basis: repository (code, commit or PR), related issues, or the issue report alone. A hypothesis resting only on the issue is marked unverified. When the main hypothesis has no code, commit or PR support, confidence is capped at medium and "sufficient" becomes "partial".
- [x] Paths and specific identifiers named in the issue are checked against the index. Names not found are reported as "not found in the indexed repository", not as absent, and a hypothesis or component naming one is marked.
- [x] A citation of a narrower line range inside an excerpt that was shown is accepted and mapped to that excerpt. Ranges outside the shown lines (including lines lost to truncation), invented paths and the wrong kind are still rejected.
- [x] Regression tests replay ESD #4 and #5 (`tests/helpers/esd-*.ts`).

| ESD case                           | Before                                                                                                                                      | After                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| #4 keyword rank (production index) | `react-lab3/tools/carry.js` 1, `js-lab2/tools/carry.js` 2, `oauth-lab/src/api/client.js` 3, `oauth-lab/tools/carry.js` 4, React READMEs 5-7 | React READMEs 2-4, `oauth-lab/src/api/client.js` 19, `react-lab3/tools/carry.js` 34, `js-lab2/tools/carry.js` 44, `oauth-lab/tools/carry.js` 74 |
| #5 investigation 3 replayed        | high confidence, sufficient, hypothesis "supported"                                                                                         | medium, partial, hypothesis unverified (issue report only; names `CorsConfigurationSource` and `setAllowedHeaders`, not found in the index)     |
| #5 investigation 1 replayed        | 4 of 11 citations removed (narrower ranges)                                                                                                 | 0 removed, 3 narrower ranges accepted; still medium                                                                                             |

Not verified yet: a real Gemini run with `investigate-v2`. Re-running ESD #4 and #5 after merge is the check.

## Stage 6: Engineering intelligence dashboard

Scope as requested on 20 Dec 2026: a dashboard built from actual RepoLens database data with total issues, open and closed counts, issues by category, potential duplicate clusters, issue age distribution, reopened issue trends, frequently affected repository areas, historical recurring problem patterns, investigation activity, and human feedback and AI evaluation metrics. Every metric calculated from stored data (no fabricated chart values); loading, empty and error states; repository-level filtering; responsive; clear charts with a consistent design and no clutter; tests for metric calculations and filters.

No database migration and no new dependency: every metric is read from tables that Stages 2 to 5 already fill, and the charts are small hand-written components.

### Completed

- [x] `/insights` (the sidebar's Insights item, previously "Stage 9", is now live)
- [x] Repository filter in the URL (`?repo=<id>`): all tracked repositories the signed-in user manages, or one of them. Any other ID (untracked, someone else's, unknown, malformed) shows "Repository not available" instead of quietly falling back to all
- [x] **Metric calculations are pure functions** (`src/lib/insights/metrics.ts`) over rows passed in with `now`, so each number is reproducible and unit-tested. The loader (`src/server/insights/queries.ts`) only reads rows, always limited to the repositories in scope. A rate with no denominator is shown as "–", never as 0%
- [x] **1-2. Total, open and closed issues** from `issues` (mirrored from GitHub, pull requests excluded)
- [x] **3. Issues by category** from each issue's latest _completed_ triage run; issues without one are counted separately as "not triaged yet"
- [x] **4. Potential duplicate clusters**: connected groups of issues linked by a person's confirmation (`duplicate_reviews`) or by a "duplicate" verdict in the latest completed triage that no person rejected (in either direction). "related" verdicts are not links. Each cluster says whether every link was confirmed or how many are unreviewed
- [x] **5. Issue age**: open issues in six age buckets (under 1 day to over 1 year), median open age, oldest open issue, and median time to close for closed issues
- [x] **6. Reopened issue trends**: issues opened, closed and reopened per week (Monday, UTC) for 12 weeks. Reopens are the processed `issues.reopened` deliveries in `webhook_deliveries`, mapped to the repository and issue number from the stored payload. Reopen rate = issues reopened at least once / issues ever closed (closed now, or reopened since). Most-reopened issues are listed
- [x] **7. Frequently affected areas**: (a) code areas, the directory (first two levels) of each file cited in an issue's latest completed investigation report, which the Stage 5 validator has already checked against the index; (b) components named by triage. Both count distinct issues
- [x] **8. Recurring problem patterns**: components, error messages and code areas shared by two or more issues, after folding case and whitespace (exact match otherwise, so "matrix cell" and "React matrix cell" are different), with first and last seen dates and a "came back" flag when an issue with the pattern was opened after another was closed
- [x] **9. Investigation activity**: investigations started per week, by status, issues covered, median duration, evidence sufficiency and post-validation confidence of completed runs
- [x] **10. Human feedback and AI evaluation**: duplicate reviews confirmed and rejected; agreement between people and the model (a confirmed "duplicate" verdict or a rejected non-duplicate verdict counts as agreement); precision of reviewed "duplicate" verdicts; suggestions awaiting review. From `ai_calls`: calls, error rate, cache hit rate, average latency of successful calls, tokens per purpose. From investigations: share of citations the validator removed. Share of triage runs and investigations with insufficient evidence. The offline precision and recall in `eval/reports` are not in the database, so the page names them but does not chart them
- [x] States: a skeleton while loading (Suspense) and a spinner while a new filter loads; sign-in prompt; "no tracked repositories" with a link to Repositories; "no issues stored yet"; an empty message per chart; and an error card with Try again (`catchError` boundary) that shows the error reference and changes nothing
- [x] Charts (`src/components/insights/charts.tsx`): bar lists, columns, a line chart with a crosshair tooltip, and segmented bars. One hue for counts, three colour-blind-checked categorical colours for the weekly lines (validated for the light and dark surfaces), a one-hue ordinal ramp for sufficiency and confidence, hairline grid, text never in series colours, a tooltip on every mark and a "Show as table" view under each chart. Light and dark follow the system theme
- [x] Responsive: one column on phones, two from `lg`, stat tiles 2 / 3 / 6 across

### Verified

| Check                      | Result                                                                                                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`             | Pass, 0 warnings                                                                                                                                                                                                                                                                         |
| `npm run format:check`     | Pass                                                                                                                                                                                                                                                                                     |
| `npm run typecheck`        | Pass                                                                                                                                                                                                                                                                                     |
| `npm test`                 | 488 unit tests pass, 51 new (`insights-metrics.test.ts`: every metric, boundaries, empty data, rejected and confirmed links, near-match patterns, cross-repository issue numbers; `insights-scope.test.ts`: filter parsing and scoping)                                                  |
| `npm run test:integration` | 111 tests pass against local Postgres 16 + pgvector, 9 new (`insights.test.ts`: every metric from real rows; repository B and "all" see only their own rows and never a repository the user does not manage)                                                                             |
| `npm run build`            | Pass; `/insights` partially prerendered                                                                                                                                                                                                                                                  |
| Browser (`next start`)     | A local copy of production's ESD rows (5 issues, 5 triage runs, 11 suggestions, 1 review, 5 investigations, 22 AI calls; no user or token data copied) rendered in light, dark and phone widths with no console errors; filter, tooltips, unavailable repository and error state checked |

Numbers the dashboard shows for production's data (WiTheR60334/ESD), recomputed by hand from the rows: 5 issues, all open, 4 triaged (3 bugs, 1 documentation; #1 never triaged); 1 duplicate cluster (#2 and #3, confirmed by a person); no reopens yet, so no reopen rate; 5 investigations of 2 issues (2 sufficient, 2 partial, 1 insufficient), median 8 s; 1 review, which agreed with the model; 22 model calls, 4 errors (18%), 1 cache hit; 4 of 50 citations removed (8%), all in the first investigation. No pattern recurs yet: no component, error message or code area is shared by two issues.

### Known limitations

- **Reopens are counted only from webhooks** received since a repository was tracked. GitHub's issue list does not say whether an issue was ever reopened, and a full sync does not replay history, so older reopens are not visible. The page says so.
- Recurring patterns use exact matching (after case and whitespace). Similar wording ("React matrix cell" and "matrix cell") is not grouped. Grouping by meaning would need embeddings of components; not done, to keep every number explainable.
- Code areas come from investigations, so only investigated issues contribute. Areas are directory prefixes, not modules.
- Weeks are UTC weeks starting Monday.
- Every request recomputes from the database. At the current scale (thousands of issues per repository) this is a handful of indexed queries; caching can come with Stage 10 hardening if needed.
- The layout's header (`UserMenu`) still fails the whole page when the database is unreachable, as it does on every page. The Insights error card covers failures of the metrics themselves.

### Needs your approval

- **Merge.** No migration, environment variable or production change is needed.
- **The Stage 6 / Stage 9 swap** described at the top of this file.

### Deferred, with reason

- Date-range filter: not requested; trends use a fixed 12-week window and totals cover all stored data.
- Showing the offline evaluation reports on the page: they live in files, not the database; they could be stored by the eval workflow in Stage 10.

## Stage 7: Human review and feedback

Scope as requested on 20 Dec 2026: people review issue classifications, approve or reject duplicate suggestions, review investigation reports, approve or reject proposed GitHub comments, request reanalysis and submit feedback on AI accuracy. An approved comment is posted with the GitHub App installation token. Never publish AI-generated comments automatically; record each action with its time; keep an audit trail; prevent duplicate comment submissions; handle GitHub API failures; show the status of each action; store feedback for future evaluation; integration tests for approval and rejection.

Migration `0007_stage7_human_review` is additive (three new tables and one column with a default). No new dependency and no new environment variable.

### Completed

- [x] **Classification review** (issue page, Classification card): accurate, partly accurate or inaccurate; what was wrong (category, priority, components, summary, missing-information list); the category and priority it should have been; a note. One review per person per triage run, changeable; everyone's reviews are shown with who and when
- [x] **Duplicate suggestions**: the Stage 4 confirm and reject buttons, now labelled "Approve: duplicate" and "Reject: not a duplicate", show who decided and when; a confirmed duplicate can be turned into a proposed comment
- [x] **Investigation review** (under the report): the same verdicts and what was wrong (likely cause wrong, real cause missed, irrelevant code, a citation that does not say what is claimed, a claim without support, unhelpful next steps)
- [x] **Proposed GitHub comments** (GitHub comments card): drafted on request from a completed investigation (summary, supported hypotheses only, relevant code and related items linked from the stored evidence, next steps, confidence), from a triage run's missing-information list, or from a duplicate a person confirmed. The text is built from stored, validated output; no model is called to write it. Mentions in model or issue text are put in code spans so a draft pings nobody, and HTML comments are removed. A person can edit the text, approve it ("Approve and post to GitHub") or reject it with a reason
- [x] **Posting**: only on an explicit approval, with an installation token minted for that approval with `metadata: read, issues: write`, narrowed to the one repository. The exact text the person saw is posted: the form carries its SHA-256 and the approval is refused if the stored text changed. A hidden marker (`<!-- repolens:comment <random> -->`) is appended
- [x] **Duplicate submissions prevented**: one open proposal per source (partial unique index); the move to "publishing" is a guarded update under a row lock, so double clicks and two tabs start one attempt; the same text is never posted twice on one issue; the POST is never retried automatically (Octokit's retry is off for it); after an unknown outcome (timeout, network error, 5xx, or an attempt stuck for over 2 minutes) the next approval first looks for the marker in the issue's comments and records the comment it finds instead of posting again; `github_comment_id` is unique; buttons are disabled while their form submits
- [x] **GitHub failures**: rate limit (stores when to retry and refuses earlier retries), permission denied (App lacks Issues write, issue locked), issue not found, validation errors, token could not be minted, and unknown outcomes. Each is shown on the proposal with a plain message; nothing from GitHub's response body is stored or shown. Rate limits and 4xx answers allow editing and a retry; unknown outcomes allow only "Check GitHub and retry" or reject
- [x] **Request reanalysis** (issue page): triage again or investigate again with a reason and note. A triage rerun skips the AI response cache (new column `issue_triage_runs.bypass_ai_cache`) and the fresh answer replaces the cached one. The request is linked to the run it started (or the running one it joined), and its status is shown
- [x] **Audit trail**: every action writes `audit_log` (append-only) in the same transaction as the change, with actor, time, and IDs: `classification.reviewed`, `investigation.reviewed`, `duplicate.*`, `reanalysis.requested`, `comment.drafted`, `comment.edited`, `comment.rejected`, `comment.approved`, `comment.published`, `comment.publish_failed`. Proposals also keep who drafted, edited, approved and rejected them and when. The issue page shows the trail ("Review activity")
- [x] **Reviews page** (`/reviews`, new sidebar item): proposed comments waiting or not posted, unreviewed duplicate suggestions, the latest classification and investigation of each issue nobody has reviewed, and recent review activity, across the repositories the person manages
- [x] **Feedback stored for evaluation**: `ai_feedback` keeps the verdict, tags, corrections and a snapshot of what the AI said with its model, prompt and pipeline versions. Insights (Human feedback and AI evaluation) now shows classification and investigation accuracy, corrections, and accuracy per prompt version
- [x] Access: every action re-checks that the person manages the repository through a verified installation and that it is tracked and public (D1); posting also requires an installation that is not suspended and a repository that is not archived

### Verified

| Check                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run lint`             | Pass, 0 warnings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm run format:check`     | Pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm run typecheck`        | Pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm test`                 | 518 unit tests pass, 30 new (`review-comments.test.ts`: mention and HTML-comment sanitising, evidence links and narrower ranges, drafts, failure classification, the publisher over HTTP sending a failed POST once and finding the marker across pages; `review-display.test.ts`; accuracy metrics; architecture: only the comment token asks for `write`, only the publisher uses it, only the approve action posts)                                                                                                                                                                                 |
| `npm run test:integration` | 147 tests pass against local Postgres 16 + pgvector, 36 new in `review.test.ts`: approval (exact text, once, who and when, audit), double and concurrent approvals, changed text refused, edited text posted, same text not posted twice, repository no longer available; rejection (reason, never posted afterwards, redraft, posted ones cannot be rejected); 403, 404, 422, rate limit, token failure, unknown outcome found by marker, unknown outcome not stored, failed check, crashed attempt; duplicate approve/reject; feedback; reanalysis and cache bypass; review queue; Insights accuracy |
| `npm run build`            | Pass; `/reviews` partially prerendered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Browser (`next start`)     | Local database, a signed-in session and a fake GitHub API on localhost: classification review, approve duplicate, draft duplicate and investigation comments, edit, approve (first answer 403, shown as "Not posted" with the reason), retry (posted once, 2 attempts), reject with a reason, investigation review, reanalysis (status shown), `/reviews`, Insights accuracy, phone width. The fake GitHub received one token request with `{"metadata":"read","issues":"write"}` for repository 4242 and one successful comment ending in the marker                                                  |

### Known limitations

- Drafts are templates over stored AI output, not new model writing, so they read as structured summaries. Editing before approval is expected.
- An approval waits for GitHub in the request (10 s timeout). Posting is one request, so no workflow was added.
- A comment edited or deleted on GitHub afterwards is not tracked.
- Rejecting a proposal whose outcome is unknown is allowed; the audit entry records that it may have been posted, and "Check GitHub and retry" is the way to find out.
- A reviewer's note is not sent to the model on reanalysis (it would be untrusted text in the prompt); it is kept for people and evaluation.
- No per-person roles: anyone who manages the repository through a verified installation can approve. Requiring a second approver would be a small change if wanted.

### Needs your approval

- ~~Merge~~ Merged on 20 Dec (PR 12).
- ~~Migration 0007 on Neon~~ Done on 20 Dec (production, development and this PR's preview branch), in one transaction each and recorded in Drizzle's journal. Checked on each: 8 migrations recorded, the three tables with 13 indexes, 21 foreign keys and 9 CHECKs, and `issue_triage_runs.bypass_ai_cache`.
- ~~The GitHub App needs Issues: write~~ The ESD installation has it: the first real comment below was posted with it. Other installations still need the owner to accept it; until then posting fails with "permission denied" and nothing is posted.
- ~~The first real comment~~ Posted on 20 Dec; see "First real comment" below.
- **The eight-stage numbering** described at the top of this file, and where history/correlation and semantic code search should go.

### First real comment

Posted from production on 20 Dec 2026 by WiTheR, on [WiTheR60334/ESD#5](https://github.com/WiTheR60334/ESD/issues/5#issuecomment-7881724683) (GitHub comment `7881724683`). Checked against `comment_proposals` and `audit_log` in Neon production:

| Time (UTC)   | Audit entry              | Detail                                                                                         |
| ------------ | ------------------------ | ---------------------------------------------------------------------------------------------- |
| 06:08:11     | `investigation.reviewed` | Investigation 5 (`investigate-v2`, `gemini-3.5-flash-lite`) rated accurate                     |
| 06:11:25     | `comment.drafted`        | Proposal 1, investigation summary, text `4cc8f0bb…`                                            |
| 06:14:08     | `comment.edited`         | Text changed to `f9ce42ab…` before approval                                                    |
| 06:14:15.419 | `comment.approved`       | Approved by WiTheR, attempt 1, from `pending`, no check needed                                 |
| 06:14:16.548 | `comment.published`      | Comment `7881724683` created; not an existing comment found by marker (`foundExisting: false`) |

- Exactly one post: one proposal, `attempts = 1`, one `comment.approved` and one `comment.published`, no `comment.publish_failed`.
- The approved text (`f9ce42ab…`) is the edited text, and it is the text stored as posted.
- The proposal records the approver (WiTheR), `approved_at` 06:14:15.418 and `published_at` 06:14:16.547 UTC.
- The comment list on GitHub itself was not read from here (this session's GitHub access covers RepoLens only); the comment ID and URL above are the ones GitHub returned for the POST.

### Deferred, with reason

- Using feedback to change prompts automatically: feedback is stored with model and prompt versions so the next prompt can be evaluated against it, but changing prompts is a separate decision.
- Exporting feedback as an evaluation dataset: Stage 8 (evaluation) can read `ai_feedback` directly.

## Remaining features: semantic code search, history and correlation

Requested on 20 Dec 2026 ("implement that semantic code search and remaining features"), before the last stage. Read as the items earlier stages set aside: semantic code search (old Stage 9), history and correlation beyond Stage 5 (old Stage 7: issue events for reopen counts, commit and pull request import, issue-to-change links with their files), and two Insights limitations that depended on them (reopens only from webhooks; recurring patterns by exact wording only).

Migration `0008_semantic_code_search_and_history` is additive: five new tables and two nullable columns on `repositories`. No new dependency and no new environment variable.

### Completed

- [x] **Semantic code search** (`evidence-v3`). Code chunks are embedded with `gemini-embedding-001` at 768 dimensions (D5) as `RETRIEVAL_DOCUMENT`; the issue is embedded as `CODE_RETRIEVAL_QUERY`, the pairing Gemini's documentation gives for natural-language search over code (checked 20 Dec 2026). The 20 nearest chunks join path and keyword search in the existing RRF fusion with equal weight. Lexical ranking is unchanged
- [x] **Incremental, bounded embedding**: chunks are embedded in the investigation's prepare step, only when they have no vector (a chunk is re-cut, and loses its vector, only when its file changes), at most 10 requests of 100 chunks per step. ESD's 388 chunks cost 4 requests once; an unchanged repository costs 1 request per investigation (the query)
- [x] **Honest degradation**: a quota error while embedding code does not pause the investigation; it goes ahead with what is embedded. `retrieval_stats.semanticCode` records used or skipped, why, and coverage (`embeddedChunks` of `totalChunks`); skips and partial coverage become limitations in the report and are shown in the report footer. Each code evidence item shows "semantic match #n (similarity 0.xx)" beside its keyword rank
- [x] **History sync** after each issue sync, same lease and workflow: GitHub's issue events (`closed`, `reopened`, `referenced`), recently updated pull requests, and the changed files of linked commits and pull requests. Bounded pages (10 of events and 3 of pull requests on the first sync, then only what is new) and 40 detail reads per sync; rate limits pause durably; a failure is recorded without undoing the issue sync
- [x] **Issue-to-change links** with their origin: GitHub-stated (a closing or referencing commit event) versus read in a pull request's text ("Fixes #12", or a bare mention). Commits in forks are not linked
- [x] **Issue page: "Linked commits and pull requests"**: each linked commit or pull request with its relations and origin, state, author, date and changed files, each linked to GitHub; and the issue's close and reopen counts
- [x] **Reopens backfilled**: Insights counts reopens from GitHub's issue events, including those before RepoLens tracked the repository, plus webhook reopens not yet matched by an event (matched within 10 minutes, each counted once). The card says which source it used
- [x] **Recurring patterns group similar wording** by explainable rules, not a model: the same words in any order or form ("MatrixCells", "matrix cell"), a name of two or more words inside a longer one ("React matrix cell"), error messages that differ only in numbers, IDs and quoted values. A single word never absorbs a longer name. The other wordings are listed as "Also written as"

### Verified

| Check                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`             | Pass, 0 warnings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `npm run format:check`     | Pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `npm run typecheck`        | Pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `npm test`                 | 526 unit tests pass, 8 new or changed: embedded text and query construction and caps, source keys, the footer label; similar-wording grouping (components, error templates, no grouping on overlap only or a single word, code areas exact)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm run test:integration` | 161 tests pass against local Postgres 16 + pgvector, 14 new. `investigation-semantic.test.ts` (6): code found by meaning when the issue shares no word with it (keyword search alone finds nothing), task types and calls recorded, only changed files re-embedded, quota exhausted while embedding code, query embedding unavailable, the per-step cap and partial coverage, vectors deleted with their chunk. `history.test.ts` (8): events, links and files stored; nothing stored twice and later syncs stop early; files re-read after a pull request update; page and detail caps; rate limit, lease and recorded failure; no GitHub App; the issue page view; Insights reopens with a webhook counted once |
| `npm run build`            | Pass; four workflows compile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ESD #4 and #5 replays      | `investigation-esd.test.ts` passes unchanged except the version label: lexical rankings for #4 and the #5 grounding outcome are the same under `evidence-v3`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Not verified yet

- **Real Gemini embeddings on ESD.** This environment has no Gemini key, so the semantic ranking was tested with a stand-in model. Re-running ESD #4 and #5 on production after the migration and merge is the check: the report footer will show the coverage, and each code item its semantic rank and similarity.
- **Real GitHub history.** The history sync ran against a fake GitHub. The event order it relies on (newest first) was checked against the real API on this repository.
- **Free-tier embedding limits.** Google's rate-limit page does not list gemini-embedding-001's free-tier numbers; the gateway's existing retries, waits and daily budget apply. The per-step cap keeps a large repository from using a day's quota at once.

### Known limitations

- Semantic matches are retrieval signals, not proof. A chunk can be similar in meaning without being the cause; the citation and grounding rules are unchanged.
- No similarity floor: the nearest 20 chunks always enter fusion, ranked below chunks that several lists agree on. A floor needs real similarity data from ESD first.
- A repository larger than 1,000 chunks is fully embedded only after several investigations; until then the report states the coverage.
- History covers the most recent 1,000 issue events and 300 pull requests on the first sync, and only issues in the mirror (the newest 2,000). Pull request links come from the text, so a PR linked only through GitHub's sidebar is found by the investigation's live timeline read, not by the sync.
- Investigations still read GitHub history live; they do not use the mirrored links yet.
- Insights code areas still come from investigations only; files changed by linked fixes could be added.

### Needs your approval

- ~~Migration 0008 on Neon~~ Done on 20 Dec (production, development and this PR's preview branch), approved on the decision card, in one transaction each and recorded in Drizzle's journal. Checked on each: 9 migrations recorded, the five tables with 14 indexes, 8 foreign keys and 4 CHECKs, and the two `repositories` columns. Production's 388 ESD chunks and 5 issues are untouched; the new tables are empty until the merged code runs.
- **Merge.** Then re-run ESD #4 and #5 (Investigate again) and press Sync issues on ESD to read its history.

## Decisions

### Approved (18 Dec 2026)

| #   | Decision                         | Choice                                                                                                                                  |
| --- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Private repositories in App mode | Public repositories only in v1. Keep the architecture extensible so private repositories can be supported later through the GitHub App. |
| D2  | Sign-in library                  | Better Auth with GitHub sign-in.                                                                                                        |
| D3  | GitHub token for demo mode       | The signed-in user's own GitHub OAuth access token for demo-mode API requests.                                                          |
| D5  | Embedding model                  | gemini-embedding-001 at 768 dimensions, L2-normalised (approved 18 Dec 2026, Stage 4).                                                  |

D1 was revised on 20 Dec 2026: private and internal repositories can be tracked. See "Private repositories" below.

What these mean for the build:

- **D1:** visibility is checked at connect time and before every index run, behind the `PUBLIC_REPOSITORIES_ONLY` setting. Since 20 Dec 2026 it defaults to `false` (private repositories allowed); `true` restores public-only.
- **D2:** Better Auth owns the `users`, `accounts` and `sessions` tables, which arrive in Stage 2 through Drizzle migrations.
- **D3:** demo-mode GitHub calls use the signed-in user's token, read-only, so rate limits are per user (5,000 requests an hour) rather than shared per Vercel IP. Tokens are stored only by the auth library, encrypted at rest.

### Still open

| #   | Decision                        | Recommended                        | Needed by                     |
| --- | ------------------------------- | ---------------------------------- | ----------------------------- |
| D4  | Who can trigger AI in demo mode | Signed-in users with daily budgets | Triage or search in demo mode |

### Implementation choices made in Stage 2

- **Sign-in uses a separate GitHub OAuth App**, not the GitHub App. Signing in through the GitHub App would need the App's "Email addresses" account permission, and a GitHub App user token may not reach public repositories in accounts where the App is not installed, which D3's demo needs. The GitHub App is used for one user-authorization step during install, to verify ownership.
- **Unauthenticated demo requests are allowed** alongside D3, because the Stage 2 request asked for unauthenticated limits to be handled honestly. Signed-in users always use their own token.

## Stage 8: Final testing, security and deployment

Requested on 20 Dec 2026 as the final production-readiness review: no new product features; review twelve areas, run every check, fix critical issues, and prepare deployment documentation.

### Checks (20 Dec 2026, Node 24.24, Postgres 16 with pgvector)

| Check                            | Result                                                      |
| -------------------------------- | ----------------------------------------------------------- |
| `npm run lint`                   | Pass, zero warnings                                         |
| `npm run format:check`           | Pass                                                        |
| `npm run typecheck`              | Pass                                                        |
| `npm test` (unit)                | Pass, 40 files, 533 tests (526 before this stage)           |
| `npm run test:integration`       | Pass, 10 files, 161 tests                                   |
| `npm run build`                  | Pass                                                        |
| `npm run test:e2e` (new)         | Pass, 13 tests against `next start` with only a database    |
| `drizzle-kit check` / `generate` | Journal consistent; no schema drift                         |
| Migrations on an empty database  | All 9 apply cleanly                                         |
| `npm audit --omit=dev`           | 0 high or critical (3 high before), 21 moderate (see below) |

### Fixed

- **Clickjacking.** No framing protection was sent, so pages with Approve and Investigate buttons could be embedded in another site. Every response now has `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy; `X-Powered-By` is off.
- **Abuse of the shared anonymous GitHub quota.** One visitor could spend the server's 60 anonymous requests an hour for everyone, and once it was spent every lookup still called GitHub. Anonymous lookups are now limited per visitor (8 per 10 minutes, cache hits free) and answered locally until GitHub's reset once the quota is used up. Signed-in users are not affected. A Vercel WAF rule is documented for a limit across instances.
- **High-severity dependency advisories.** `npm audit fix` (lockfile only, no version range changes) moved the nested `zod` under `@vercel/queue` past GHSA-mrhx-c7xc-m3w5 and updated `@vercel/oidc` and `@vercel/cli-config`.
- **Dates logged as `{}`.** The logger turned `Date` fields (rate-limit reset times and others) into empty objects; they are now ISO strings.

### Added

- End-to-end smoke tests (`tests/e2e/smoke.e2e.ts`, `npm run test:e2e`) and a CI step that runs them against the production build with only `DATABASE_URL`, proving the public demo needs no GitHub App.
- [docs/deployment.md](docs/deployment.md) (Neon, Vercel, GitHub, Gemini, cron, firewall, updates and rollback), [docs/demo.md](docs/demo.md), [docs/known-limitations.md](docs/known-limitations.md); README rewritten; `.env.example` and ARCHITECTURE.md (security notes, testing, a production-readiness table) updated.

### Reviewed, no change needed

Authentication and authorization on every page and Server Action, GitHub App permissions and token narrowing, webhook signature verification and idempotent delivery handling, prompt fencing and citation validation, secrets handling, migrations and the append-only audit log, workflow leases and retries, the Gemini gateway's retries, waits and budget, Vercel configuration, and the Neon connection pool. Details in ARCHITECTURE.md, "Production readiness (Stage 8)".

### Remaining moderate advisories

`minimatch` inside `@vercel/queue` (Workflow SDK; patterns are not user input) and `esbuild` inside `drizzle-kit` (development only). `npm audit` offers only a downgrade of `workflow` to 2.x or `drizzle-kit` to 0.18, both breaking; not applied.

### Not verified in this stage

Real Gemini calls and real GitHub App round trips (no production credentials in this environment). They were verified on production in Stages 2 to 7. See [docs/known-limitations.md](docs/known-limitations.md).

### Needs your approval

- **Merge.** No migration and no new required environment variable. Optional: add the Vercel WAF rule from docs/deployment.md § 8.

## Dashboard UI polish (20 Dec 2026)

Requested on 20 Dec 2026: improve the visual quality of the dashboard towards a professional developer-tool SaaS (layout, typography, navigation, tables and filters, loading and empty states, responsive behaviour, consistent colours and components) without replacing working features or API integrations with mock data.

- **Navigation.** Evaluation and Settings were disabled placeholders labelled "Stage 8"; Stage 8 became the hardening stage with no new features, so they were never built. They are removed from the menu (your choice on 20 Dec 2026). The sidebar now groups Workspace (Overview, Repositories, Reviews, Insights) and Explore (Public demo), marks the current page, and the top bar shows breadcrumbs from the URL (`breadcrumbsFor` in `src/lib/navigation.ts`).
- **Design tokens.** One indigo accent, cool-tinted neutrals, a canvas a step below cards, and semantic `success`, `warning` and `info` colours used by badges, notices and status dots in both themes. Chart colours are unchanged.
- **Shared components.** `EmptyState`, `Stat`/`StatGrid`, `Table`, `Input`/`NativeSelect`, `FilterTabs` (link-based segmented control), `SectionNav` ("on this page" links) and an error boundary for dashboard pages (`app/(app)/error.tsx`).
- **Overview** now shows real data for a signed-in user: tracked repositories, issues mirrored and triaged, items awaiting review, a table of tracked repositories with index status, triage coverage and last sync, the review queue, and a live database status. Without repositories it shows how to get started.
- **Repositories** gains All / Tracked / Not tracked filters. **Issue triage** is a table with state tabs (filtered by the database query), search by title or number, and category and duplicate filters (`src/lib/issue-filters.ts`, applied to the 100 issues loaded); filters live in the URL and work without JavaScript.
- **Issue page** has a clearer header and sticky section links. **Reviews** has summary counts. Loading skeletons follow each page's layout.
- Tests: `tests/unit/navigation.test.ts` (breadcrumbs), `tests/unit/issue-filters.test.ts`, `tests/unit/format.test.ts`. Lint, format, typecheck, unit (556), integration (161), build and the 13 end-to-end smoke tests pass.

## Private repositories (D1 revised, 20 Dec 2026)

- [x] `PUBLIC_REPOSITORIES_ONLY` accepts `true` or `false`, default `false`; every visibility check goes through `repository-policy.ts` (selection, indexing, issue sync and catch-up, triage, investigations, webhooks, comment posting)
- [x] Migration 0009: drops the `repositories_selected_public_only` CHECK and adds `repository_user_access`
- [x] Per-person access to each non-public repository is confirmed with GitHub (`GET /repos/{owner}/{repo}/collaborators/{username}/permission`, installation token with `metadata: read`), re-asked every 15 minutes while the person uses RepoLens, and treated as no access after 1 hour without a fresh answer
- [x] `/repos` explains what tracking a private repository does with its content, including Gemini's free-tier data terms
- [x] Raw webhook payloads from private repositories are still not kept in the delivery inbox
- [ ] Verify on production with a real private repository and a second GitHub account without access
