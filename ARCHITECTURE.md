# RepoLens architecture

This document describes the system as built. The approved plan ("RepoLens architecture and implementation plan", 17 Dec 2026) holds the full target design; sections below are marked **built** or **planned**.

## Overview

RepoLens is a modular monolith: one Next.js deployment on Vercel Hobby, durable background work in Vercel Workflow runs (planned, Stage 3), and all state in one Neon Postgres database with pgvector. There is no separate worker, queue or vector store.

Two product modes stay distinct (**built**, Stage 2): a read-only, stateless **public repository demo**, and a **GitHub App** integration with installations, repository selection and verified webhooks. Human-approved write actions arrive in Stage 8.

## Stack

| Concern    | Choice                                                                                            | Status                   |
| ---------- | ------------------------------------------------------------------------------------------------- | ------------------------ |
| Framework  | Next.js 16 App Router, React 19, TypeScript strict                                                | Built                    |
| Styling    | Tailwind CSS v4, shadcn/ui (base-nova, Base UI), lucide                                           | Built                    |
| Database   | Neon Postgres, pgvector                                                                           | Built                    |
| ORM        | Drizzle ORM 0.45, drizzle-kit 0.31, node-postgres                                                 | Built                    |
| Validation | Zod 4                                                                                             | Built                    |
| Tests      | Vitest 5 (unit and integration projects)                                                          | Built                    |
| Hosting    | Vercel Hobby, Node.js 24                                                                          | Deployed                 |
| Sign-in    | Better Auth 1.7 with a GitHub OAuth App (D2)                                                      | Built                    |
| GitHub     | GitHub App; Octokit core 7 with REST, paginate, retry and throttling plugins; @octokit/auth-app 8 | Built                    |
| Workflows  | Vercel Workflow SDK                                                                               | Planned (Stage 3)        |
| AI         | Gemini API and Gemini embeddings                                                                  | Planned (Stages 4, 6, 7) |

## Folder structure

```
repolens/
├─ app/                          # routes only: thin pages and route handlers
│  ├─ layout.tsx                 # root layout, fonts, metadata
│  ├─ globals.css                # Tailwind + shadcn theme tokens
│  ├─ (marketing)/page.tsx       # landing page at /
│  ├─ (app)/layout.tsx           # dashboard shell
│  ├─ (app)/dashboard/page.tsx   # overview
│  ├─ (app)/repos/page.tsx       # connect the App, choose repositories
│  ├─ (app)/demo/page.tsx        # public repository demo
│  ├─ api/health/route.ts        # GET /api/health
│  ├─ api/auth/[...all]/         # Better Auth (sign-in callback, session, sign-out)
│  ├─ api/github/                # install, installation-callback, authorize-callback
│  ├─ api/webhooks/github/       # POST webhook receiver
│  └─ api/demo/repository/       # GET public demo lookup (JSON)
├─ instrumentation.ts            # validates env at server start
├─ src/
│  ├─ server/                    # server-only; every module imports "server-only"
│  │  ├─ env.ts                  # Zod env schema, getServerEnv()
│  │  ├─ db/client.ts            # pg Pool + attachDatabasePool + Drizzle
│  │  ├─ db/schema/              # Drizzle tables (also read by drizzle-kit)
│  │  ├─ health/                 # checkDatabase(), getHealthReport()
│  │  ├─ auth/                   # Better Auth instance, session and user token helpers
│  │  ├─ actions/                # Server Actions (sign in/out, track repository)
│  │  ├─ github-api/             # mode-neutral Octokit client, rate-limit errors, ID helper
│  │  ├─ github-app/             # App auth, install flow, installations, selection, webhooks/
│  │  ├─ public-demo/            # demo lookups; no App, no database
│  │  └─ shared/                 # logger, log levels
│  ├─ components/
│  │  ├─ ui/                     # shadcn/ui primitives (generated, not hand-edited)
│  │  ├─ layout/                 # app shell, sidebar nav, mobile nav, page header
│  │  ├─ dashboard/              # dashboard cards
│  │  ├─ auth/ · repos/ · demo/  # server components for sign-in, /repos and /demo
│  └─ lib/                       # client-safe helpers, Zod contracts, nav config
├─ drizzle/                      # SQL migrations and drizzle-kit snapshots
├─ docs/github-app.md            # registering the OAuth App and GitHub App
├─ tests/{unit,integration,helpers,stubs}/
├─ drizzle.config.ts · vitest.config.mts · eslint.config.mjs · next.config.ts
└─ .env.example · PROJECT_PLAN.md · ARCHITECTURE.md · README.md
```

