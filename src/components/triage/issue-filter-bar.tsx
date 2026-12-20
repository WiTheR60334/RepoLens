"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { LoaderCircleIcon, SearchIcon, XIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import {
  ISSUE_CATEGORY_FILTERS,
  hasActiveIssueFilters,
  issueFiltersHref,
  type IssueFilters,
} from "@/lib/issue-filters";
import { CATEGORY_LABELS } from "@/lib/triage-display";

/**
 * Search, category and duplicate filters for the issue list. A plain GET form
 * underneath, so it also works without JavaScript; with it, the selects apply
 * at once and the current rows stay visible while the new ones load.
 */
export function IssueFilterBar({
  repositoryId,
  filters,
}: {
  repositoryId: number;
  filters: IssueFilters;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const go = (change: Partial<IssueFilters>) =>
    startTransition(() => {
      router.push(issueFiltersHref(repositoryId, filters, change), { scroll: false });
    });

  return (
    <form
      action={`/repos/${repositoryId}/issues`}
      method="get"
      role="search"
      className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
      onSubmit={(event) => {
        event.preventDefault();
        const q = new FormData(event.currentTarget).get("q");
        go({ q: typeof q === "string" ? q.trim() : "" });
      }}
    >
      {filters.state !== "all" ? (
        <input type="hidden" name="state" value={filters.state} />
      ) : null}
      <div className="relative sm:w-64">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <label htmlFor="issue-search" className="sr-only">
          Search issues
        </label>
        <Input
          id="issue-search"
          key={filters.q}
          name="q"
          type="search"
          defaultValue={filters.q}
          placeholder="Search title or #number"
          className="pl-8"
          maxLength={200}
        />
      </div>
      <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
        <label htmlFor="issue-category" className="sr-only">
          Category
        </label>
        <NativeSelect
          id="issue-category"
          name="category"
          value={filters.category}
          disabled={pending}
          className="w-full sm:w-auto"
          onChange={(event) => go({ category: event.target.value })}
        >
          <option value="all">All categories</option>
          {ISSUE_CATEGORY_FILTERS.map((category) => (
            <option key={category} value={category}>
              {CATEGORY_LABELS[category]}
            </option>
          ))}
          <option value="untriaged">Not triaged</option>
        </NativeSelect>
        <label htmlFor="issue-duplicates" className="sr-only">
          Duplicates
        </label>
        <NativeSelect
          id="issue-duplicates"
          name="duplicates"
          value={filters.duplicates}
          disabled={pending}
          className="w-full sm:w-auto"
          onChange={(event) =>
            go({ duplicates: event.target.value as IssueFilters["duplicates"] })
          }
        >
          <option value="any">Duplicates: any</option>
          <option value="flagged">Duplicates: flagged</option>
          <option value="none">Duplicates: none flagged</option>
        </NativeSelect>
        <noscript>
          <button type="submit" className={buttonVariants({ size: "sm" })}>
            Apply
          </button>
        </noscript>
        {hasActiveIssueFilters(filters) ? (
          <Link
            href={`/repos/${repositoryId}/issues`}
            scroll={false}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <XIcon data-icon="inline-start" aria-hidden />
            Clear filters
          </Link>
        ) : null}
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
      </div>
    </form>
  );
}
