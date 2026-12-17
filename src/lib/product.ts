/** Product copy shared by the landing page and the app shell. */
export const PRODUCT = {
  name: "RepoLens",
  tagline: "Investigate smarter. Resolve faster.",
  description: "Repository Intelligence & Issue Investigation Platform",
} as const;

export const CAPABILITIES = [
  {
    title: "Intelligent triage",
    description:
      "Classify incoming issues and suggest priority and labels from your repository's own label set.",
  },
  {
    title: "Duplicate detection",
    description: "Find likely duplicates with embeddings and hybrid semantic search.",
  },
  {
    title: "Repository indexing",
    description:
      "Index structure and source incrementally, tracked by commit SHA and content hash.",
  },
  {
    title: "Code correlation",
    description: "Link issues to the files, commits and pull requests they touch.",
  },
  {
    title: "Evidence-backed investigations",
    description:
      "Structured reports that cite file paths, line ranges and commits, or say when evidence is insufficient.",
  },
  {
    title: "Historical incidents",
    description: "Retrieve similar past issues and how they were resolved.",
  },
  {
    title: "Engineering insights",
    description:
      "Trends, duplicate clusters, recurring problem areas, issue age and reopen rates.",
  },
  {
    title: "Human review",
    description:
      "Approve, reject or request reanalysis. Nothing is posted to GitHub without approval.",
  },
] as const;
