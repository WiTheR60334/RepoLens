# RepoLens

**Investigate smarter. Resolve faster.**

Repository intelligence and issue investigation platform: triage, duplicate detection, repository indexing, issue-to-code correlation, evidence-backed investigations, engineering insights, and human-approved actions for GitHub repositories.

Status: Stage 3 (repository indexing) of 10. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for progress and [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

## Requirements

- Node.js 24 (see `.nvmrc`)
- A Postgres database with pgvector: a Neon project, or local Postgres for development

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in DATABASE_URL (and DATABASE_URL_UNPOOLED for Neon)
npm run db:migrate           # applies drizzle/ migrations, including CREATE EXTENSION vector
npm run dev                  # http://localhost:3000
```

For Neon, copy the **pooled** connection string into `DATABASE_URL` and the **direct** one into `DATABASE_URL_UNPOOLED` from the Neon console's Connect dialog.

Check the database connection at `http://localhost:3000/api/health`.

### GitHub (optional)

Without GitHub variables the app runs, `/repos` says GitHub is not configured, and the public demo at `/demo` works anonymously. To enable sign-in, the GitHub App and webhooks, register an OAuth App and a GitHub App as described in [docs/github-app.md](docs/github-app.md) and fill in the two variable groups in `.env.local`.

## Scripts

| Script                     | What it does                                  |
| -------------------------- | --------------------------------------------- |
| `npm run dev`              | Development server (Turbopack)                |
| `npm run build` / `start`  | Production build and server                   |
| `npm run lint`             | ESLint, zero warnings allowed                 |
| `npm run format`           | Prettier write (`format:check` to verify)     |
| `npm run typecheck`        | Route type generation + `tsc --noEmit`        |
| `npm test`                 | Unit tests                                    |
| `npm run test:integration` | Integration tests; needs `TEST_DATABASE_URL`  |
| `npm run check`            | Lint, format check, type check and unit tests |
| `npm run db:generate`      | Generate a migration from schema changes      |
| `npm run db:migrate`       | Apply migrations                              |

Integration tests **drop and recreate** the `public` schema of `TEST_DATABASE_URL`. Use a throwaway database.

## Deploying to Vercel

1. Import the repository into Vercel (framework preset: Next.js).
2. Add `DATABASE_URL` (Neon pooled string) under Project Settings → Environment Variables, or connect Neon through the Vercel Marketplace integration.
3. Run `npm run db:migrate` against the Neon database before deploying a version with new migrations.
4. For GitHub features, add the variables from [docs/github-app.md](docs/github-app.md) and register the production URLs there.
5. For repository indexing, turn on **Settings → Environment Variables → "Enable access to System Environment Variables"** (the Workflow SDK needs `VERCEL_DEPLOYMENT_ID`; without it every indexing run fails), and set `CRON_SECRET` so the daily catch-up in `vercel.json` can run.

### Indexing locally

`npm run dev` runs workflows on the Workflow SDK's local world (state in `.next/workflow-data`). Inspect runs with `npx workflow web`. Indexing limits are optional `INDEX_*` variables; see `.env.example`.
