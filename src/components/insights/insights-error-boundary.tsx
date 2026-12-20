"use client";

import { catchError, type ErrorInfo } from "next/error";
import { AlertTriangleIcon, RotateCwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/** Error state for the Insights dashboard: what failed, and a retry. */
function InsightsErrorFallback(_props: object, { error, retry }: ErrorInfo) {
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;
  return (
    <Card role="alert">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <AlertTriangleIcon className="size-4 text-destructive" aria-hidden />
          Insights could not be loaded
        </CardTitle>
        <CardDescription>
          RepoLens could not read the metrics from the database. Nothing was changed. This
          is usually temporary (for example the database waking up); try again in a
          moment.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" onClick={() => retry()}>
          <RotateCwIcon data-icon="inline-start" aria-hidden />
          Try again
        </Button>
        {digest ? (
          <span className="text-xs text-muted-foreground">Reference: {digest}</span>
        ) : null}
      </CardContent>
    </Card>
  );
}

export const InsightsErrorBoundary = catchError(InsightsErrorFallback);
