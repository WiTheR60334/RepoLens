import "server-only";

import {
  classifyPath,
  compareCandidates,
  type FileCategory,
  type IndexingPolicy,
  type PathExclusionReason,
} from "@/server/indexing/policy";
import type { TreeFile } from "@/server/indexing/tree";

export type Candidate = TreeFile & { language: string | null; category: FileCategory };

/** What the index already holds for a path. */
export type StoredFile = { path: string; blobSha: string; extractorVersion: number };

export type IndexPlan = {
  /** Files that pass every filter and limit, in priority order. */
  candidates: Candidate[];
  added: Candidate[];
  modified: Candidate[];
  unchanged: number;
  /** Paths in the index that are gone from the tree or no longer pass the filters. */
  deleted: string[];
  excluded: number;
  excludedByReason: Partial<Record<PathExclusionReason, number>>;
  /** Files that passed the filters but did not fit the file or byte limits. */
  overLimit: number;
};

/**
 * Compares the target tree with what is already indexed. The comparison is
 * by Git blob SHA, so it needs no file contents: an unchanged file is never
 * downloaded again. Comparing against the stored index (rather than against
 * the previous commit) also makes a run that was interrupted halfway resume
 * correctly, since the files it already wrote count as unchanged.
 */
export function planIndexChanges(input: {
  tree: readonly TreeFile[];
  stored: readonly StoredFile[];
  policy: IndexingPolicy;
  extractorVersion: number;
}): IndexPlan {
  const { policy } = input;
  const excludedByReason: Partial<Record<PathExclusionReason, number>> = {};
  let excluded = 0;
  const included: Candidate[] = [];

  for (const file of input.tree) {
    const result = classifyPath(file.path, file.sizeBytes, policy);
    if (result.included) {
      included.push({ ...file, language: result.language, category: result.category });
    } else {
      excluded++;
      excludedByReason[result.reason] = (excludedByReason[result.reason] ?? 0) + 1;
    }
  }

  included.sort(compareCandidates);
  const candidates: Candidate[] = [];
  let bytes = 0;
  let overLimit = 0;
  for (const file of included) {
    if (
      candidates.length >= policy.maxFiles ||
      bytes + file.sizeBytes > policy.maxTotalBytes
    ) {
      overLimit++;
      continue;
    }
    bytes += file.sizeBytes;
    candidates.push(file);
  }

  const stored = new Map(input.stored.map((file) => [file.path, file]));
  const added: Candidate[] = [];
  const modified: Candidate[] = [];
  let unchanged = 0;
  const keep = new Set<string>();
  for (const file of candidates) {
    keep.add(file.path);
    const existing = stored.get(file.path);
    if (existing === undefined) added.push(file);
    else if (
      existing.blobSha !== file.blobSha ||
      existing.extractorVersion !== input.extractorVersion
    ) {
      modified.push(file);
    } else unchanged++;
  }
  const deleted = input.stored
    .filter((file) => !keep.has(file.path))
    .map((file) => file.path);

  return {
    candidates,
    added,
    modified,
    unchanged,
    deleted,
    excluded,
    excludedByReason,
    overLimit,
  };
}
