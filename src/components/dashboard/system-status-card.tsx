import "server-only";

import { connection } from "next/server";
import { DatabaseIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { describeDatabaseHealth } from "@/lib/health-display";
import { getHealthReport } from "@/server/health/get-health-report";

function StatusCardFrame({ children }: { children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>System status</CardTitle>
        <CardDescription>Live check of the services RepoLens depends on.</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** Live database status. Rendered at request time inside a Suspense boundary. */
export async function SystemStatusCard() {
  await connection();
  const report = await getHealthReport();
  const database = describeDatabaseHealth(report.checks.database);

  return (
    <StatusCardFrame>
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          <DatabaseIcon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Database</p>
            <Badge variant={database.tone === "positive" ? "secondary" : "destructive"}>
              <span
                aria-hidden
                className={
                  database.tone === "positive"
                    ? "size-1.5 rounded-full bg-emerald-500"
                    : "size-1.5 rounded-full bg-destructive"
                }
              />
              {database.label}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">{database.detail}</p>
        </div>
      </div>
    </StatusCardFrame>
  );
}

export function SystemStatusCardSkeleton() {
  return (
    <StatusCardFrame>
      <div className="flex items-start gap-3" aria-busy="true">
        <Skeleton className="size-9 rounded-lg" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-3 w-40" />
        </div>
      </div>
    </StatusCardFrame>
  );
}
