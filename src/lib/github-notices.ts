/**
 * Messages for the result codes the install flow and repository selection
 * put in the /repos URL. Only known codes are shown; anything else in the
 * query string is ignored, so the page never echoes user input.
 */

export type NoticeTone = "positive" | "neutral" | "negative";
export type Notice = { tone: NoticeTone; message: string };

const INSTALL_NOTICES: Record<string, Notice> = {
  connected: {
    tone: "positive",
    message:
      "GitHub App connected. Choose which public repositories RepoLens should track.",
  },
  requested: {
    tone: "neutral",
    message:
      "Install requested. An organization owner has to approve it on GitHub; the repositories appear here once they do.",
  },
  updated: {
    tone: "neutral",
    message:
      "Repository access changed on GitHub. The list below updates as GitHub notifies RepoLens.",
  },
  cancelled: {
    tone: "neutral",
    message: "GitHub authorization was cancelled. Nothing was connected.",
  },
  sign_in_required: {
    tone: "neutral",
    message: "Sign in with GitHub first, then connect repositories.",
  },
  sign_in_failed: {
    tone: "negative",
    message: "GitHub sign-in could not be started. Try again.",
  },
  not_configured: {
    tone: "negative",
    message: "GitHub integration is not configured on this deployment.",
  },
  invalid_request: {
    tone: "negative",
    message: "GitHub returned an incomplete response. Start again.",
  },
  invalid_state: {
    tone: "negative",
    message:
      "That connection link expired or was started in another browser. Start again from the Connect button.",
  },
  start_from_repolens: {
    tone: "neutral",
    message:
      "The App was installed from GitHub directly. Use Connect repositories below to link it to your account.",
  },
  account_mismatch: {
    tone: "negative",
    message:
      "The GitHub account that authorized the App is not the one you signed in with. Switch GitHub accounts and try again.",
  },
  not_accessible: {
    tone: "negative",
    message:
      "GitHub says your account cannot access that installation, so it was not connected.",
  },
  verification_failed: {
    tone: "negative",
    message:
      "RepoLens could not verify the installation with GitHub. Try again in a minute.",
  },
  rate_limited: {
    tone: "negative",
    message: "GitHub's API rate limit was reached. Try again in a few minutes.",
  },
};

const SELECTION_NOTICES: Record<string, Notice> = {
  selected: {
    tone: "positive",
    message: "Repository is now tracked. Indexing has started in the background.",
  },
  deselected: { tone: "neutral", message: "Repository is no longer tracked." },
  not_public: {
    tone: "negative",
    message:
      "GitHub reports this repository is not public. Only public repositories can be tracked.",
  },
  archived: { tone: "negative", message: "Archived repositories cannot be tracked." },
  removed: {
    tone: "negative",
    message: "The GitHub App no longer has access to that repository.",
  },
  installation_suspended: {
    tone: "negative",
    message:
      "This installation is suspended on GitHub. Unsuspend it to track repositories.",
  },
  not_found: {
    tone: "negative",
    message: "That repository is not available to your account.",
  },
  rate_limited: {
    tone: "negative",
    message: "GitHub's API rate limit was reached. Try again in a few minutes.",
  },
  invalid: { tone: "negative", message: "That request was not valid." },
  failed: {
    tone: "negative",
    message: "Something went wrong talking to GitHub. Try again.",
  },
};

const INDEX_NOTICES: Record<string, Notice> = {
  queued: { tone: "positive", message: "Indexing has started in the background." },
  already_running: {
    tone: "neutral",
    message: "This repository is already being indexed. Progress is shown below.",
  },
  not_tracked: { tone: "negative", message: "Track the repository before indexing it." },
  installation_suspended: {
    tone: "negative",
    message:
      "This installation is suspended on GitHub. Unsuspend it to index repositories.",
  },
  not_found: {
    tone: "negative",
    message: "That repository is not available to your account.",
  },
  invalid: { tone: "negative", message: "That request was not valid." },
  failed: { tone: "negative", message: "Indexing could not be started. Try again." },
};

function pick(
  table: Record<string, Notice>,
  code: string | string[] | undefined,
): Notice | null {
  if (typeof code !== "string") return null;
  return Object.hasOwn(table, code) ? (table[code] ?? null) : null;
}

export function installNotice(code: string | string[] | undefined): Notice | null {
  return pick(INSTALL_NOTICES, code);
}

export function selectionNotice(code: string | string[] | undefined): Notice | null {
  return pick(SELECTION_NOTICES, code);
}

export function indexNotice(code: string | string[] | undefined): Notice | null {
  return pick(INDEX_NOTICES, code);
}
