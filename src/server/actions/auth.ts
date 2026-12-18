"use server";

import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth } from "@/server/auth/auth";

/** Starts GitHub sign-in and returns to /repos afterwards. */
export async function signInWithGitHub() {
  const auth = getAuth();
  if (auth === null) redirect("/repos?github=not_configured");
  const result = await auth.api.signInSocial({
    body: { provider: "github", callbackURL: "/repos" },
    headers: await headers(),
  });
  if (!result.url) redirect("/repos?github=sign_in_failed");
  redirect(result.url);
}

export async function signOut() {
  const auth = getAuth();
  if (auth !== null) await auth.api.signOut({ headers: await headers() });
  redirect("/");
}
