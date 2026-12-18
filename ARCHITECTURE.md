# RepoLens architecture

This document describes the system as built. The approved plan ("RepoLens architecture and implementation plan", 17 Dec 2026) holds the full target design; sections below are marked **built** or **planned**.

## Overview

RepoLens is a modular monolith: one Next.js deployment on Vercel Hobby, durable background work in Vercel Workflow runs (planned, Stage 3), and all state in one Neon Postgres database with pgvector. There is no separate worker, queue or vector store.

Two product modes stay distinct (planned, Stage 2 onward): a read-only **public repository demo**, and a **GitHub App** integration with webhooks and human-approved write actions.

## Stack

| Concern    | Choice                                                  | Status                   |
| ---------- | ------------------------------------------------------- | ------------------------ |
| Framework  | Next.js 16 App Router, React 19, TypeScript strict      | Built                    |
| Styling    | Tailwind CSS v4, shadcn/ui (base-nova, Base UI), lucide | Built                    |
| Database   | Neon Postgres, pgvector                                 | Built                    |
| ORM        | Drizzle ORM 0.45, drizzle-kit 0.31, node-postgres       | Built                    |
| Validation | Zod 4                                                   | Built                    |
| Tests      | Vitest 5 (unit and integration projects)                | Built                    |
| Hosting    | Vercel Hobby, Node.js 24                                | Ready, not deployed      |
| Workflows  | Vercel Workflow SDK                                     | Planned (Stage 3)        |
| GitHub     | GitHub App, Octokit                                     | Planned (Stage 2)        |
| AI         | Gemini API and Gemini embeddings                        | Planned (Stages 4, 6, 7) |

## Folder structure

```
repolens/
├─ app/                          # routes only: thin pages and route handlers
│  ├─ layout.tsx                 # root layout, fonts, metadata
│  ├─ globals.css                # Tailwind + shadcn theme tokens
│  ├─ (marketing)/page.tsx       # landing page at /
│  ├─ (app)/layout.tsx           # dashboard shell
│  ├─ (app)/dashboard/page.tsx   # overview
│  └─ api/health/route.ts        # GET /api/health
├─ instrumentation.ts            # validates env at server start
├─ src/
│  ├─ server/                    # server-only; every module imports "server-only"
│  │  ├─ env.ts                  # Zod env schema, getServerEnv()
│  │  ├─ db/client.ts            # pg Pool + attachDatabasePool + Drizzle
│  │  ├─ db/schema/              # Drizzle tables (also read by drizzle-kit)
│  │  ├─ health/                 # checkDatabase(), getHealthReport()
│  │  └─ shared/                 # logger, log levels
│  ├─ components/
│  │  ├─ ui/                     # shadcn/ui primitives (generated, not hand-edited)
│  │  ├─ layout/                 # app shell, sidebar nav, mobile nav, page header
│  │  └─ dashboard/              # dashboard cards
│  └─ lib/                       # client-safe helpers, Zod contracts, nav config
├─ drizzle/                      # SQL migrations and drizzle-kit snapshots
├─ tests/{unit,integration,stubs}/
├─ drizzle.config.ts · vitest.config.mts · eslint.config.mjs · next.config.ts
└─ .env.example · PROJECT_PLAN.md · ARCHITECTURE.md · README.md
```

Later stages add `workflows/` and the domain folders under `src/server` listed in the approved plan (`github/`, `indexing/`, `search/`, `ai/`, `triage/`, `investigation/`, `review/`, `insights/`, `steps/`).

## Layering rules

1. **Routes are thin.** Pages and route handlers parse input, call a function in `src/server`, and shape the response. No business logic in `app/` or in components.
2. **Server code is fenced.** Every module in `src/server` (except Drizzle schema files, which drizzle-kit also loads outside Next.js) imports `server-only`, so importing it from a Client Component fails the build. A unit test enforces this.
3. **Client-safe code cannot reach the server.** ESLint blocks imports of `@/server/*`, `server-only`, `pg` and `drizzle-orm` from `src/lib`, `src/components/ui` and `src/components/layout`, and a unit test checks that no `"use client"` file imports `@/server/*`.
4. **One door for configuration.** Only `src/server/env.ts` reads `process.env` (the logger reads `LOG_LEVEL` itself so it can report env failures). ESLint forbids `process.env` in `app/`, `src/components` and `src/lib`. No variable uses the `NEXT_PUBLIC_` prefix.
5. **Services take their dependencies as arguments.** `checkDatabase(probe, options)` and `getHealthReport(deps)` accept probes, clocks and loggers so they are unit-tested without a database.
6. **Shared contracts are Zod schemas in `src/lib/schemas`.** The health route's response type comes from `healthReportSchema`, which tests also use to validate real responses.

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

