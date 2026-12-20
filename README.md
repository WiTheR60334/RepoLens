# RepoLens

**Investigate smarter. Resolve faster.**

Repository intelligence and issue investigation platform: triage, duplicate detection, repository indexing, issue-to-code correlation, evidence-backed investigations, engineering insights, and human-approved actions for GitHub repositories.

Status: Stage 7 (human review and feedback) of 8, awaiting review. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for progress and [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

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
| `npm run eval:duplicates`  | Duplicate-detection precision/recall report   |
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

### Issue triage

Set `GEMINI_API_KEY` (a Google AI Studio key) to classify issues and suggest duplicates for tracked repositories. Without it, issues are still imported and the issue pages say triage is not configured. Models, the daily request budget and limits are optional variables in `.env.example`. Triage never changes anything on GitHub; people confirm or reject duplicate suggestions in RepoLens.

### Issue investigations

With `GEMINI_API_KEY` set, **Investigate** on an issue page gathers the issue and its comments, related and resolved issues, indexed source code, commits and pull requests, and asks Gemini for a structured report. Every citation (evidence IDs, file paths and line ranges, commits, pull requests, issue numbers, links) is checked against the retrieved evidence on the server, and anything that cannot be verified is removed and listed. Investigations only read: nothing is changed on GitHub or in the code. `GEMINI_INVESTIGATION_MODEL` and `INVESTIGATION_MAX_CODE_EXCERPTS` are optional. Source code is searchable after the repository has been indexed.

### Insights

`/insights` shows engineering metrics for the repositories you track: issue counts and categories, duplicate clusters, issue age, opened/closed/reopened trends, affected code areas and components, recurring patterns, investigation activity, and how people's duplicate decisions compare with the model's. Everything is calculated from rows RepoLens has stored; filter by repository with the selector (or `?repo=<id>`). No extra configuration.

### Human review

Every AI result can be reviewed by the people who manage the repository. On an issue page: rate the classification and the investigation report (accurate, partly accurate, inaccurate, what was wrong, the right category and priority), approve or reject duplicate suggestions, request a fresh triage or investigation with a reason, and draft a GitHub comment from a result. **Nothing is posted to GitHub until a person approves the exact text**; the comment is then posted once by the GitHub App (Issues: write, narrowed to the repository), and failures are shown with the reason and can be retried safely. `/reviews` lists everything waiting, and every action is in the audit log. Posting needs the GitHub App variables; reanalysis needs `GEMINI_API_KEY`.

`npm run eval:duplicates` measures duplicate detection on the labelled dataset in `eval/datasets/` (offline baseline by default; `EVAL_PROVIDER=gemini` with a key for real models). See [eval/README.md](eval/README.md).
