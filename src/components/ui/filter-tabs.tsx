import Link from "next/link";

import { cn } from "@/lib/utils";

export type FilterTab = {
  key: string;
  label: string;
  href: string;
  count?: number;
};

/**
 * A segmented control made of links, so the filter lives in the URL, works
 * without JavaScript and can be shared.
 */
export function FilterTabs({
  tabs,
  active,
  label,
}: {
  tabs: readonly FilterTab[];
  active: string;
  label: string;
}) {
  return (
    <nav
      aria-label={label}
      className="inline-flex w-fit max-w-full items-center gap-0.5 self-start overflow-x-auto rounded-lg bg-muted p-0.5"
    >
      {tabs.map((tab) => {
        const current = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            scroll={false}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/40",
              current
                ? "bg-background text-foreground shadow-xs dark:bg-input/40"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.count !== undefined ? (
              <span
                className={cn(
                  "rounded px-1 text-xs tabular-nums",
                  current ? "text-muted-foreground" : "text-muted-foreground/80",
                )}
              >
                {tab.count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
