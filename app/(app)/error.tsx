"use client";

import { useEffect } from "react";
import { AlertTriangleIcon, RotateCwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * Fallback for an unexpected error on a dashboard page. The shell (sidebar
 * and top bar) stays, so people can move to another page or try again.
 */
export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;
  return (
    <div role="alert">
      <EmptyState
        icon={AlertTriangleIcon}
        title="This page could not be loaded"
        description={
          <>
            Nothing was changed. This is usually temporary, for example while the database
            wakes up; try again in a moment.
            {digest ? (
              <span className="mt-2 block text-xs">Reference: {digest}</span>
            ) : null}
          </>
        }
        action={
          <Button variant="outline" size="sm" onClick={() => retry()}>
            <RotateCwIcon data-icon="inline-start" aria-hidden />
            Try again
          </Button>
        }
      />
    </div>
  );
}
