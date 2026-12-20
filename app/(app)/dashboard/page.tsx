import type { Metadata } from "next";
import { Suspense } from "react";

import { OverviewPanel, OverviewSkeleton } from "@/components/dashboard/overview-panel";
import { SystemStatus, SystemStatusSkeleton } from "@/components/dashboard/system-status";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Overview" };

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="Your repositories, issues and investigations at a glance."
        actions={
          <Suspense fallback={<SystemStatusSkeleton />}>
            <SystemStatus />
          </Suspense>
        }
      />
      <Suspense fallback={<OverviewSkeleton />}>
        <OverviewPanel />
      </Suspense>
    </div>
  );
}
