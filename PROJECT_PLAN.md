# RepoLens project plan

RepoLens: _Investigate smarter. Resolve faster._ A repository intelligence and issue investigation platform.

The full architecture and roadmap were approved on 17 Dec 2026 ("RepoLens architecture and implementation plan"). This file tracks progress against it. Each stage ends with lint, format check, type check, unit tests, integration tests and a production build passing, and waits for approval before the next stage starts.

The approved plan numbered repository bootstrap as Stage 0 and the database foundation as Stage 1. Both are delivered together here as **Stage 1: Project foundation**; later stage numbers are unchanged.

## Status

| Stage | Scope                                        | Status                                   |
| ----- | -------------------------------------------- | ---------------------------------------- |
| 1     | Project foundation                           | **Complete, merged 18 Dec 2026**         |
| 2     | GitHub integration                           | **Complete, verified on production**     |
| 3     | Repository indexing engine (durable)         | **Built, awaiting approval** (see below) |
| 4     | Code search: chunking, embeddings, retrieval | Not started                              |
| 5     | History and correlation                      | Not started                              |
| 6     | Intelligent triage                           | Not started                              |
| 7     | Investigation engine                         | Not started                              |
| 8     | Human review and feedback                    | Not started                              |
| 9     | Engineering insights                         | Not started                              |
| 10    | Demo, evaluation and hardening               | Not started                              |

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
- [x] Navigation: Repositories and Public demo are live; Settings now points at Stage 8 (approval settings)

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

## Decisions

### Approved (18 Dec 2026)

| #   | Decision                         | Choice                                                                                                                                  |
| --- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Private repositories in App mode | Public repositories only in v1. Keep the architecture extensible so private repositories can be supported later through the GitHub App. |
| D2  | Sign-in library                  | Better Auth with GitHub sign-in.                                                                                                        |
| D3  | GitHub token for demo mode       | The signed-in user's own GitHub OAuth access token for demo-mode API requests.                                                          |

What these mean for the build:

- **D1:** visibility is checked at connect time and before every index run, behind the `PUBLIC_REPOSITORIES_ONLY` setting (default `true`). `repositories.visibility` and `repositories.mode` are stored, so allowing private App-mode repositories later is a policy change, not a schema change.
- **D2:** Better Auth owns the `users`, `accounts` and `sessions` tables, which arrive in Stage 2 through Drizzle migrations.
- **D3:** demo-mode GitHub calls use the signed-in user's token, read-only, so rate limits are per user (5,000 requests an hour) rather than shared per Vercel IP. Tokens are stored only by the auth library, encrypted at rest.

### Still open

| #   | Decision                        | Recommended                                  | Needed by |
| --- | ------------------------------- | -------------------------------------------- | --------- |
| D4  | Who can trigger AI in demo mode | Signed-in users with daily budgets           | Stage 6   |
| D5  | Embedding model                 | gemini-embedding-001 at 768 dims, normalized | Stage 4   |

### Implementation choices made in Stage 2

- **Sign-in uses a separate GitHub OAuth App**, not the GitHub App. Signing in through the GitHub App would need the App's "Email addresses" account permission, and a GitHub App user token may not reach public repositories in accounts where the App is not installed, which D3's demo needs. The GitHub App is used for one user-authorization step during install, to verify ownership.
- **Unauthenticated demo requests are allowed** alongside D3, because the Stage 2 request asked for unauthenticated limits to be handled honestly. Signed-in users always use their own token.

## Next: Stage 4 (after approval)

Code search on top of the index: split `repository_files` into chunks, embed them (decision D5), store vectors in pgvector, and keep them in step with each index run, re-embedding only chunks whose content hash changed.
