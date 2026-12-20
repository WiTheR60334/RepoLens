import type { Metadata } from "next";
import { Suspense } from "react";

import { InsightsErrorBoundary } from "@/components/insights/insights-error-boundary";
import { InsightsPanel, InsightsSkeleton } from "@/components/insights/insights-panel";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Insights" };

export default function InsightsPage({ searchParams }: PageProps<"/insights">) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Insights"
        description="Engineering metrics calculated from the issues, triage results, investigations and reviews RepoLens has stored."
      />
      <InsightsErrorBoundary>
        <Suspense fallback={<InsightsSkeleton />}>
          <InsightsPanel searchParams={searchParams} />
        </Suspense>
      </InsightsErrorBoundary>
    </div>
  );
}
