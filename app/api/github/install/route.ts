import { connection } from "next/server";
import { getSignedInUser } from "@/server/auth/session";
import { getGitHubAppConfig } from "@/server/github-app/config";
import { flowResponse } from "@/server/github-app/flow-response";
import { noticeUrl, startInstall } from "@/server/github-app/install-flow";

/** GET /api/github/install: send a signed-in user to install the App. */
export async function GET(request: Request) {
  // Request-time only: never prerendered or cached.
  await connection();
  const config = getGitHubAppConfig();
  if (config === null) {
    return Response.redirect(new URL(noticeUrl("not_configured"), request.url), 303);
  }
  const user = await getSignedInUser();
  if (user === null) {
    return flowResponse(
      { redirectTo: noticeUrl("sign_in_required"), cookie: null },
      config.baseUrl,
    );
  }
  return flowResponse(startInstall(config, user), config.baseUrl);
}
