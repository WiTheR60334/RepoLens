import type {
  ClaimResult,
  DeliveryStore,
  HandlerResult,
  NewDelivery,
} from "@/server/github-app/webhooks/delivery-store";
import type { WebhookDeliveryStatus } from "@/server/db/schema";

type Row = NewDelivery & {
  status: WebhookDeliveryStatus;
  attempts: number;
  outcome: string | null;
  lastError: string | null;
};

/**
 * In-memory DeliveryStore with the same claim rules as the Postgres one:
 * insert-if-absent, reclaim only failed rows. Claims are synchronous between
 * awaits, so concurrent callers race the same way they would on a unique
 * constraint.
 */
export function createMemoryDeliveryStore() {
  const rows = new Map<string, Row>();
  const store: DeliveryStore = {
    async claim(delivery): Promise<ClaimResult> {
      const existing = rows.get(delivery.deliveryId);
      if (!existing) {
        rows.set(delivery.deliveryId, {
          ...delivery,
          status: "processing",
          attempts: 1,
          outcome: null,
          lastError: null,
        });
        return { claimed: true, attempt: 1 };
      }
      if (existing.status === "failed") {
        existing.status = "processing";
        existing.attempts += 1;
        return { claimed: true, attempt: existing.attempts };
      }
      return {
        claimed: false,
        status: existing.status,
        payloadSha256: existing.payloadSha256,
      };
    },
    async complete(deliveryId, handler): Promise<HandlerResult> {
      const result = await handler({} as never);
      const row = rows.get(deliveryId);
      if (row) {
        row.status = result.status;
        row.outcome = result.outcome;
      }
      return result;
    },
    async markFailed(deliveryId, error) {
      const row = rows.get(deliveryId);
      if (row) {
        row.status = "failed";
        row.lastError = error;
      }
    },
  };
  return { store, rows };
}
