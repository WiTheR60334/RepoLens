import "server-only";

import { cookies } from "next/headers";

import type { FlowResult } from "@/server/github-app/install-flow";

/** Applies a flow step's cookie instruction and redirects. */
export async function flowResponse(
  result: FlowResult,
  baseUrl: string,
): Promise<Response> {
  const jar = await cookies();
  if (result.cookie && "set" in result.cookie) {
    const { name, value, options } = result.cookie.set;
    jar.set(name, value, options);
  } else if (result.cookie && "clear" in result.cookie) {
    jar.delete(result.cookie.clear);
  }
  // Relative targets are resolved against the configured origin, never the
  // request's Host header.
  const target = new URL(result.redirectTo, baseUrl);
  return new Response(null, {
    status: 303,
    headers: { Location: target.toString(), "Cache-Control": "no-store" },
  });
}

export async function readStateCookie(name: string): Promise<string | undefined> {
  return (await cookies()).get(name)?.value;
}
