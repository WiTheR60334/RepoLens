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
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        notice.tone === "negative" && "border-destructive/40 text-destructive",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{notice.message}</p>
    </div>
  );
}
