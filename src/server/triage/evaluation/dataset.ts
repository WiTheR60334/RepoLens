import "server-only";

import { z } from "zod";

import { ISSUE_CATEGORIES } from "@/server/db/schema";

/*
 * Labelled evaluation data for duplicate detection and classification.
 * Labels live in the dataset file, separate from model output; the harness
 * never shows them to the model.
 */

const pair = z.tuple([z.number().int().positive(), z.number().int().positive()]);

export const evalDatasetSchema = z.object({
  name: z.string().min(1),
  version: z.number().int().positive(),
  description: z.string(),
  issues: z
    .array(
      z.object({
        number: z.number().int().positive(),
        title: z.string().min(1),
        body: z.string(),
        labels: z.array(z.string()),
        state: z.enum(["open", "closed"]),
        stateReason: z.string().nullable(),
        createdAt: z.iso.datetime(),
        category: z.enum(ISSUE_CATEGORIES),
        vague: z.boolean(),
      }),
    )
    .min(2),
  duplicateGroups: z.array(z.array(z.number().int().positive()).min(2)),
  relatedPairs: z.array(pair),
  hardNegativePairs: z.array(pair),
});

export type EvalDataset = z.infer<typeof evalDatasetSchema>;

/** Checks that labels are consistent; returns problems, empty when valid. */
export function validateDataset(dataset: EvalDataset): string[] {
  const problems: string[] = [];
  const numbers = new Set<number>();
  for (const issue of dataset.issues) {
    if (numbers.has(issue.number)) problems.push(`issue #${issue.number} appears twice`);
    numbers.add(issue.number);
  }
  const groupOf = new Map<number, number>();
  dataset.duplicateGroups.forEach((group, index) => {
    for (const number of group) {
      if (!numbers.has(number))
        problems.push(`group ${index} names unknown issue #${number}`);
      if (groupOf.has(number))
        problems.push(`issue #${number} is in two duplicate groups`);
      groupOf.set(number, index);
    }
  });
  const checkPairs = (name: string, pairs: readonly (readonly [number, number])[]) => {
    for (const [a, b] of pairs) {
      if (!numbers.has(a) || !numbers.has(b))
        problems.push(`${name} pair ${a}-${b} names an unknown issue`);
      if (a === b) problems.push(`${name} pair ${a}-${b} pairs an issue with itself`);
      if (groupOf.has(a) && groupOf.get(a) === groupOf.get(b)) {
        problems.push(`${name} pair ${a}-${b} is also a duplicate pair`);
      }
    }
  };
  checkPairs("related", dataset.relatedPairs);
  checkPairs("hard negative", dataset.hardNegativePairs);
  for (const issue of dataset.issues) {
    if (issue.vague && groupOf.has(issue.number)) {
      problems.push(`vague issue #${issue.number} is in a duplicate group`);
    }
  }
  return problems;
}
