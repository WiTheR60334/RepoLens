# Known limitations

Status at the Stage 8 production-readiness review (20 Dec 2026). None of these blocks a deployment; each says what happens and what would remove it.

## Security and access

- **Installation access is checked once for public repositories.** A person who links an installation is verified with GitHub at that moment (`/user/installations`). If they later lose access on GitHub (removed from the organization) but the App stays installed, they keep access to that installation's public repositories in RepoLens, including approving comments. Private repositories are not affected: each person's access to each one is re-checked with GitHub every 15 minutes while they use RepoLens and lapses after an hour without a fresh answer.
- **Private repositories and Gemini.** Tracking a private repository stores its code and issues in Neon and sends issue text and code excerpts to Gemini. On Gemini's unpaid tier, Google may use prompts and responses to improve its products and human reviewers may read them; Google's terms say not to send confidential information to the unpaid tier. Use a key from a project with billing enabled before tracking private code, or set `PUBLIC_REPOSITORIES_ONLY=true`.
- **Private access needs a recent visit.** If GitHub cannot be reached for an hour, private repositories disappear from RepoLens until it can. Background work (indexing, sync, triage) is not affected.
- **No roles.** Anyone who manages a repository through a verified installation can approve a comment; there is no second approver.
- **Demo limits are per instance.** The anonymous demo limit (8 lookups per visitor per 10 minutes) is kept in memory per function instance. Use the Vercel WAF rule in [deployment.md § 8](deployment.md#8-cron-firewall-rule-and-final-checks) for a limit across instances.
- **The AI budget is app-wide.** `AI_DAILY_REQUEST_LIMIT` caps all Gemini calls together, so one active repository can use most of the day's budget. The check is a count before each call, so concurrent runs can exceed it by a few requests. Per-user budgets are decision D4 (still open).
- **Content-Security-Policy covers framing only.** `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff`, `Referrer-Policy` and `Permissions-Policy` are sent on every route. A script CSP would need nonces for Next.js inline scripts and is not set.
- **Database role.** The app connects as the Neon role in `DATABASE_URL`, normally the database owner, which can also run DDL. A separate role with only DML rights for the app (and the owner for migrations) would narrow this. The audit log is append-only by trigger either way.
- **Dependency advisories.** `npm audit` reports 21 moderate advisories and no high or critical ones: `minimatch` inside `@vercel/queue` (used by the Workflow SDK; patterns are not user-controlled) and `esbuild` inside `drizzle-kit` (development tool only, not deployed). They clear when those packages update.

## Platform

- **Webhook body size.** Vercel accepts 4.5 MB request bodies by default; GitHub sends up to 25 MB. Larger deliveries fail with 413. Indexing recovers through the daily catch-up; Pro and Enterprise can raise the limit to 20 MiB.
- **Daily catch-up only.** The cron runs once a day. Stalled runs and missed pushes are picked up within 24 hours, or immediately by pressing **Index now** / **Sync issues**.
- **Previews.** Vercel Authentication on previews blocks GitHub webhooks and callbacks, so GitHub round trips can only be tested on a public origin.
- **Gemini free tier.** About 500 Flash-Lite requests a day and frequent 503s at busy times. Work waits for quota instead of failing, but can lag by hours. The evaluation workflow should use its own key.

## Product scope (v1)

- **Private repository access is read-level.** Anyone GitHub reports as able to read a private repository (read, triage, write, maintain or admin) can use it in RepoLens, including approving a comment the App then posts. There is no write-only gate yet.
- **No AI in demo mode.** The public demo shows metadata and open issues only. Triage or investigations for visitors need decision D4.
- **Duplicate recall.** About a third of true duplicates are labelled "related" rather than "duplicate" in the evaluation; they are still shown to reviewers.
- **Older issues** imported by a full sync are embedded and searchable but not classified until someone presses **Triage now**.
- **Investigations** read GitHub live (about 10 to 25 requests each) and do not use the mirrored history links yet. Comments of related issues are not read. Code retrieval combines keywords and embeddings; a repository with more than 1,000 chunks is fully embedded only after several investigations, and the report states its coverage.
- **Citation checks** verify that every cited file, line range, commit, pull request and issue exists in the evidence. They cannot judge whether the reasoning is right.
- **Insights:** reopens are counted only from webhooks received since tracking began; code areas come from investigated issues only; weeks are UTC.
- **Comments:** drafts are templates over stored results, not new model writing; edits or deletions on GitHub afterwards are not tracked.
- **History sync** covers the newest 1,000 issue events and 300 pull requests on the first run, for issues in the mirror (newest 2,000 per repository).

## Not verified in this review

- Real Gemini calls and real GitHub App round trips. This review ran without production credentials. Those paths were verified on production in Stages 2 to 7 (see PROJECT_PLAN.md); semantic code search with real Gemini embeddings and the history sync against real GitHub were still listed as "not verified yet" there.
- Behaviour under real concurrent load. Concurrency is covered by integration tests (duplicate deliveries, concurrent approvals, one active run per repository), not by a load test.
