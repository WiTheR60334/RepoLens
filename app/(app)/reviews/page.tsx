import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { ReviewQueuePanel, ReviewQueueSkeleton } from "@/components/review/review-queue";

export const metadata: Metadata = { title: "Reviews" };

export default function ReviewsPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Reviews"
        description="AI results and proposed GitHub comments waiting for a person. Nothing is posted to GitHub without an explicit approval."
      />
      <Suspense fallback={<ReviewQueueSkeleton />}>
        <ReviewQueuePanel />
      </Suspense>
    </div>
  );
}
