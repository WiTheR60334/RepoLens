import { connection, type NextRequest } from "next/server";

import { getSignedInUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { createInstallationGateway } from "@/server/github-app/connect-installation";
import { flowResponse, readStateCookie } from "@/server/github-app/flow-response";
import { handleAuthorizeCallback, noticeUrl } from "@/server/github-app/install-flow";
import { installStateCookie } from "@/server/github-app/install-state";

/** GET /api/github/authorize-callback: the App's user-authorization callback URL. */
export async function GET(request: NextRequest) {
  // Request-time only: never prerendered or cached.
  await connection();
  const config = getGitHubAppConfig();
  if (config === null) {
    return Response.redirect(new URL(noticeUrl("not_configured"), request.url), 303);
  }
  const result = await handleAuthorizeCallback({
    config,
    user: await getSignedInUser(),
    params: request.nextUrl.searchParams,
    cookieNonce: await readStateCookie(installStateCookie(config.secureCookies).name),
    db: getDb(),
    gateway: createInstallationGateway(config),
  });
  return flowResponse(result, config.baseUrl);
}
