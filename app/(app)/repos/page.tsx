import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/layout/page-header";
import {
  RepositoriesPanel,
  RepositoriesPanelSkeleton,
} from "@/components/repos/repositories-panel";

export const metadata: Metadata = { title: "Repositories" };

export default function RepositoriesPage({ searchParams }: PageProps<"/repos">) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Repositories"
        description="Connect public repositories through the RepoLens GitHub App and choose which ones to track."
      />
      <Suspense fallback={<RepositoriesPanelSkeleton />}>
        <RepositoriesPanel searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
