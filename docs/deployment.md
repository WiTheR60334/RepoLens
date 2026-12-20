# Deploying RepoLens

This is the complete path from an empty Vercel and Neon account to a working deployment. Steps 1 to 4 give you the public demo and the health check. Steps 5 to 8 add sign-in, the GitHub App, indexing, AI triage and investigations, and human review. Each feature that is not configured says "not configured" in the app instead of failing.

Variables are described in [`.env.example`](../.env.example) and validated at server start by `src/server/env.ts`. A partly configured group (for example three of the four sign-in variables) stops the server with a list of what is missing, without printing any value.

| Step | What                                 | Needed for                                     |
| ---- | ------------------------------------ | ---------------------------------------------- |
| 1    | Neon database                        | Everything                                     |
| 2    | Apply migrations                     | Everything                                     |
| 3    | Vercel project                       | Everything                                     |
| 4    | Verify the base deployment           | Health check, public demo                      |
| 5    | GitHub sign-in (OAuth App)           | Signing in, demo with the user's own quota     |
| 6    | GitHub App                           | Connecting repositories, webhooks, indexing    |
| 7    | Gemini API key                       | Triage, duplicates, investigations, reanalysis |
| 8    | Cron, firewall rule and final checks | Catch-up of missed work, abuse protection      |

## 1. Neon

