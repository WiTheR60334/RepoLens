/**
 * Plain-language summary of a repository's indexing state for /repos.
 * Client-safe: takes plain values, not database rows.
 */

export type IndexRunView = {
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  filesToFetch: number;
  filesIndexed: number;
  filesSkipped: number;
  filesFailed: number;
  filesUnchanged: number;
  filesAdded: number;
  filesModified: number;
  filesDeleted: number;
  filesOverLimit: number;
  targetCommitSha: string | null;
  rateLimitedUntil: Date | null;
  errorCode: string | null;
  finishedAt: Date | null;
};

export type IndexStatusDisplay = {
  tone: "neutral" | "positive" | "negative" | "progress";
  label: string;
  detail: string | null;
  active: boolean;
};

const FAILURE_MESSAGES: Record<string, string> = {
  not_public: "the repository is no longer public",
  archived: "the repository is archived",
  removed: "the App no longer has access",
  repository_unreachable: "GitHub no longer gives the App access",
  installation_missing: "the App was uninstalled",
  installation_suspended: "the installation is suspended",
  tree_too_large: "the repository is too large to list",
  no_default_branch: "the repository has no default branch",
  not_configured: "the GitHub App is not configured",
};

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "");

export function describeIndexStatus(
  run: IndexRunView | null,
  stored: { indexedFiles: number; skippedFiles: number },
  now: Date = new Date(),
): IndexStatusDisplay {
  if (run === null) {
    return { tone: "neutral", label: "Not indexed yet", detail: null, active: false };
  }
  const done = run.filesIndexed + run.filesSkipped + run.filesFailed;
  switch (run.status) {
    case "queued":
      return { tone: "progress", label: "Indexing queued", detail: null, active: true };
    case "running": {
      if (run.rateLimitedUntil !== null && run.rateLimitedUntil > now) {
        return {
          tone: "progress",
          label: "Waiting for GitHub rate limit",
          detail: `Resumes at ${run.rateLimitedUntil.toISOString().slice(11, 16)} UTC · ${done}/${run.filesToFetch} files`,
          active: true,
        };
      }
      const label =
        run.phase === "fetching"
          ? `Indexing ${done}/${run.filesToFetch} files`
          : run.phase === "planning"
            ? "Comparing with the last index"
            : run.phase === "finalizing"
              ? "Finishing"
              : "Reading repository";
      return {
        tone: "progress",
        label,
        detail: short(run.targetCommitSha) || null,
        active: true,
      };
    }
    case "completed": {
      const changes =
        run.filesAdded + run.filesModified + run.filesDeleted === 0
          ? "no changes"
          : `${run.filesAdded} added, ${run.filesModified} changed, ${run.filesDeleted} removed`;
      const extras = [
        run.filesFailed > 0 ? `${run.filesFailed} failed` : null,
        run.filesOverLimit > 0 ? `${run.filesOverLimit} over the limit` : null,
      ].filter(Boolean);
      return {
        tone: run.filesFailed > 0 ? "negative" : "positive",
        label: `Indexed ${short(run.targetCommitSha)} · ${stored.indexedFiles} files`,
        detail: [changes, ...extras].join(" · "),
        active: false,
      };
    }
    case "failed":
      return {
        tone: "negative",
        label: "Indexing failed",
        detail: run.errorCode
          ? (FAILURE_MESSAGES[run.errorCode] ?? "an unexpected error; try again")
          : null,
        active: false,
      };
    case "cancelled":
      return {
        tone: "neutral",
        label:
          stored.indexedFiles > 0
            ? `${stored.indexedFiles} files indexed`
            : "Not indexed",
        detail: "last run cancelled",
        active: false,
      };
  }
}
