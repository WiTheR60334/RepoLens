import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** A headline number: label, value and an optional one-line hint. */
export function Stat({
  label,
  value,
  hint,
  icon: Icon,
  tone,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  /** Colours the value for states that need attention. */
  tone?: "warning" | "negative";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-xl bg-card px-4 py-3.5 shadow-xs ring-1 ring-foreground/8 dark:shadow-none dark:ring-foreground/10",
        className,
      )}
    >
      <span className="flex items-center gap-1.5 truncate text-xs font-medium text-muted-foreground">
        {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null}
        {label}
      </span>
      <span
        className={cn(
          "font-heading text-2xl font-semibold tracking-tight tabular-nums",
          tone === "warning" && "text-warning",
          tone === "negative" && "text-destructive",
        )}
      >
        {value}
      </span>
      {hint ? (
        <span className="truncate text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

/** Responsive grid for a row of Stats. */
export function StatGrid({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", className)}>
      {children}
    </div>
  );
}

export function StatSkeleton() {
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-card px-4 py-3.5 ring-1 ring-foreground/8">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="h-7 w-14" />
      <Skeleton className="h-3 w-24" />
    </div>
  );
}