Later stages add `workflows/` and the remaining domain folders under `src/server` listed in the approved plan (`indexing/`, `search/`, `ai/`, `triage/`, `investigation/`, `review/`, `insights/`, `steps/`). The plan's single `github/` folder is split in three so the two product modes cannot leak into each other: `github-api/` (shared plumbing, knows no credentials), `github-app/` and `public-demo/`.

## Layering rules

1. **Routes are thin.** Pages and route handlers parse input, call a function in `src/server`, and shape the response. No business logic in `app/` or in components.
2. **Server code is fenced.** Every module in `src/server` (except Drizzle schema files, which drizzle-kit also loads outside Next.js) imports `server-only`, so importing it from a Client Component fails the build. A unit test enforces this.
3. **Client-safe code cannot reach the server.** ESLint blocks imports of `@/server/*`, `server-only`, `pg` and `drizzle-orm` from `src/lib`, `src/components/ui` and `src/components/layout`, and a unit test checks that no `"use client"` file imports `@/server/*`.
4. **One door for configuration.** Only `src/server/env.ts` reads `process.env` (the logger reads `LOG_LEVEL` itself so it can report env failures). ESLint forbids `process.env` in `app/`, `src/components` and `src/lib`. No variable uses the `NEXT_PUBLIC_` prefix.
5. **Services take their dependencies as arguments.** `checkDatabase(probe, options)` and `getHealthReport(deps)` accept probes, clocks and loggers so they are unit-tested without a database.
6. **Product modes stay apart.** `src/server/public-demo` may not import `github-app`, `db` or `auth`; `github-app` may not import `public-demo`; `github-api` imports neither. A unit test enforces all three.
7. **Shared contracts are Zod schemas in `src/lib/schemas`.** The health route's response type comes from `healthReportSchema`, which tests also use to validate real responses.

## Rendering model

Cache Components is on (the create-next-app default). Anything that reads the database must run at request time, so:

- `GET /api/health` calls `connection()` before querying.
- The dashboard's `SystemStatusCard` calls `connection()` and sits inside `<Suspense>`; the rest of the page is prerendered as a static shell (`◐ Partial Prerender` in the build output).

## Database

### Connection

Vercel Fluid compute is the default for new projects, and Neon's guidance for Fluid compute is a TCP connection pool rather than the HTTP driver. `src/server/db/client.ts`:

- creates one `pg` `Pool` per function instance (`max 5`, `idleTimeoutMillis 5000`, `connectionTimeoutMillis 5000`), lazily on first use;
- calls `attachDatabasePool(pool)` from `@vercel/functions` so idle connections close before an instance suspends;
- logs and absorbs idle-client errors (for example when Neon scales to zero) instead of crashing;
- caches the pool on `globalThis` so dev hot reloads reuse it.

`DATABASE_URL` is Neon's **pooled** string (host contains `-pooler`). `DATABASE_URL_UNPOOLED` is the **direct** string, used only by drizzle-kit for migrations.

### Migrations

Generated by drizzle-kit into `drizzle/`, applied with `npm run db:migrate` (or `migrate()` from `drizzle-orm/node-postgres/migrator` in tests).

| Migration                    | Kind      | Effect                                                                            |
| ---------------------------- | --------- | --------------------------------------------------------------------------------- |
| `0000_enable_pgvector`       | Custom    | `CREATE EXTENSION IF NOT EXISTS vector`                                           |
| `0001_create_audit_log`      | Generated | `audit_log` table and indexes                                                     |
| `0002_audit_log_append_only` | Custom    | Trigger that raises on any UPDATE or DELETE of `audit_log`                        |
| `0003_github_integration`    | Generated | Better Auth tables, GitHub installations, repositories, user links, webhook inbox |

### Tables (built)

`audit_log`: `id` (bigint identity), `actor`, `action`, `target_type`, `target_id`, `metadata` (jsonb, default `{}`), `created_at` (timestamptz). Indexed on `created_at` and `(target_type, target_id)`. Append-only.

Built in Stage 2:

| Table                  | Owner       | Key columns and rules                                                                                                                                                                                                                                                  |
| ---------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                | Better Auth | `id`, `name`, `email` (unique), `image`                                                                                                                                                                                                                                |
| `accounts`             | Better Auth | `provider_id` `github`, `account_id` = GitHub user ID, `access_token` (encrypted with XChaCha20-Poly1305 by `encryptOAuthTokens`)                                                                                                                                      |
| `sessions`             | Better Auth | `token` (unique), `expires_at` (7 days, refreshed daily)                                                                                                                                                                                                               |
| `verifications`        | Better Auth | OAuth state during sign-in                                                                                                                                                                                                                                             |
| `github_installations` | GitHub App  | `github_installation_id` (unique), account login, ID and type, `repository_selection`, `permissions`, `events`, `suspended_at`, `deleted_at` (uninstall keeps the row for audit). No credentials.                                                                      |
| `user_installations`   | GitHub App  | (`user_id`, `installation_id`) primary key; written only after GitHub confirms the user can access the installation                                                                                                                                                    |
| `repositories`         | GitHub App  | `github_repo_id` (unique), `mode` (`github_app`), `visibility`, `default_branch`, `archived`, `latest_observed_sha`, `indexed_commit_sha`, `selected_at`, `removed_at`. CHECK `repositories_selected_public_only`: a non-public repository can never be selected (D1). |
| `webhook_deliveries`   | Webhooks    | `delivery_id` (primary key, GitHub's GUID), event, action, installation and repository IDs, `payload_sha256`, `payload` (null for private repositories), `status` (`processing`, `processed`, `skipped`, `failed`), `attempts`, `outcome`, `last_error`                |

The remaining tables in the approved design arrive with the stage that first uses them.

## API

| Method | Route         | Auth   | Status | Notes                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------- | ------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health` | Public | Built  | 200 when the database answers `select 1` within 3 s, else 503. Body: `status`, `timestamp`, `version` (short commit SHA on Vercel, else `local`), `checks.database` (`up` with `latencyMs`, or `down` with `latencyMs` and `reason: timeout \| unreachable`). No hostnames or driver messages; those go to the server log only. |

| GET | `/api/auth/*` | Better Auth | Built | GitHub sign-in start and callback, session, sign-out. 503 when sign-in is not configured. |
| GET | `/api/github/install` | Session | Built | Signs install state, sets the nonce cookie, redirects to the App's install page. |
| GET | `/api/github/installation-callback` | Session + state | Built | The App's setup URL. Verifies state, then redirects to GitHub user authorization with a second state that carries the installation ID. |
| GET | `/api/github/authorize-callback` | Session + state | Built | Verifies state, proves access with a short-lived user token, stores the installation, redirects to `/repos?github=<result>`. |
| POST | `/api/webhooks/github` | HMAC signature | Built | See "Webhooks". 401 bad signature, 400 bad headers or body, 413 over 25 MB, 200 processed/skipped/duplicate, 500 processing failed (redeliverable), 503 App not configured. |
| GET | `/api/demo/repository?url=` | Optional session | Built | Public demo lookup. 400 bad URL, 404 not found or not public, 429 with `Retry-After` when GitHub's limit is used up, 502 GitHub error. |

Repository selection is a Server Action (`setRepositoryTracking`) rather than a route; Next.js checks its origin. All other routes in the approved plan are planned.

## Environment variables

Validated by `serverEnvSchema` in `src/server/env.ts` at server start (`instrumentation.ts` → `register()`), so a misconfigured deployment fails at boot with a list such as `DATABASE_URL: is required`. `next build` does not need them.

| Variable                                                                                                                                      | Required | Purpose                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                                                | Yes      | Neon pooled connection string                                                                           |
| `DATABASE_URL_UNPOOLED`                                                                                                                       | No       | Neon direct connection string for migrations                                                            |
| `LOG_LEVEL`                                                                                                                                   | No       | `debug`, `info` (default), `warn`, `error`                                                              |
| `NODE_ENV`                                                                                                                                    | No       | Set by Next.js                                                                                          |
| `VERCEL_GIT_COMMIT_SHA`                                                                                                                       | No       | Set by Vercel; labels health responses                                                                  |
| `TEST_DATABASE_URL`                                                                                                                           | Tests    | Disposable Postgres for integration tests                                                               |
| `BETTER_AUTH_SECRET`                                                                                                                          | Group A  | 32+ characters. Signs sessions, encrypts stored tokens, and (through a derived key) signs install state |
| `BETTER_AUTH_URL`                                                                                                                             | Group A  | Public origin; also decides Secure cookies (https)                                                      |
| `GITHUB_OAUTH_CLIENT_ID` / `_SECRET`                                                                                                          | Group A  | OAuth App for sign-in                                                                                   |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | Group B  | The GitHub App. Group B requires group A.                                                               |
| `PUBLIC_REPOSITORIES_ONLY`                                                                                                                    | No       | D1. Defaults to `true`; v1 rejects any other value                                                      |

Each group is all-or-none: a deployment with neither group boots and shows "not configured" on `/repos` (the demo still works anonymously); a partly filled group fails at boot naming every missing variable. Setup steps are in [docs/github-app.md](docs/github-app.md). Variables for Gemini, budgets and limits are added in the stage that uses them.

## Logging

`src/server/shared/logger.ts` writes one JSON object per line with `time`, `level`, `event` and fields. Values under keys that look like secrets (`password`, `secret`, `token`, `apiKey`, `privateKey`, `authorization`, `cookie`, `databaseUrl`, `connectionString`) are replaced with `[REDACTED]` at any depth. Errors are logged as name, message and cause, without stacks.

## Sign-in (D2)

Better Auth with the Drizzle adapter (`usePlural`), a GitHub OAuth App and database sessions. Scopes are Better Auth's defaults, `read:user` and `user:email`. Tokens are encrypted at rest. Email and password sign-in is off. Sign-in and sign-out are Server Actions that call `auth.api` with the `nextCookies` plugin. `getSignedInUser()` adds the numeric GitHub user ID from `accounts`, which the install flow compares against GitHub's answer.

## GitHub App integration

**Clients.** `github-api/client.ts` builds Octokit with REST methods, pagination, `retry` (2 retries of transient errors) and `throttling`. On a rate limit the throttling hook retries once only if GitHub asks for a wait of 10 seconds or less (configurable); otherwise the request fails fast, because a serverless request cannot wait for an hourly reset. `toGitHubError()` turns failures into `GitHubRateLimitError` (`primary` when `x-ratelimit-remaining` is 0, `secondary` on `retry-after` or GitHub's secondary-limit message; with `resetAt` and `retryAfterSeconds`) or `GitHubApiError` (status and request ID, no response body). Octokit's own console logging goes through the redacting logger.

**Tokens.** `github-app/clients.ts` keeps one `@octokit/auth-app` instance per server instance. It signs the App JWT and caches installation tokens in memory until shortly before their one-hour expiry. Every installation token is requested with `permissions: { metadata: read, contents: read, issues: read }`, and selection narrows it to the one repository it reads. Nothing writes a token to the database or logs; a unit test fails if any server code mentions a `"write"` permission. The comment-write token arrives with approvals in Stage 8.

**Install flow.** Two GitHub round trips, each with its own HMAC-signed state bound to the user, a purpose, an expiry (15 minutes) and a nonce held in an HttpOnly `SameSite=Lax` cookie (`__Host-` over HTTPS). The setup URL's `installation_id` is never trusted: a short-lived GitHub App user token must show both that the GitHub account matches the signed-in user and that `/user/installations` contains the installation. The token is then revoked. Diagram and failure codes: [docs/github-app.md](docs/github-app.md). The flow logic is plain functions in `install-flow.ts`; route handlers only apply the returned cookie and redirect.

**Repository selection.** `/repos` lists repositories from installations the user verified. "Track" re-reads the repository from GitHub with a single-repository read-only token, refreshes visibility, default branch and archived state, and then applies `checkRepositoryEligibility()`: public, not archived, still reachable (D1). The database CHECK repeats the public-only rule. Changing which repositories the App can reach happens on GitHub ("Change access on GitHub"), and webhooks bring the change back.

## Webhooks

`POST /api/webhooks/github` → `receiveWebhook()`:

1. Read the raw body; refuse over 25 MB.
2. Verify `X-Hub-Signature-256` (HMAC-SHA256 of the raw bytes, constant-time comparison) before parsing anything. Unsigned or wrongly signed requests get 401 and leave no row.
3. Validate `X-GitHub-Delivery` and `X-GitHub-Event`, parse JSON.
4. **Claim** the delivery: `INSERT … ON CONFLICT (delivery_id) DO NOTHING`. If the row exists, take it over only when it `failed` or has been `processing` for over 5 minutes (a crashed attempt), in one guarded `UPDATE`. Anyone else gets 200 `duplicate` and the handler does not run. A reused delivery ID with a different body hash is logged.
5. Run the handler and mark the row `processed` or `skipped` **in one transaction**, so a failure leaves no half-applied writes. On failure the row is marked `failed` and the response is 500; GitHub does not redeliver automatically, but a manual redelivery reclaims and retries it.

Handlers only write to the database, so a response is well within GitHub's 10-second limit:

| Event                       | Handling                                                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `installation`              | `created` stores the installation and its repositories; `suspend`, `unsuspend`, `new_permissions_accepted` update it; `deleted` sets `deleted_at` and marks every repository removed and unselected, with an audit entry |
| `installation_repositories` | Upserts the installation (so out-of-order delivery is fine), adds and removes repositories                                                                                                                               |
| `push`                      | For a known public repository, refreshes metadata and stores the default branch's new head in `latest_observed_sha` (Stage 4 syncs from it)                                                                              |
| `issues`                    | For a tracked public repository, records `opened`, `edited`, `reopened`, `closed`. Stage 3 turns these into workflow runs.                                                                                               |
| `ping`, anything else       | Stored as `skipped`                                                                                                                                                                                                      |

D1 in webhooks: payloads from private repositories are not stored (`payload` is null), and an event that shows a tracked repository became private removes its selection.

This is at-least-once processing, not exactly-once. The design doc's outbox and workflow dispatch are Stage 3.

## Public repository demo (D3)

`/demo?url=…` and `GET /api/demo/repository?url=…`. `parseRepositoryUrl()` (client-safe, `src/lib`) accepts `https://github.com/owner/repo` in its common forms (http, `www.`, `.git`, trailing slash, deeper paths, `github.com/owner/repo`, `owner/repo`) and refuses other hosts, ports, embedded credentials, SSH remotes, invalid owner or repository names and GitHub's reserved paths. `getPublicRepository()` then makes at most two requests: repository metadata, and one page of 30 open issues (pull requests filtered out). It refuses anything GitHub reports as non-public.

Requests use the signed-in user's own OAuth token (D3, 5,000 an hour) or, for visitors who are not signed in, no token. The page says which, shows remaining quota and reset time from GitHub's headers, and explains that the anonymous limit is 60 an hour **shared by everyone on the server's IP address**. When the limit is used up the lookup fails with the reset time; it is not retried. Anonymous results are cached in memory per instance for two minutes; results fetched with a user's token are never cached. Nothing is written to the database.

## Testing

| Project       | Command                    | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit`        | `npm test`                 | Stage 1 tests, plus: webhook signatures (GitHub's published test vector, tampering, wrong secret, malformed headers); webhook receiving (duplicate and concurrent duplicate deliveries, failed-then-redelivered, ping and unsupported events, private payloads not stored); install state (tampering, expiry, wrong purpose, wrong user, other browser); install flow (redirects, forged or missing state, inaccessible installation, account mismatch, token revoked); rate-limit classification; URL parsing; demo lookups against a fake GitHub (anonymous and user tokens, cache, rate limit, not public, not found); env groups; mode separation |
| `integration` | `npm run test:integration` | Stage 1 tests, plus against real Postgres: installation and repository events, out-of-order events, uninstall, suspension, duplicate and concurrent duplicate deliveries applied once, rollback of a failed handler and successful redelivery, abandoned-claim takeover, push and issues handling, private-repository privacy, the public-only CHECK, verified installation storage and idempotent re-run, per-user isolation, repository selection rules                                                                                                                                                                                             |

Integration tests need `TEST_DATABASE_URL` pointing at a disposable Postgres where the user can create extensions; they drop and recreate the `public` schema. In CI this is a `pgvector/pgvector:pg18` service container.

In Vitest, `server-only` is aliased to an empty module (`tests/stubs/server-only.ts`), because the real package throws outside a React Server Components bundle.

## Security notes

- No secrets in code; `.env*` files are git-ignored except `.env.example`, which a test keeps empty.
- Env validation errors never include values.
- The health endpoint exposes only status, latency and a short commit SHA.
- Database errors are reduced to `timeout` or `unreachable` publicly; details are logged server-side with redaction.
- `audit_log` cannot be updated or deleted by application queries. Installation connects, uninstalls and repository (de)selection are written to it.
- GitHub App private key, client secrets and webhook secret live only in environment variables. Installation tokens live only in memory. User tokens for the install check are revoked after two calls. Sign-in tokens are encrypted at rest.
- Webhooks are authenticated by HMAC before any parsing or storage; the install callback's `installation_id` is verified with GitHub, not trusted.
- Redirect targets are built from fixed result codes and resolved against `BETTER_AUTH_URL`, never the request's Host header; pages show messages for known codes only.
- Content from private repositories is not stored (D1), and the database refuses to select a non-public repository.