1. Create a project at [console.neon.tech](https://console.neon.tech). Pick the region closest to your Vercel functions region (Vercel's default is Washington, D.C., `iad1`, so choose AWS `us-east-1`). Postgres 17 or 18 both work; CI tests against 18.
2. Open **Connect** on the project dashboard and copy two connection strings for the `neondb` database (or one you create):
   - **Pooled** (host contains `-pooler`): this is `DATABASE_URL`, used by the app.
   - **Direct** (toggle "Connection pooling" off): this is `DATABASE_URL_UNPOOLED`, used only by migrations.
     Both must end in `?sslmode=require` (Neon adds it).
3. Optional but recommended: create branches named `development` and `preview` from `main` so local work and Vercel previews never touch production data. The Neon integration in the Vercel Marketplace can create a branch per preview deployment and set the variables for you; if you use it, skip setting `DATABASE_URL` by hand in step 3.

The `vector` extension (pgvector) is created by the first migration. Neon allows it for the database owner; no support ticket is needed.

## 2. Apply migrations

Migrations live in `drizzle/` and are applied with drizzle-kit over the direct connection. Run them from a checkout of the commit you are about to deploy, before that deployment goes live:

```bash
npm ci
DATABASE_URL_UNPOOLED='postgresql://…direct…' DATABASE_URL='postgresql://…pooled…' npm run db:migrate
```

Repeat for every Neon branch that a deployment uses (production, development, preview). `npm run db:migrate` is idempotent: it records applied migrations in `drizzle.__drizzle_migrations` and applies only new ones, each in a transaction. Migrations are additive (new tables, columns and indexes); none drops data, so the previous deployment keeps working against the migrated schema while the new one rolls out.

To check what will run first: `npx drizzle-kit check` (journal is consistent) and `npx drizzle-kit generate` (must print "No schema changes").

## 3. Vercel project

1. **Import** the GitHub repository at [vercel.com/new](https://vercel.com/new). Framework preset: Next.js. Leave build and output settings at their defaults; Node.js comes from `package.json` (`24.x`).
2. **Project Settings → Environment Variables.** For Production (and Preview, pointing at the preview branch):
   - `DATABASE_URL`: the pooled Neon string.
   - `DATABASE_URL_UNPOOLED`: the direct Neon string (only used if you run migrations from a Vercel environment; harmless otherwise).
     Mark secrets as **Sensitive**.
3. **Project Settings → Environment Variables → "Automatically expose System Environment Variables": on.** The Workflow SDK needs `VERCEL_DEPLOYMENT_ID`; without it every durable workflow (indexing, triage, issue sync, investigations) fails to start.
4. **Project Settings → Functions:** Fluid compute should be on (the default for new projects). The database pool (`src/server/db/client.ts`) is sized for it: up to 5 connections per instance, closed when idle through `attachDatabasePool`.
5. **Deploy.**

Preview deployments sit behind Vercel Authentication by default. GitHub cannot reach a preview's webhook or OAuth callback, so test GitHub round trips on the production origin (or a custom domain without protection).

## 4. Verify the base deployment

```bash
curl -s https://YOUR_ORIGIN/api/health
# {"status":"ok",…,"checks":{"database":{"status":"up",…}}}
E2E_BASE_URL=https://YOUR_ORIGIN npm run test:e2e
```

The end-to-end smoke suite only reads. It checks health, security headers, that every page renders, that the public demo answers without the GitHub App, and that unsigned webhooks and unauthenticated cron calls are refused. At this point `/demo` works for anyone: see [demo.md](demo.md).

## 5. GitHub sign-in

Create a GitHub **OAuth App** (not the GitHub App) as described in [github-app.md § 1](github-app.md#1-oauth-app-for-sign-in), with callback `https://YOUR_ORIGIN/api/auth/callback/github`. Then set all four:

| Variable                     | Value                                               |
| ---------------------------- | --------------------------------------------------- |
| `BETTER_AUTH_SECRET`         | `openssl rand -base64 32` (32+ characters)          |
| `BETTER_AUTH_URL`            | `https://YOUR_ORIGIN`, no trailing slash            |
| `GITHUB_OAUTH_CLIENT_ID`     | From the OAuth App                                  |
| `GITHUB_OAUTH_CLIENT_SECRET` | From the OAuth App ("Generate a new client secret") |

`BETTER_AUTH_SECRET` also encrypts stored GitHub tokens and signs the install state, so rotating it signs everyone out and makes stored sign-in tokens unreadable (users simply sign in again). Redeploy after changing variables.

## 6. GitHub App

Register the App exactly as in [github-app.md § 2](github-app.md#2-github-app-for-repository-access): the URLs, the minimum permissions (Metadata read, Contents read, Issues read and write, Pull requests read), and the Issues, Push and Pull request events. Then set all six:

`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` (PEM, `\n` for newlines on one line), `GITHUB_APP_WEBHOOK_SECRET` (`openssl rand -hex 32`).

The App needs sign-in (step 5) in the same environment. Redeploy, sign in, open **Repositories → Connect repositories**, install the App on an account, choose public repositories and track one. The App's **Advanced → Recent deliveries** page should show `200` responses.

Webhook bodies: Vercel accepts request bodies up to 4.5 MB by default. GitHub caps deliveries at 25 MB, and a push with very many commits or a large installation event can exceed 4.5 MB; Vercel then answers 413 and the delivery shows as failed. Nothing is lost for indexing, because the daily catch-up (step 8) compares each tracked repository with GitHub. On Pro and Enterprise you can raise the limit to 20 MiB (public beta: Fluid compute, Performance memory, and `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`).

## 7. Gemini API

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey) under a Google Cloud project you control. For production, use a project with billing enabled; the free tier allows roughly 500 Flash-Lite requests a day and returns frequent 503s at busy times.
2. Set `GEMINI_API_KEY` in Vercel (Sensitive). Use a **separate key and project** for the evaluation workflow in GitHub Actions, so evaluations do not spend production quota.
3. Optional tuning (defaults in `src/server/ai/config.ts`):

| Variable                     | Default                 | Notes                                                                     |
| ---------------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `GEMINI_CLASSIFY_MODEL`      | `gemini-3.5-flash-lite` | Classification                                                            |
| `GEMINI_DUPLICATE_MODEL`     | `gemini-3.5-flash-lite` | Duplicate judging; a larger model is better on a paid tier                |
| `GEMINI_INVESTIGATION_MODEL` | `gemini-3.5-flash-lite` | One large request per investigation; a larger model gives better reports  |
| `GEMINI_EMBEDDING_MODEL`     | `gemini-embedding-001`  | Stored at 768 dimensions; changing it re-embeds on next use               |
| `GEMINI_TIMEOUT_MS`          | `30000`                 | Per request                                                               |
| `AI_DAILY_REQUEST_LIMIT`     | `500`                   | RepoLens's own app-wide budget over any 24 hours; set it below your quota |
| `TRIAGE_AUTO`                | `true`                  | Triage new and reopened issues from webhooks                              |

How quota and errors behave: every call goes through `src/server/ai/gateway.ts`. Transient errors (503, timeouts) are retried with backoff. Per-minute rate limits and daily quota exhaustion (`429 RESOURCE_EXHAUSTED`) pause the durable workflow until the reset instead of failing it, so queued issues are processed later, not lost. When `AI_DAILY_REQUEST_LIMIT` is reached, work waits for the rolling window. Invalid keys, unknown models and blocked prompts fail the run with a readable reason on the issue page. Every call, cache hit and error is recorded in `ai_calls`.

## 8. Cron, firewall rule and final checks

1. **Cron.** `vercel.json` schedules `GET /api/cron/indexing` daily at 06:00 UTC. Set `CRON_SECRET` (`openssl rand -hex 32`, at least 16 characters); Vercel sends it as a bearer token. The job resumes stalled index, triage and investigation runs, and catches up repositories that missed a push. Without `CRON_SECRET` the endpoint answers 503 and does nothing. Vercel is migrating Cron Jobs to Schedules after June 2027; the `crons` key keeps working and needs no change.
2. **Firewall rate limit (recommended).** RepoLens limits anonymous demo lookups per visitor in memory, which is per function instance. For a hard limit across instances, add one Vercel WAF rule (available on every plan, one rule on Hobby): Firewall → Configure → New Rule, **If** Request Path **Starts with** `/api/demo` (add `/demo` as a second condition group with OR), **Then** Rate Limit, Fixed Window, 60 s, 20 requests, key IP, action 429. Review Changes → Publish.
3. **Run the checks again:** `curl /api/health`, `E2E_BASE_URL=… npm run test:e2e`, then sign in, track a repository, open an issue, press **Triage now** and **Investigate**, draft a comment and approve it on a test issue.

## Updating and rolling back

- **New release:** merge to `main` → apply any new migrations to the production branch (step 2) → Vercel deploys `main`. CI (`.github/workflows/ci.yml`) runs lint, format, type check, unit, integration, build and end-to-end smoke tests on every pull request.
- **Rollback:** Vercel → Deployments → previous deployment → **Instant Rollback**. Migrations are additive, so the older code runs against the newer schema. Restore data with Neon's point-in-time restore (branch from a timestamp) only if data itself is damaged.
- **Rotating secrets:** change the variable in Vercel and redeploy. Rotating `GITHUB_APP_WEBHOOK_SECRET` must be done in the App settings and Vercel at the same moment, or deliveries fail with 401 until both match (GitHub can redeliver them).

## Local development

```bash
cp .env.example .env.local      # set DATABASE_URL (local Postgres with pgvector, or a Neon dev branch)
npm ci
npm run db:migrate
npm run dev                     # http://localhost:3000; workflows run on the local world
```

Use a separate OAuth App and GitHub App for `http://localhost:3000`; GitHub allows one callback origin per registration.
