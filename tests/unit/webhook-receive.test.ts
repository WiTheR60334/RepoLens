import { describe, expect, it, vi } from "vitest";

import type { WebhookHandler } from "@/server/github-app/webhooks/handlers";
import { receiveWebhook } from "@/server/github-app/webhooks/receive";

import { createMemoryDeliveryStore } from "../helpers/memory-delivery-store";
import { silentLogger, WEBHOOK_SECRET, webhookRequest } from "../helpers/webhook-request";

const issuePayload = {
  action: "opened",
  issue: { id: 11, number: 7 },
  repository: { id: 42, name: "demo", full_name: "octo/demo", private: false },
  installation: { id: 99 },
};

function setup(overrides: Partial<Record<string, WebhookHandler>> = {}) {
  const { store, rows } = createMemoryDeliveryStore();
  const handled = vi.fn<WebhookHandler>(async () => ({
    status: "processed",
    outcome: "issues.opened.recorded",
  }));
  const handlers = {
    installation: handled,
    installation_repositories: handled,
    issues: handled,
    push: handled,
    ...overrides,
  };
  const { logger, entries } = silentLogger();
  const receive = (request: ReturnType<typeof webhookRequest>) =>
    receiveWebhook(request, { secret: WEBHOOK_SECRET, store, handlers, logger });
  return { receive, rows, handled, entries, store };
}

describe("receiveWebhook: signatures", () => {
  it("rejects an unsigned request without storing anything", async () => {
    const { receive, rows, handled } = setup();
    const response = await receive(
      webhookRequest("issues", issuePayload, { signature: null }),
    );
    expect(response.status).toBe(401);
    expect(rows.size).toBe(0);
    expect(handled).not.toHaveBeenCalled();
  });

  it("rejects a request signed with the wrong secret", async () => {
    const { receive, rows } = setup();
    const response = await receive(
      webhookRequest("issues", issuePayload, { secret: "attacker-guess-0123456789" }),
    );
    expect(response.status).toBe(401);
    expect(rows.size).toBe(0);
  });

  it("checks the signature before the headers it does not cover", async () => {
    const { receive } = setup();
    const request = webhookRequest("issues", issuePayload, { signature: null });
    request.headers.delete("x-github-delivery");
    expect((await receive(request)).status).toBe(401);
  });

  it("rejects signed requests with missing or malformed delivery headers", async () => {
    const { receive, rows } = setup();
    const request = webhookRequest("issues", issuePayload);
    request.headers.set("x-github-delivery", "../../etc/passwd");
    expect((await receive(request)).status).toBe(400);
    expect(rows.size).toBe(0);
  });

  it("rejects signed bodies that are not JSON objects", async () => {
    const { receive } = setup();
    expect((await receive(webhookRequest("issues", "just a string"))).status).toBe(400);
  });
});

describe("receiveWebhook: duplicate deliveries", () => {
  it("processes a delivery once and acknowledges the redelivery as a duplicate", async () => {
    const { receive, handled, rows } = setup();
    const deliveryId = crypto.randomUUID();

    const first = await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    const second = await receive(webhookRequest("issues", issuePayload, { deliveryId }));

    expect(first).toEqual({
      status: 200,
      body: { ok: true, result: "processed", outcome: "issues.opened.recorded" },
    });
    expect(second).toEqual({
      status: 200,
      body: { ok: true, result: "duplicate", outcome: "processed" },
    });
    expect(handled).toHaveBeenCalledTimes(1);
    expect(rows.get(deliveryId)?.attempts).toBe(1);
  });

  it("runs the handler once when the same delivery arrives concurrently", async () => {
    const { receive, handled } = setup();
    const deliveryId = crypto.randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        receive(webhookRequest("issues", issuePayload, { deliveryId })),
      ),
    );
    expect(handled).toHaveBeenCalledTimes(1);
    expect(responses.filter((r) => r.body.result === "processed")).toHaveLength(1);
    expect(responses.filter((r) => r.body.result === "duplicate")).toHaveLength(4);
  });

  it("treats different delivery IDs with the same payload as separate events", async () => {
    const { receive, handled } = setup();
    await receive(webhookRequest("issues", issuePayload));
    await receive(webhookRequest("issues", issuePayload));
    expect(handled).toHaveBeenCalledTimes(2);
  });

  it("retries a failed delivery when GitHub redelivers it", async () => {
    let calls = 0;
    const flaky = vi.fn<WebhookHandler>(async () => {
      calls += 1;
      if (calls === 1) throw new Error("database briefly unavailable");
      return { status: "processed", outcome: "issues.opened.recorded" };
    });
    const { receive, rows } = setup({ issues: flaky });
    const deliveryId = crypto.randomUUID();

    const first = await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    expect(first.status).toBe(500);
    expect(rows.get(deliveryId)).toMatchObject({
      status: "failed",
      lastError: "Error: database briefly unavailable",
    });

    const retry = await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    expect(retry.status).toBe(200);
    expect(retry.body.result).toBe("processed");
    expect(rows.get(deliveryId)).toMatchObject({ status: "processed", attempts: 2 });

    const third = await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    expect(third.body.result).toBe("duplicate");
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it("warns when a delivery ID comes back with a different body", async () => {
    const { receive, entries } = setup();
    const deliveryId = crypto.randomUUID();
    await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    await receive(
      webhookRequest("issues", { ...issuePayload, action: "edited" }, { deliveryId }),
    );
    expect(
      entries.some((entry) => entry.event === "github.webhook.delivery_id_reused"),
    ).toBe(true);
  });
});

describe("receiveWebhook: events", () => {
  it("records unsupported events and ping without running a handler", async () => {
    const { receive, handled, rows } = setup();
    const ping = await receive(
      webhookRequest("ping", { zen: "Keep it logically awesome." }),
    );
    const star = await receive(webhookRequest("star", { action: "created" }));
    expect(ping.body).toEqual({ ok: true, result: "skipped", outcome: "ping" });
    expect(star.body).toEqual({
      ok: true,
      result: "skipped",
      outcome: "star.unsupported",
    });
    expect(handled).not.toHaveBeenCalled();
    expect(rows.size).toBe(2);
  });

  it("does not keep payloads from private repositories (D1)", async () => {
    const { receive, rows } = setup();
    const deliveryId = crypto.randomUUID();
    await receive(
      webhookRequest(
        "issues",
        { ...issuePayload, repository: { ...issuePayload.repository, private: true } },
        { deliveryId },
      ),
    );
    expect(rows.get(deliveryId)).toMatchObject({ payload: null, githubRepoId: 42 });
  });

  it("stores public payloads with their IDs and a body hash", async () => {
    const { receive, rows } = setup();
    const deliveryId = crypto.randomUUID();
    await receive(webhookRequest("issues", issuePayload, { deliveryId }));
    const row = rows.get(deliveryId);
    expect(row).toMatchObject({
      eventName: "issues",
      action: "opened",
      githubInstallationId: 99,
      githubRepoId: 42,
      payload: issuePayload,
    });
    expect(row?.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
