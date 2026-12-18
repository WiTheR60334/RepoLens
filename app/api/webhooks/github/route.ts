import { getDb } from "@/server/db/client";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { createDeliveryStore } from "@/server/github-app/webhooks/delivery-store";
import { HANDLERS } from "@/server/github-app/webhooks/handlers";
import {
  MAX_WEBHOOK_BODY_BYTES,
  receiveWebhook,
} from "@/server/github-app/webhooks/receive";
import { dispatchIndexRuns } from "@/server/indexing/dispatch";
import { logger } from "@/server/shared/logger";

/**
 * POST /api/webhooks/github: GitHub App webhook receiver. Authenticated by
 * the X-Hub-Signature-256 HMAC, not by a session.
 */
export async function POST(request: Request) {
  const config = getGitHubAppConfig();
  if (config === null) {
    return Response.json({ ok: false, result: "not_configured" }, { status: 503 });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BODY_BYTES) {
    return Response.json({ ok: false, result: "payload_too_large" }, { status: 413 });
  }

  // The signature covers the exact bytes, so read them before any parsing.
  const rawBody = new Uint8Array(await request.arrayBuffer());
  const response = await receiveWebhook(
    { headers: request.headers, rawBody },
    {
      secret: config.webhookSecret,
      store: createDeliveryStore(getDb()),
      handlers: HANDLERS,
      logger,
      dispatchIndexRuns: (ids) => dispatchIndexRuns(getDb(), ids),
    },
  );
  return Response.json(response.body, {
    status: response.status,
    headers: { "Cache-Control": "no-store" },
  });
}
