import { connection, type NextRequest } from "next/server";

import { parseRepositoryUrl } from "@/lib/github-repository-url";
import { getSignedInUser, getUserGitHubToken } from "@/server/auth/session";
import { getPublicRepository } from "@/server/public-demo/get-public-repository";
import { clientIpFrom } from "@/server/shared/rate-limit";

/**
 * GET /api/demo/repository?url=<github repository URL>
 * Public demo mode: metadata and open issues of a public repository,
 * fetched with the signed-in user's token or anonymously.
 */
export async function GET(request: NextRequest) {
  // Request-time only: never prerendered or cached.
  await connection();
  const parsed = parseRepositoryUrl(request.nextUrl.searchParams.get("url") ?? "");
  if (!parsed.ok) {
    return Response.json({ ok: false, error: parsed.error }, { status: 400 });
  }

  const user = await getSignedInUser();
  const userToken = user ? await getUserGitHubToken(user) : null;
  const result = await getPublicRepository(parsed.value, {
    userToken,
    clientKey: clientIpFrom(request.headers),
  });

  const status = result.ok
    ? 200
    : result.error === "rate_limited" || result.error === "too_many_requests"
      ? 429
      : result.error === "github_unavailable"
        ? 502
        : 404;
  const headers: Record<string, string> = { "Cache-Control": "private, no-store" };
  if (!result.ok && result.retryAt) {
    const seconds = Math.max(
      1,
      Math.ceil((Date.parse(result.retryAt) - Date.now()) / 1000),
    );
    headers["Retry-After"] = String(seconds);
  }
  return Response.json(result, { status, headers });
}
