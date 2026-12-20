"use client";

import { LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { insightsHref } from "@/lib/insights/scope";

/**
 * Repository filter for /insights. The choice lives in the URL (`?repo=`),
 * so a filtered view can be shared and reloaded; while the new numbers load
 * the current ones stay visible and a spinner shows.
 */
export function RepositoryFilter({
  repositories,
  selected,
}: {
  repositories: { id: number; fullName: string }[];
  selected: number | "all";
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <form action="/insights" method="get" className="flex items-center gap-2">
      <label htmlFor="insights-repo" className="text-sm text-muted-foreground">
        Repository
      </label>
      <select
        id="insights-repo"
        name="repo"
        value={String(selected)}
        disabled={pending}
        onChange={(event) => {
          const value = event.target.value;
          startTransition(() => {
            router.push(insightsHref(value === "all" ? "all" : Number(value)));
          });
        }}
        className="h-8 max-w-64 min-w-0 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <option value="all">All tracked repositories</option>
        {repositories.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.fullName}
          </option>
        ))}
      </select>
      <span className="inline-flex size-4 items-center" aria-live="polite">
        {pending ? (
          <>
            <LoaderCircleIcon
              className="size-4 animate-spin text-muted-foreground"
              aria-hidden
            />
            <span className="sr-only">Updating</span>
          </>
        ) : null}
      </span>
      <noscript>
        <button type="submit" className="text-sm underline">
          Apply
        </button>
      </noscript>
    </form>
  );
}
