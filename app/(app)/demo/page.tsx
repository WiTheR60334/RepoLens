import type { Metadata } from "next";
import { Suspense } from "react";

import { DemoForm } from "@/components/demo/demo-form";
import { DemoResults, DemoResultsSkeleton } from "@/components/demo/demo-results";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Public demo" };

async function DemoBody({
  searchParams,
}: {
  searchParams: PageProps<"/demo">["searchParams"];
}) {
  const params = await searchParams;
  const url = typeof params.url === "string" ? params.url : "";
  return (
    <div className="flex flex-col gap-6">
      <DemoForm defaultValue={url} />
      {url ? (
        <Suspense key={url} fallback={<DemoResultsSkeleton />}>
          <DemoResults url={url} />
        </Suspense>
      ) : null}
    </div>
  );
}

export default function DemoPage({ searchParams }: PageProps<"/demo">) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Public repository demo"
        description="Look at any public GitHub repository without installing anything. Read-only, separate from the GitHub App, and nothing is stored."
      />
      <Suspense fallback={<DemoForm defaultValue="" />}>
        <DemoBody searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
