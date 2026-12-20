import "server-only";

import { connection } from "next/server";

import { Skeleton } from "@/components/ui/skeleton";
import { describeDatabaseHealth } from "@/lib/health-display";
import { cn } from "@/lib/utils";
import { getHealthReport } from "@/server/health/get-health-report";

/**
 * Live database status as a compact pill for the Overview header. Rendered
 * at request time inside a Suspense boundary.
 */
export async function SystemStatus() {
  await connection();
  const report = await getHealthReport();
  const database = describeDatabaseHealth(report.checks.database);
  const positive = database.tone === "positive";

  return (
    <div
      role="status"
      title={database.detail}
      className={cn(
        "inline-flex h-8 items-center gap-2 rounded-lg border bg-card px-3 text-xs shadow-xs",
        !positive && "border-destructive/40 text-destructive",
      )}
    >
      <span className="relative flex size-2">
        {positive ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-50 motion-reduce:hidden" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-2 rounded-full",
            positive ? "bg-success" : "bg-destructive",
          )}
        />
      </span>
      <span className="font-medium">Database {database.label.toLowerCase()}</span>
      <span className={cn("hidden sm:inline", positive && "text-muted-foreground")}>
        {database.detail}
      </span>
    </div>
  );
}

export function SystemStatusSkeleton() {
  return <Skeleton className="h-8 w-48 rounded-lg" />;
}
