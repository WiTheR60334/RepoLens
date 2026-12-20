import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react";

import type { Notice } from "@/lib/github-notices";
import { cn } from "@/lib/utils";

const ICONS = {
  positive: CircleCheckIcon,
  neutral: InfoIcon,
  negative: CircleAlertIcon,
} as const;

export function NoticeBanner({ notice }: { notice: Notice }) {
  const Icon = ICONS[notice.tone];
  return (
    <div
      role={notice.tone === "negative" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm",
        notice.tone === "negative" &&
          "border-destructive/30 bg-destructive/5 text-destructive",
        notice.tone === "positive" && "border-success/30 bg-success/5 text-success",
        notice.tone === "neutral" &&
          "border-info/25 bg-info/5 text-foreground [&>svg]:text-info",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{notice.message}</p>
    </div>
  );
}
