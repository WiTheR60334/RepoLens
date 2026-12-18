import "server-only";

import { and, eq, lt, or, sql } from "drizzle-orm";

import type { Database, Executor } from "@/server/db/client";
import { webhookDeliveries, type WebhookDeliveryStatus } from "@/server/db/schema";

export type NewDelivery = {
  deliveryId: string;
  eventName: string;
  action: string | null;
  githubInstallationId: number | null;
  githubRepoId: number | null;
  payloadSha256: string;
  payload: Record<string, unknown> | null;
};

export type ClaimResult =
  | { claimed: true; attempt: number }
  | {
      claimed: false;
      status: WebhookDeliveryStatus;
      payloadSha256: string;
    };

export type HandlerResult = {
  status: "processed" | "skipped";
  outcome: string;
  /** Index runs the handler queued; dispatched to workflows after commit. */
  indexRunIds?: number[];
  /** Triage runs the handler queued; dispatched to workflows after commit. */
  triageRunIds?: number[];
};

/**
 * Storage for the webhook inbox. The claim is the idempotency gate: only the
 * caller that inserts a delivery (or reclaims a failed or abandoned one) may
 * process it; every other caller sees it as a duplicate.
 */
export interface DeliveryStore {
  claim(delivery: NewDelivery): Promise<ClaimResult>;
  /**
   * Runs the handler and records its result in one transaction, so the
   * handler's writes and the "processed" mark commit together or not at all.
   */
  complete(
    deliveryId: string,
    handler: (tx: Executor) => Promise<HandlerResult>,
  ): Promise<HandlerResult>;
  markFailed(deliveryId: string, error: string): Promise<void>;
}

/**
 * A "processing" row older than this is treated as abandoned (the function
 * that claimed it crashed or timed out, and its transaction rolled back), so
 * a redelivery may take it over.
 */
export const ABANDONED_AFTER_MS = 5 * 60 * 1000;

export function createDeliveryStore(db: Database): DeliveryStore {
  return {
    async claim(delivery) {
      const inserted = await db
        .insert(webhookDeliveries)
        .values({ ...delivery, status: "processing", attempts: 1 })
        .onConflictDoNothing({ target: webhookDeliveries.deliveryId })
        .returning({ attempts: webhookDeliveries.attempts });
      if (inserted[0]) return { claimed: true, attempt: inserted[0].attempts };

      // Seen before. Take it over only if the earlier attempt failed or was
      // abandoned; the WHERE clause makes this atomic between racers.
      const abandonedBefore = new Date(Date.now() - ABANDONED_AFTER_MS);
      const reclaimed = await db
        .update(webhookDeliveries)
        .set({
          status: "processing",
          attempts: sql`${webhookDeliveries.attempts} + 1`,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(webhookDeliveries.deliveryId, delivery.deliveryId),
            or(
              eq(webhookDeliveries.status, "failed"),
              and(
                eq(webhookDeliveries.status, "processing"),
                lt(webhookDeliveries.updatedAt, abandonedBefore),
              ),
            ),
          ),
        )
        .returning({ attempts: webhookDeliveries.attempts });
      if (reclaimed[0]) return { claimed: true, attempt: reclaimed[0].attempts };

      const [existing] = await db
        .select({
          status: webhookDeliveries.status,
          payloadSha256: webhookDeliveries.payloadSha256,
        })
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.deliveryId, delivery.deliveryId))
        .limit(1);
      if (!existing) {
        // Deleted between our statements; extremely unlikely. Report it as
        // in progress so the caller answers "duplicate" and GitHub can
        // redeliver.
        return { claimed: false, status: "processing", payloadSha256: "" };
      }
      return { claimed: false, ...existing };
    },

    async complete(deliveryId, handler) {
      return db.transaction(async (tx) => {
        const result = await handler(tx);
        const now = new Date();
        await tx
          .update(webhookDeliveries)
          .set({
            status: result.status,
            outcome: result.outcome,
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(webhookDeliveries.deliveryId, deliveryId));
        return result;
      });
    },

    async markFailed(deliveryId, error) {
      await db
        .update(webhookDeliveries)
        .set({ status: "failed", lastError: error.slice(0, 500), updatedAt: new Date() })
        .where(eq(webhookDeliveries.deliveryId, deliveryId));
    },
  };
}
