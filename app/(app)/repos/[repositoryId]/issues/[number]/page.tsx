import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { IssueDetailPanel } from "@/components/triage/issue-detail-panel";
import { TriagePanelSkeleton } from "@/components/triage/issues-panel";

export const metadata: Metadata = { title: "Issue triage" };

export default function IssueTriagePage({
  params,
  searchParams,
}: PageProps<"/repos/[repositoryId]/issues/[number]">) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Issue"
        description="What RepoLens found for this issue. Every result here is a suggestion for a person to review."
      />
      <Suspense fallback={<TriagePanelSkeleton />}>
        <IssueDetailPanel params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
