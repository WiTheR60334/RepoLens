import "server-only";

import { connection } from "next/server";
import { LogInIcon, LogOutIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { signInWithGitHub, signOut } from "@/server/actions/auth";
import { getAuth } from "@/server/auth/auth";
import { getSignedInUser } from "@/server/auth/session";

/** Header control: "Sign in with GitHub", or the user with a sign-out button. */
export async function UserMenu() {
  // Reads the session cookie: request time only, never in the static shell.
  await connection();
  if (getAuth() === null) return null;
  const user = await getSignedInUser();

  if (user === null) {
    return (
      <form action={signInWithGitHub}>
        <Button type="submit" size="sm" variant="outline">
          <LogInIcon data-icon="inline-start" aria-hidden />
          Sign in with GitHub
        </Button>
      </form>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {user.image ? (
        // eslint-disable-next-line @next/next/no-img-element -- GitHub avatar, tiny and remote
        <img src={user.image} alt="" className="size-6 rounded-full border" />
      ) : null}
      <span className="hidden max-w-40 truncate text-sm sm:inline">{user.name}</span>
      <form action={signOut}>
        <Button type="submit" size="icon-sm" variant="ghost" aria-label="Sign out">
          <LogOutIcon aria-hidden />
        </Button>
      </form>
    </div>
  );
}

export function UserMenuSkeleton() {
  return <Skeleton className="h-7 w-28" />;
}

/** Full-width sign-in prompt for pages that need an account. */
export function SignInPrompt({ reason }: { reason: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center">
      <p className="max-w-md text-sm text-muted-foreground">{reason}</p>
      <form action={signInWithGitHub}>
        <Button type="submit">
          <LogInIcon data-icon="inline-start" aria-hidden />
          Sign in with GitHub
        </Button>
      </form>
    </div>
  );
}