| Migration                    | Kind      | Effect                                                     |
| ---------------------------- | --------- | ---------------------------------------------------------- |
| `0000_enable_pgvector`       | Custom    | `CREATE EXTENSION IF NOT EXISTS vector`                    |
| `0001_create_audit_log`      | Generated | `audit_log` table and indexes                              |
| `0002_audit_log_append_only` | Custom    | Trigger that raises on any UPDATE or DELETE of `audit_log` |

### Tables (built)

`audit_log`: `id` (bigint identity), `actor`, `action`, `target_type`, `target_id`, `metadata` (jsonb, default `{}`), `created_at` (timestamptz). Indexed on `created_at` and `(target_type, target_id)`. Append-only.

The remaining 25 tables in the approved design arrive with the stage that first uses them, starting with the identity tables in Stage 2.

## API

| Method | Route         | Auth   | Status | Notes                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------- | ------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health` | Public | Built  | 200 when the database answers `select 1` within 3 s, else 503. Body: `status`, `timestamp`, `version` (short commit SHA on Vercel, else `local`), `checks.database` (`up` with `latencyMs`, or `down` with `latencyMs` and `reason: timeout \| unreachable`). No hostnames or driver messages; those go to the server log only. |

All other routes in the approved plan are planned.

## Environment variables

Validated by `serverEnvSchema` in `src/server/env.ts` at server start (`instrumentation.ts` → `register()`), so a misconfigured deployment fails at boot with a list such as `DATABASE_URL: is required`. `next build` does not need them.

| Variable                | Required | Purpose                                      |
| ----------------------- | -------- | -------------------------------------------- |
| `DATABASE_URL`          | Yes      | Neon pooled connection string                |
| `DATABASE_URL_UNPOOLED` | No       | Neon direct connection string for migrations |
| `LOG_LEVEL`             | No       | `debug`, `info` (default), `warn`, `error`   |
| `NODE_ENV`              | No       | Set by Next.js                               |
| `VERCEL_GIT_COMMIT_SHA` | No       | Set by Vercel; labels health responses       |
| `TEST_DATABASE_URL`     | Tests    | Disposable Postgres for integration tests    |

Variables for GitHub, Gemini, budgets and limits are added to the schema and `.env.example` in the stage that uses them.

## Logging

`src/server/shared/logger.ts` writes one JSON object per line with `time`, `level`, `event` and fields. Values under keys that look like secrets (`password`, `secret`, `token`, `apiKey`, `privateKey`, `authorization`, `cookie`, `databaseUrl`, `connectionString`) are replaced with `[REDACTED]` at any depth. Errors are logged as name, message and cause, without stacks.

## Testing

| Project       | Command                    | Covers                                                                                                                                                                                                |
| ------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit`        | `npm test`                 | Env parsing and `.env.example`, logger redaction, database check (up, unreachable, timeout), health report, health route (200/503, no-store), navigation, health display copy, server/client boundary |
| `integration` | `npm run test:integration` | Migrations from an empty database, pgvector operator, idempotent re-run, `audit_log` insert and append-only trigger, health check against live and dead servers                                       |

Integration tests need `TEST_DATABASE_URL` pointing at a disposable Postgres where the user can create extensions; they drop and recreate the `public` schema. In CI this is a `pgvector/pgvector:pg18` service container.

In Vitest, `server-only` is aliased to an empty module (`tests/stubs/server-only.ts`), because the real package throws outside a React Server Components bundle.

## Security notes for this stage

- No secrets in code; `.env*` files are git-ignored except `.env.example`, which a test keeps empty.
- Env validation errors never include values.
- The health endpoint exposes only status, latency and a short commit SHA.
- Database errors are reduced to `timeout` or `unreachable` publicly; details are logged server-side with redaction.
- `audit_log` cannot be updated or deleted by application queries.
