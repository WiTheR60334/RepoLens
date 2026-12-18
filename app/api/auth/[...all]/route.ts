import { connection } from "next/server";
import { toNextJsHandler } from "better-auth/next-js";

import { getAuth } from "@/server/auth/auth";

/** Better Auth endpoints: GitHub sign-in callback, session, sign-out. */
function handle(request: Request): Promise<Response> {
  const auth = getAuth();
  if (auth === null) {
    return Promise.resolve(
      Response.json({ error: "GitHub sign-in is not configured" }, { status: 503 }),
    );
  }
  return toNextJsHandler(auth).GET(request);
}

export async function GET(request: Request) {
  // Request-time only: never prerendered or cached.
  await connection();
  return handle(request);
}

export async function POST(request: Request) {
  const auth = getAuth();
  if (auth === null) return handle(request);
  return toNextJsHandler(auth).POST(request);
}
