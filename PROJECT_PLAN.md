# RepoLens project plan

RepoLens: _Investigate smarter. Resolve faster._ A repository intelligence and issue investigation platform.

The full architecture and roadmap were approved on 17 Dec 2026 ("RepoLens architecture and implementation plan"). This file tracks progress against it. Each stage ends with lint, format check, type check, unit tests, integration tests and a production build passing, and waits for approval before the next stage starts.

The approved plan numbered repository bootstrap as Stage 0 and the database foundation as Stage 1. Both are delivered together here as **Stage 1: Project foundation**; later stage numbers are unchanged.

## Status

| Stage | Scope                          | Status                           |
| ----- | ------------------------------ | -------------------------------- |
| 1     | Project foundation             | **Complete, merged 18 Dec 2026** |
| 2     | GitHub integration             | **Complete, awaiting approval**  |
| 3     | Durable workflow dispatch      | Not started                      |
| 4     | Repository indexing            | Not started                      |
| 5     | History and correlation        | Not started                      |
| 6     | Intelligent triage             | Not started                      |
| 7     | Investigation engine           | Not started                      |
| 8     | Human review and feedback      | Not started                      |
| 9     | Engineering insights           | Not started                      |
| 10    | Demo, evaluation and hardening | Not started                      |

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

## Next: Stage 3 (after approval)

Durable processing of the webhook events Stage 2 records: transactional outbox, Vercel Workflow dispatch with the run ID stored, retry of pending events, and the issue-processing workflow skeleton.
