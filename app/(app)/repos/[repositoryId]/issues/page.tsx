import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/layout/page-header";
import {
  BackToRepositories,
  IssuesPanel,
  TriagePanelSkeleton,
} from "@/components/triage/issues-panel";

export const metadata: Metadata = { title: "Issue triage" };

export default function RepositoryIssuesPage({
  params,
  searchParams,
}: PageProps<"/repos/[repositoryId]/issues">) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={
          <div className="md:hidden">
            <BackToRepositories />
          </div>
        }
        title="Issue triage"
        description="Classification, structured details and possible duplicates for a tracked repository's issues."
      />
      <Suspense fallback={<TriagePanelSkeleton />}>
        <IssuesPanel params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
