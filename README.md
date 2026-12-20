# RepoLens

**Investigate smarter. Resolve faster.**

Repository intelligence and issue investigation for GitHub: triage, duplicate detection, repository indexing, issue-to-code correlation, evidence-backed investigations, engineering insights, and human-approved actions.

Status: all eight stages built. Stage 8 (final testing, security and deployment) is in review. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for progress, [ARCHITECTURE.md](ARCHITECTURE.md) for the design and [docs/known-limitations.md](docs/known-limitations.md) for what v1 does not do.

## What it does

| Feature                 | Where                        | Needs                        |
| ----------------------- | ---------------------------- | ---------------------------- |
| Public repository demo  | `/demo`                      | Database only                |
| GitHub sign-in          | top right                    | OAuth App                    |
| Connect repositories    | `/repos`                     | GitHub App                   |
| Durable indexing        | `/repos`                     | GitHub App                   |
| Issue triage            | `/repos/<id>/issues`         | GitHub App, Gemini           |
| Duplicate detection     | issue page                   | GitHub App, Gemini           |
| Investigations          | issue page → **Investigate** | GitHub App, Gemini, indexing |
| History and correlation | issue page                   | GitHub App                   |
| Human review            | issue page, `/reviews`       | GitHub App                   |
| Engineering insights    | `/insights`                  | Data from the above          |

- **Triage** classifies new and reopened issues (category, priority, components) and suggests duplicates, using embeddings for retrieval and a model to judge candidates. It never writes to GitHub; people confirm or reject suggestions.
- **Investigations** gather the issue and its comments, related and resolved issues, indexed source code (keyword and semantic), commits and pull requests, and ask Gemini for a structured report. Every citation is checked against the retrieved evidence on the server; anything unverifiable is removed and listed.
- **Human review** lets maintainers rate results, request reanalysis, and draft a GitHub comment. **Nothing is posted until a person approves the exact text**; it is then posted once by the GitHub App, and every action is in the audit log.
- **Insights** are calculated only from stored rows: issue counts, categories, duplicate clusters, age, trends, code areas, recurring patterns, investigation activity and human-versus-model agreement.

## Quick start (local)

Requirements: Node.js 24 (`.nvmrc`) and Postgres with pgvector (a Neon branch, or local Postgres).

```bash
npm ci
cp .env.example .env.local   # set DATABASE_URL (and DATABASE_URL_UNPOOLED for Neon)
npm run db:migrate           # applies drizzle/ migrations, including CREATE EXTENSION vector
npm run dev                  # http://localhost:3000
```

With only `DATABASE_URL`, the app runs, `/api/health` reports the database, and the public demo at `/demo` works anonymously. Everything else says "not configured" until its variables are set.

## Documentation

| Document                                               | Contents                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| [docs/deployment.md](docs/deployment.md)               | Vercel, Neon, GitHub, Gemini, cron and firewall, step by step |
| [docs/github-app.md](docs/github-app.md)               | OAuth App and GitHub App registration, permissions, events    |
| [docs/demo.md](docs/demo.md)                           | Public demo and a full walkthrough                            |
| [docs/known-limitations.md](docs/known-limitations.md) | What v1 does not do, and what was not verified                |
| [ARCHITECTURE.md](ARCHITECTURE.md)                     | Design, data model, security notes, testing                   |
| [.env.example](.env.example)                           | Every environment variable                                    |
| [eval/README.md](eval/README.md)                       | Duplicate-detection evaluation                                |

## Scripts

| Script                     | What it does                                                  |
| -------------------------- | ------------------------------------------------------------- |
| `npm run dev`              | Development server (Turbopack)                                |
| `npm run build` / `start`  | Production build and server                                   |
| `npm run lint`             | ESLint, zero warnings allowed                                 |
| `npm run format`           | Prettier write (`format:check` to verify)                     |
| `npm run typecheck`        | Route type generation + `tsc --noEmit`                        |
| `npm test`                 | Unit tests                                                    |
| `npm run test:integration` | Integration tests; needs `TEST_DATABASE_URL`                  |
| `npm run test:e2e`         | End-to-end smoke tests against `E2E_BASE_URL` (a running app) |
| `npm run eval:duplicates`  | Duplicate-detection precision/recall report                   |
| `npm run check`            | Lint, format check, type check and unit tests                 |
| `npm run db:generate`      | Generate a migration from schema changes                      |
| `npm run db:migrate`       | Apply migrations                                              |

Integration tests **drop and recreate** the `public` schema of `TEST_DATABASE_URL`. Use a throwaway database.

To run the end-to-end smoke tests locally: `npm run build && npm run start`, then in another terminal `E2E_BASE_URL=http://localhost:3000 npm run test:e2e`. CI runs them against the production build with only a database configured.

## Deploying

The short version (details in [docs/deployment.md](docs/deployment.md)):

1. Create a Neon project; copy the pooled and direct connection strings.
2. `npm run db:migrate` against the direct string.
3. Import the repository into Vercel; set `DATABASE_URL`; turn on "Automatically expose System Environment Variables".
4. Deploy, then check `/api/health` and run `npm run test:e2e` against the URL.
5. Add the sign-in, GitHub App, `GEMINI_API_KEY` and `CRON_SECRET` variables as you need those features, and redeploy.
