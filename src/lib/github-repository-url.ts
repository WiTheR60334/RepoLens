/**
 * Parses and normalizes a public GitHub repository reference typed by a
 * person. Client-safe (no server imports), so a form could validate before
 * submitting; the server always parses again.
 *
 * Accepted:
 *   https://github.com/owner/repo           (http, www., trailing slash)
 *   https://github.com/owner/repo.git
 *   https://github.com/owner/repo/tree/main/src   (extra path is dropped)
 *   github.com/owner/repo
 *   owner/repo
 */

export type ParsedRepository = {
  owner: string;
  repo: string;
  /** "owner/repo", as typed. GitHub treats it case-insensitively. */
  fullName: string;
  /** Canonical https://github.com/owner/repo URL. */
  url: string;
};

export type RepositoryUrlError =
  | "empty"
  | "too_long"
  | "not_github"
  | "has_credentials"
  | "invalid_url"
  | "missing_repository"
  | "invalid_owner"
  | "invalid_repository";

export type ParseRepositoryResult =
  { ok: true; value: ParsedRepository } | { ok: false; error: RepositoryUrlError };

export const REPOSITORY_URL_ERROR_MESSAGES: Record<RepositoryUrlError, string> = {
  empty: "Enter a GitHub repository URL.",
  too_long: "That URL is too long.",
  not_github: "Only github.com repository URLs are supported.",
  has_credentials: "Remove the username or token from the URL.",
  invalid_url: "That does not look like a URL.",
  missing_repository:
    "Include both the owner and the repository, like github.com/owner/repo.",
  invalid_owner: "The owner part of the URL is not a valid GitHub account name.",
  invalid_repository: "The repository part of the URL is not a valid repository name.",
};

const MAX_INPUT_LENGTH = 2048;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
// GitHub account names: 1-39 characters, letters, digits and single
// hyphens, not starting or ending with a hyphen.
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// Repository names: up to 100 letters, digits, ".", "-" or "_".
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
// First path segments on github.com that are pages, not accounts.
const RESERVED_OWNERS = new Set([
  "about",
  "apps",
  "codespaces",
  "collections",
  "enterprise",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "organizations",
  "pricing",
  "pulls",
  "search",
  "settings",
  "sponsors",
  "topics",
  "trending",
  "users",
]);

const fail = (error: RepositoryUrlError): ParseRepositoryResult => ({ ok: false, error });

export function parseRepositoryUrl(input: string): ParseRepositoryResult {
  const trimmed = input.trim();
  if (trimmed === "") return fail("empty");
  if (trimmed.length > MAX_INPUT_LENGTH) return fail("too_long");

  let segments: string[];
  if (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/?$/.test(trimmed)) {
    // owner/repo shorthand.
    segments = trimmed.replace(/\/$/, "").split("/");
  } else {
    // SSH remotes (git@github.com:owner/repo.git) are not web URLs.
    if (/^[^/\s]+@[^/\s]+:/.test(trimmed)) return fail("not_github");
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
    if (!hasScheme && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      // git@github.com:owner/repo, mailto:, javascript: and the like.
      return fail("not_github");
    }
    let url: URL;
    try {
      url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    } catch {
      return fail("invalid_url");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return fail("not_github");
    if (url.username !== "" || url.password !== "") return fail("has_credentials");
    if (!GITHUB_HOSTS.has(url.hostname.toLowerCase()) || url.port !== "") {
      return fail("not_github");
    }
    segments = url.pathname.split("/").filter((segment) => segment !== "");
  }

  const [rawOwner, rawRepo] = segments;
  if (rawOwner === undefined || rawRepo === undefined) return fail("missing_repository");

  let owner: string;
  let repo: string;
  try {
    owner = decodeURIComponent(rawOwner);
    repo = decodeURIComponent(rawRepo);
  } catch {
    return fail("invalid_url");
  }
  repo = repo.replace(/\.git$/i, "");

  if (!OWNER.test(owner) || RESERVED_OWNERS.has(owner.toLowerCase())) {
    return fail("invalid_owner");
  }
  if (!REPO.test(repo) || repo === "." || repo === "..")
    return fail("invalid_repository");

  return {
    ok: true,
    value: {
      owner,
      repo,
      fullName: `${owner}/${repo}`,
      url: `https://github.com/${owner}/${repo}`,
    },
  };
}
