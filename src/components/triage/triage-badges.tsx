import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/triage-display";

const TONE_VARIANT = {
  negative: "destructive",
  positive: "success",
  warning: "warning",
  progress: "info",
  neutral: "outline",
} as const satisfies Record<Tone, string>;

/** Badge coloured by a display tone, with a status dot for live states. */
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
    <Badge variant={TONE_VARIANT[tone]} className={cn("font-normal", className)}>
      {tone === "progress" ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-current"
        />
      ) : null}
      {children}
    </Badge>
  );
}

const PRIORITY_STYLE: Record<string, { bars: number; className: string }> = {
  low: { bars: 1, className: "text-muted-foreground" },
  medium: { bars: 2, className: "text-foreground" },
  high: { bars: 3, className: "text-warning" },
  critical: { bars: 4, className: "text-destructive" },
};

/** Suggested priority as a label with a small signal-strength glyph. */
export function PriorityIndicator({
  priority,
  label,
}: {
  priority: string;
  label: string;
}) {
  const style = PRIORITY_STYLE[priority] ?? PRIORITY_STYLE.low!;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", style.className)}>
      <span aria-hidden className="flex h-3 items-end gap-px">
        {[1, 2, 3, 4].map((bar) => (
          <span
            key={bar}
            className={cn(
              "w-[3px] rounded-[1px]",
              bar <= style.bars ? "bg-current" : "bg-current opacity-20",
            )}
            style={{ height: `${bar * 3}px` }}
          />
        ))}
      </span>
      {label}
    </span>
  );
}
