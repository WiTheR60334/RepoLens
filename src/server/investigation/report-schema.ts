import "server-only";

import { z } from "zod";

import {
  CHANGE_RELATIONSHIPS,
  EVIDENCE_SUFFICIENCY,
  ISSUE_RELATIONSHIPS,
  REPORT_CONFIDENCES,
} from "@/server/db/schema";

/*
 * The JSON the model must return. Deliberately loose (see
 * toResponseJsonSchema in the AI gateway): text is clipped rather than
 * rejected, lists are capped, and every evidence ID is a plain string that
 * the validator checks against the investigation's evidence.
 */

const text = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => value.slice(0, max));
const requiredText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .transform((value) => value.slice(0, max));
const list = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .default([])
    .transform((items) => items.slice(0, max));
const ids = list(z.string(), 12);
const lineNumber = z.number().int();

export const modelReportSchema = z.object({
  problem_summary: requiredText(1_500),
  evidence_sufficiency: z.enum(EVIDENCE_SUFFICIENCY),
  sufficiency_note: text(600),
  components: list(
    z.object({ name: requiredText(120), reason: text(400), evidence_ids: ids }),
    8,
  ),
  facts: list(z.object({ statement: requiredText(500), evidence_ids: ids }), 12),
  hypotheses: list(
    z.object({
      title: requiredText(200),
      explanation: requiredText(1_200),
      likelihood: z.enum(REPORT_CONFIDENCES),
      supporting_evidence_ids: ids,
      contradicting_evidence_ids: ids,
      how_to_verify: text(600),
    }),
    5,
  ),
  relevant_files: list(
    z.object({
      evidence_id: z.string(),
      path: z.string(),
      start_line: lineNumber,
      end_line: lineNumber,
      reason: text(400),
    }),
    12,
  ),
  related_issues: list(
    z.object({
      evidence_id: z.string(),
      relationship: z.enum(ISSUE_RELATIONSHIPS),
      explanation: text(500),
    }),
    8,
  ),
  related_changes: list(
    z.object({
      evidence_id: z.string(),
      relationship: z.enum(CHANGE_RELATIONSHIPS),
      explanation: text(500),
    }),
    10,
  ),
  next_steps: list(
    z.object({ step: requiredText(400), rationale: text(400), evidence_ids: ids }),
    8,
  ),
  confidence: z.enum(REPORT_CONFIDENCES),
  limitations: list(requiredText(400), 8),
});

export type ModelReport = z.infer<typeof modelReportSchema>;
