import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/triage-display";

/** Badge coloured by a display tone. */
export function ToneBadge({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Badge
      variant={
        tone === "negative"
          ? "destructive"
          : tone === "positive"
            ? "secondary"
            : "outline"
      }
      className={cn(
        "font-normal",
        tone === "warning" &&
          "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300",
        className,
      )}
    >
      {children}
    </Badge>
  );
}
