# RepoLens project plan

RepoLens: _Investigate smarter. Resolve faster._ A repository intelligence and issue investigation platform.

The full architecture and roadmap were approved on 17 Dec 2026 ("RepoLens architecture and implementation plan"). This file tracks progress against it. Each stage ends with lint, format check, type check, unit tests, integration tests and a production build passing, and waits for approval before the next stage starts.

The approved plan numbered repository bootstrap as Stage 0 and the database foundation as Stage 1. Both are delivered together here as **Stage 1: Project foundation**; later stage numbers are unchanged.

## Status

| Stage | Scope                                | Status                           |
| ----- | ------------------------------------ | -------------------------------- |
| 1     | Project foundation                   | **Complete, merged 18 Dec 2026** |
| 2     | Sign-in and GitHub access            | Not started, awaiting go-ahead   |
| 3     | Webhook intake and workflow skeleton | Not started                      |
| 4     | Repository indexing                  | Not started                      |
| 5     | History and correlation              | Not started                      |
| 6     | Intelligent triage                   | Not started                      |
| 7     | Investigation engine                 | Not started                      |
| 8     | Human review and feedback            | Not started                      |
| 9     | Engineering insights                 | Not started                      |
| 10    | Demo, evaluation and hardening       | Not started                      |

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

## Next: Stage 2 (after approval)

GitHub sign-in with Better Auth (D2), GitHub App registration and installation callback, Octokit factories for app, installation and user tokens, pagination and rate-limit wrapper, public-only check (D1), demo-mode requests with the user's own token (D3), and the identity tables. Exit: a user signs in, installs the App on a public repo and sees it listed; a private repo is refused.
