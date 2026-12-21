import "server-only";

import { createHash } from "node:crypto";

import { deliveryEnvelopeSchema } from "@/server/github-app/webhooks/payloads";
import type {
  DeliveryStore,
  HandlerResult,
} from "@/server/github-app/webhooks/delivery-store";
import {
  isSupportedEvent,
  type SupportedEvent,
  type WebhookHandler,
} from "@/server/github-app/webhooks/handlers";
import { verifyWebhookSignature } from "@/server/github-app/webhooks/signature";
import type { Logger } from "@/server/shared/logger";

/** GitHub caps webhook payloads at 25 MB. */
export const MAX_WEBHOOK_BODY_BYTES = 25 * 1024 * 1024;

const DELIVERY_ID = /^[A-Za-z0-9-]{1,100}$/;
const EVENT_NAME = /^[a-z_]{1,64}$/;

export type WebhookResponse = {
  status: number;
  body: { ok: boolean; result: string; outcome?: string };
};

export type ReceiveWebhookDeps = {
  secret: string;
  store: DeliveryStore;
  handlers: Record<SupportedEvent, WebhookHandler>;
  logger: Logger;
  /**
   * Starts workflows for index runs a handler queued. Called after the
   * delivery's transaction commits; failures are logged, not returned, since
   * the queued run is picked up again by the daily catch-up.
   */
  dispatchIndexRuns?: (indexRunIds: readonly number[]) => Promise<void>;
  /** Starts workflows for triage runs a handler queued, after commit. */
  dispatchTriageRuns?: (triageRunIds: readonly number[]) => Promise<void>;
};

const reply = (status: number, result: string, outcome?: string): WebhookResponse => ({
  status,
  body: { ok: status < 400, result, ...(outcome ? { outcome } : {}) },
});

/**
 * Verifies, records and processes one GitHub webhook delivery.
 *
 * Order matters: the signature is checked against the raw bytes before
 * anything is parsed or stored, so unsigned requests cost one HMAC and
 * leave no trace. A verified delivery is then claimed by its delivery ID;
 * a redelivery of something already processed is acknowledged without
 * running the handler again. Delivery is at least once, not exactly once:
 * the handlers are idempotent so a retry after a failure is safe.
 */
export async function receiveWebhook(
  request: { headers: Headers; rawBody: Uint8Array },
  deps: ReceiveWebhookDeps,
): Promise<WebhookResponse> {
  const { headers, rawBody } = request;
  const log = deps.logger;

  if (rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES) return reply(413, "payload_too_large");

  if (!verifyWebhookSignature(deps.secret, rawBody, headers.get("x-hub-signature-256"))) {
    log.warn("github.webhook.bad_signature", {
      deliveryId: headers.get("x-github-delivery"),
      event: headers.get("x-github-event"),
    });
    return reply(401, "invalid_signature");
  }

  const deliveryId = headers.get("x-github-delivery") ?? "";
  const eventName = headers.get("x-github-event") ?? "";
  if (!DELIVERY_ID.test(deliveryId) || !EVENT_NAME.test(eventName)) {
    return reply(400, "missing_or_invalid_headers");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return reply(400, "invalid_json");
  }
  const envelope = deliveryEnvelopeSchema.safeParse(payload);
  if (!envelope.success || payload === null || typeof payload !== "object") {
    return reply(400, "invalid_payload");
  }

  // Raw payloads from private repositories are not kept in the delivery
  // inbox: what RepoLens needs from them is stored in its own tables, where
  // per-person access checks apply. The delivery is still recorded (IDs
  // only) so duplicates are recognised.
  const fromPrivateRepository = envelope.data.repository?.private === true;
  const payloadSha256 = createHash("sha256").update(rawBody).digest("hex");

  const claim = await deps.store.claim({
    deliveryId,
    eventName,
    action: envelope.data.action ?? null,
    githubInstallationId: envelope.data.installation?.id ?? null,
    githubRepoId: envelope.data.repository?.id ?? null,
    payloadSha256,
    payload: fromPrivateRepository ? null : (payload as Record<string, unknown>),
  });

  if (!claim.claimed) {
    if (claim.payloadSha256 !== "" && claim.payloadSha256 !== payloadSha256) {
      log.warn("github.webhook.delivery_id_reused", { deliveryId, eventName });
    }
    log.info("github.webhook.duplicate", { deliveryId, eventName, status: claim.status });
    return reply(200, "duplicate", claim.status);
  }

  const handler: (tx: Parameters<WebhookHandler>[0]) => Promise<HandlerResult> =
    isSupportedEvent(eventName)
      ? (tx) => deps.handlers[eventName](tx, payload)
      : async () => ({
          status: "skipped",
          outcome: eventName === "ping" ? "ping" : `${eventName}.unsupported`,
        });

  try {
    const result = await deps.store.complete(deliveryId, handler);
    log.info("github.webhook.handled", {
      deliveryId,
      eventName,
      attempt: claim.attempt,
      status: result.status,
      outcome: result.outcome,
    });
    if (result.indexRunIds?.length && deps.dispatchIndexRuns) {
      await deps.dispatchIndexRuns(result.indexRunIds).catch((error: unknown) => {
        log.error("github.webhook.dispatch_failed", { deliveryId, error });
      });
    }
    if (result.triageRunIds?.length && deps.dispatchTriageRuns) {
      await deps.dispatchTriageRuns(result.triageRunIds).catch((error: unknown) => {
        log.error("github.webhook.triage_dispatch_failed", { deliveryId, error });
      });
    }
    return reply(200, result.status, result.outcome);
  } catch (error) {
    const summary =
      error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error";
    log.error("github.webhook.failed", {
      deliveryId,
      eventName,
      attempt: claim.attempt,
      error,
    });
    await deps.store.markFailed(deliveryId, summary).catch((markError: unknown) => {
      log.error("github.webhook.mark_failed_failed", { deliveryId, error: markError });
    });
    // A 5xx shows as failed in the App's delivery log, where it can be
    // redelivered; the redelivery reclaims this row.
    return reply(500, "processing_failed");
  }
}
