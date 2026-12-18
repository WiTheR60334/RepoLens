import { connection, type NextRequest } from "next/server";

import { getSignedInUser } from "@/server/auth/session";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { flowResponse, readStateCookie } from "@/server/github-app/flow-response";
import { handleSetupCallback, noticeUrl } from "@/server/github-app/install-flow";
import { installStateCookie } from "@/server/github-app/install-state";

/** GET /api/github/installation-callback: the App's setup URL. */
export async function GET(request: NextRequest) {
  // Request-time only: never prerendered or cached.
  await connection();
  const config = getGitHubAppConfig();
  if (config === null) {
    return Response.redirect(new URL(noticeUrl("not_configured"), request.url), 303);
  }
  const result = handleSetupCallback({
    config,
    user: await getSignedInUser(),
    params: request.nextUrl.searchParams,
    cookieNonce: await readStateCookie(installStateCookie(config.secureCookies).name),
  });
  return flowResponse(result, config.baseUrl);
}
