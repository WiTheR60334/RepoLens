import type { Metadata } from "next";
import { Suspense } from "react";

import { RepositoriesEmptyState } from "@/components/dashboard/repositories-empty-state";
import {
  SystemStatusCard,
  SystemStatusCardSkeleton,
} from "@/components/dashboard/system-status-card";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Overview" };

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="Your repositories, issues and investigations at a glance."
      />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <RepositoriesEmptyState />
        </div>
        <Suspense fallback={<SystemStatusCardSkeleton />}>
          <SystemStatusCard />
        </Suspense>
      </div>
    </div>
  );
}
