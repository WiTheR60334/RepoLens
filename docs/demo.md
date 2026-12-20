# Demo instructions

Two demos: the **public repository demo**, which needs nothing but a database, and the **full walkthrough**, which needs sign-in, the GitHub App and a Gemini key.

## Public repository demo (no GitHub App, no sign-in)

Works on any deployment with only `DATABASE_URL` set. It never touches the GitHub App, installations, webhooks or the database (a unit test enforces the boundary, `tests/unit/architecture.test.ts`).

1. Open `https://YOUR_ORIGIN/demo`.
2. Paste a public repository URL, for example `https://github.com/vercel/next.js`, or `owner/repo`, and press **Look up**.
3. RepoLens shows the repository's metadata and its 30 most recently updated open issues (pull requests left out), with a link to each.

What visitors should know, and what the page tells them:

- **Not signed in:** requests go to GitHub without a token. GitHub allows 60 such requests an hour per server IP address, shared by every anonymous visitor; each lookup costs two. Successful answers are reused for two minutes. Once GitHub says the quota is used up, RepoLens answers "used up until HH:MM" without calling GitHub again until the reset. One visitor can make 8 anonymous lookups that reach GitHub per 10 minutes; beyond that the page asks them to wait or sign in.
- **Signed in:** requests use the visitor's own GitHub token (read-only, no repository scopes), with GitHub's limit of 5,000 an hour per user. Nothing is cached or shared.
- Private repositories are never shown; GitHub hides them from the token, and RepoLens checks the visibility again.

The same lookup is available as JSON: `GET /api/demo/repository?url=<repository URL>` (400 for a bad URL, 404 not found or not public, 429 with `Retry-After` when limited, 502 when GitHub fails).

## Full walkthrough (about 10 minutes)

Prerequisites: steps 5 to 7 of [deployment.md](deployment.md), and a public repository you own with a few issues (two of them near-duplicates helps).

1. **Sign in** with GitHub (top right).
2. **Repositories → Connect repositories.** Install the RepoLens GitHub App on your account and pick the repository. You return to `/repos` with "connected".
3. **Track** the repository. Indexing starts; the status moves from queued to indexed (a few minutes for a small repository). Issues are imported and triaged automatically.
4. **Issues.** Each issue shows its classification (category, priority, components) and suggested duplicates with reasons. Confirm or reject a duplicate suggestion.
5. **Open a new issue on GitHub** that repeats an existing one. Within a minute it appears in RepoLens, triaged, with the original suggested as a duplicate.
6. **Investigate** an issue. The report lists the problem summary, facts and hypotheses, each citing evidence (code with line ranges, commits, pull requests, related issues). Every citation was checked against the retrieved evidence; anything that could not be verified is listed as removed.
7. **Review.** Rate the classification and the report, then **Draft comment**. Edit the text and **Approve**: the comment is posted once on the GitHub issue by the App. Nothing is posted without that approval. `/reviews` lists everything waiting.
8. **Insights** shows issue counts, categories, duplicate clusters, age, trends, affected code areas, recurring patterns and how people's decisions compare with the model's.

To pause a demo repository, untrack it in **Repositories** (active runs stop; the index is kept so tracking again is incremental). To remove it, take it out of the App's repository list on GitHub or uninstall the App: its indexed content is deleted from RepoLens and the audit log is kept.
