# GitHub setup

RepoLens talks to GitHub in two separate ways, each with its own registration:

| Mode              | Registration      | Used for                                                  | Token                                                   |
| ----------------- | ----------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| Sign-in (D2)      | GitHub OAuth App  | Who the user is; public demo requests (D3)                | User's OAuth token, `read:user user:email`, encrypted   |
| Repository access | GitHub App        | Installations, repository lists, webhooks, later indexing | Installation token, minted per use, 1 hour, memory only |
| Public demo (D3)  | none (uses above) | Read a public repository's metadata and open issues       | Signed-in user's token, or no token                     |

The public demo never uses the GitHub App, its credentials, its installations or the database. A unit test enforces that boundary (`tests/unit/architecture.test.ts`).

Replace `https://APP_ORIGIN` below with `BETTER_AUTH_URL` (for local development, `http://localhost:3000`). GitHub needs a separate registration per origin, so use one pair of registrations for local development and another for production.

## 1. OAuth App for sign-in

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.

| Field                      | Value                                         |
| -------------------------- | --------------------------------------------- |
| Homepage URL               | `https://APP_ORIGIN`                          |
| Authorization callback URL | `https://APP_ORIGIN/api/auth/callback/github` |

Copy the client ID and a new client secret into `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`. Better Auth requests only `read:user` and `user:email`. There is no repository scope, so the token can read public data and nothing private.

## 2. GitHub App for repository access

GitHub → Settings → Developer settings → GitHub Apps → New GitHub App (or an organization's settings, to own it there).

| Field                                                  | Value                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| Homepage URL                                           | `https://APP_ORIGIN`                                               |
| Callback URL                                           | `https://APP_ORIGIN/api/github/authorize-callback`                 |
| Expire user authorization tokens                       | On (default)                                                       |
| Request user authorization (OAuth) during installation | **Off**. RepoLens runs that step itself, with its own signed state |
| Setup URL                                              | `https://APP_ORIGIN/api/github/installation-callback`              |
| Redirect on update                                     | On                                                                 |
| Webhook: Active                                        | On                                                                 |
| Webhook URL                                            | `https://APP_ORIGIN/api/webhooks/github`                           |
| Webhook secret                                         | A random string of 20+ characters: `openssl rand -hex 32`          |

### Permissions (minimum)

Repository permissions:

| Permission    | Access          | Why                                                                                                                                                                                                                       |
| ------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metadata      | Read (required) | Identify repositories, visibility and default branch                                                                                                                                                                      |
| Contents      | Read            | Read source files for indexing (Stage 3)                                                                                                                                                                                  |
| Issues        | Read and write  | Read issues. Write is used only to post a comment a person approved in RepoLens (Stage 7): that one token asks for `metadata: read, issues: write` and is narrowed to the one repository. Every other token is read-only. |
| Pull requests | Read            | Investigations (Stage 5) read pull requests and their changed files. Only the investigation token includes it; other tokens leave it out.                                                                                 |

Everything else stays **No access**: no checks, actions, administration, or account permissions (not even email; sign-in uses the separate OAuth App).

### Events

Subscribe to **Issues**, **Push** and **Pull request**. Pull request deliveries are verified and recorded, then skipped until a later stage handles them. GitHub sends `installation` and `installation_repositories` to every GitHub App automatically; they cannot be subscribed to manually. Do not subscribe to Issue comment, so the App's own comments never come back as new work.

### Credentials

After creating the App:

| Variable                    | Where to find it                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `GITHUB_APP_ID`             | App settings, "App ID"                                                                     |
| `GITHUB_APP_SLUG`           | The last part of the App's public page, `https://github.com/apps/<slug>`                   |
| `GITHUB_APP_CLIENT_ID`      | App settings, "Client ID"                                                                  |
| `GITHUB_APP_CLIENT_SECRET`  | App settings, "Generate a new client secret"                                               |
| `GITHUB_APP_PRIVATE_KEY`    | App settings, "Generate a private key". Paste the PEM; on one line, write newlines as `\n` |
| `GITHUB_APP_WEBHOOK_SECRET` | The webhook secret you chose                                                               |

On Vercel, add these as Sensitive environment variables. The private key never goes into the database.

The GitHub App needs sign-in, so set all four sign-in variables (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`) in the same Vercel environment as the six App variables, before deploying. With the App variables alone, environment validation fails and every request that needs the database fails with it, including `/api/health`. `BETTER_AUTH_URL` is the deployment's public origin with no trailing slash, for example `https://repo-lens-app.vercel.app`, and must match the URLs registered above. Generate `BETTER_AUTH_SECRET` with `openssl rand -base64 32`.

Vercel previews are behind Vercel Authentication by default, so GitHub cannot reach a preview's webhook or callback URLs. Test the real round trip on a public origin.

## How connecting works

```
User (signed in)          RepoLens                                   GitHub
──────────────────────────────────────────────────────────────────────────────────────
Connect repositories ──▶ /api/github/install
                         sign state S1 {user, nonce, purpose, exp}
                         set HttpOnly nonce cookie
                         ──▶ github.com/apps/<slug>/installations/new?state=S1
                                                                   user picks repos
                         ◀── /api/github/installation-callback?installation_id&state=S1
                         verify S1: signature, expiry, purpose, user, cookie nonce
                         installation_id may be forged, so not stored yet
                         sign S2 {…, installationId}
                         ──▶ github.com/login/oauth/authorize?client_id=<App>&state=S2
                                                                   user authorizes App
                         ◀── /api/github/authorize-callback?code&state=S2
                         verify S2, exchange code for a user token
                         GET /user          → must be the signed-in GitHub account
                         GET /user/installations → must include installation_id
                         revoke the user token
                         App JWT: GET /app/installations/{id}
                         installation token: GET /installation/repositories
                         one transaction: installation, repositories, user link, audit log
                         ──▶ /repos?github=connected
```

GitHub documents that the setup URL's `installation_id` can be spoofed and that the fix is to check, with a user token, that the user can access the installation. RepoLens does that and keeps the token for two calls only.

Webhooks keep the stored list current afterwards: repositories added or removed on GitHub, suspension, and uninstall all arrive as `installation` or `installation_repositories` events.

### Private repositories

Linking an installation is not enough to see its private repositories. For each private or internal repository, RepoLens asks GitHub what the signed-in person's permission is (`GET /user/{account_id}` for their current login, then `GET /repos/{owner}/{repo}/collaborators/{username}/permission`), with an installation token limited to `metadata: read`. The answer is kept in `repository_user_access`, asked again after 15 minutes while the person uses RepoLens, and treated as no access once it is an hour old. A person removed from the organization or the repository on GitHub loses it in RepoLens at their next page load. No new App permission is needed; Metadata: read already covers this endpoint. Set `PUBLIC_REPOSITORIES_ONLY=true` to allow public repositories only.

## Local development

GitHub must reach the webhook URL. For local work either point the development App's webhook at a tunnel to `localhost:3000`, or leave webhooks pointing elsewhere and replay deliveries from the App's "Advanced → Recent deliveries" page once a tunnel is up. Sign-in and the install callbacks work on `http://localhost:3000` without a tunnel, because the browser makes those requests.
