import { describe, expect, it } from "vitest";

/*
 * End-to-end smoke tests against a running RepoLens server (local
 * `npm run start` or a deployment). They only read: no sign-in, no GitHub
 * App, no AI. Run with E2E_BASE_URL=http://localhost:3000 npm run test:e2e.
 *
 * The public demo lookup reaches the real GitHub API anonymously, so it
 * accepts either a result or an honest rate-limit answer.
 */

const base = (process.env.E2E_BASE_URL ?? "").replace(/\/+$/, "");
const run = base ? describe : describe.skip;

const get = (path: string, init?: RequestInit) =>
  fetch(`${base}${path}`, { redirect: "manual", ...init });

run(`RepoLens at ${base || "(E2E_BASE_URL not set)"}`, () => {
  it("reports healthy with a reachable database", async () => {
    const response = await get("/api/health");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      status: string;
      checks: { database: { status: string } };
    };
    expect(body.status).toBe("ok");
    expect(body.checks.database.status).toBe("up");
  });

  it("sends security headers and hides the framework banner", async () => {
    const response = await get("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it.each(["/", "/dashboard", "/demo", "/repos", "/insights", "/reviews"])(
    "renders %s",
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("RepoLens");
    },
  );

  it("public demo: rejects a URL that is not a GitHub repository", async () => {
    const response = await get(
      `/api/demo/repository?url=${encodeURIComponent("https://example.com/a/b")}`,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false });
  });

  it("public demo: looks up a public repository without the GitHub App", async () => {
    const response = await get(
      `/api/demo/repository?url=${encodeURIComponent("https://github.com/octocat/Hello-World")}`,
    );
    const body = (await response.json()) as { ok: boolean; error?: string };
    if (response.status === 429) {
      // GitHub's shared anonymous quota is used up: answered honestly.
      expect(body.error).toMatch(/^(rate_limited|too_many_requests)$/);
      expect(response.headers.get("retry-after")).toMatch(/^\d+$/);
      return;
    }
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      repository: { fullName: "octocat/Hello-World" },
    });
  });

  it("public demo page renders results or an honest limit message", async () => {
    const response = await get(
      `/demo?url=${encodeURIComponent("https://github.com/octocat/Hello-World")}`,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/octocat\/Hello-World|rate limit|many lookups/);
  });

  it("refuses unsigned webhooks", async () => {
    const response = await get("/api/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": "e2e-smoke",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      body: "{}",
    });
    // 503 when the GitHub App is not configured on this deployment.
    expect([401, 503]).toContain(response.status);
  });

  it("refuses the cron endpoint without its secret", async () => {
    const response = await get("/api/cron/indexing");
    expect([401, 503]).toContain(response.status);
  });
});
