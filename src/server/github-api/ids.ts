import "server-only";

/**
 * GitHub IDs are typed as number | bigint by Octokit. Postgres stores them
 * as bigint and the app reads them as JS numbers, which is exact up to 2^53.
 * Fail loudly rather than round an ID.
 */
export function toGitHubId(value: number | bigint | string): number {
  const id = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError("GitHub ID is not a positive safe integer");
  }
  return id;
}
