import { signWebhookBody } from "@/server/github-app/webhooks/signature";

export const WEBHOOK_SECRET = "test-webhook-secret-0123456789";

/** Builds a webhook request the way GitHub sends it. */
export function webhookRequest(
  event: string,
  payload: unknown,
  options: { deliveryId?: string; secret?: string; signature?: string | null } = {},
) {
  const body = JSON.stringify(payload);
  const headers = new Headers({
    "content-type": "application/json",
    "x-github-event": event,
    "x-github-delivery": options.deliveryId ?? crypto.randomUUID(),
  });
  const signature =
    options.signature === undefined
      ? signWebhookBody(options.secret ?? WEBHOOK_SECRET, body)
      : options.signature;
  if (signature !== null) headers.set("x-hub-signature-256", signature);
  return { headers, rawBody: new TextEncoder().encode(body) };
}

export function silentLogger() {
  const entries: { level: string; event: string; fields?: Record<string, unknown> }[] =
    [];
  const log = (level: string) => (event: string, fields?: Record<string, unknown>) =>
    entries.push({ level, event, ...(fields ? { fields } : {}) });
  return {
    entries,
    logger: {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    },
  };
}
