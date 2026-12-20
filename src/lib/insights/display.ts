/** Formatting for the Insights dashboard. Client-safe and pure. */

const integer = new Intl.NumberFormat("en-US");

export function formatCount(n: number): string {
  return integer.format(n);
}

/** "42%", or "–" when there is no data to compute a rate from. */
export function formatRate(value: number | null): string {
  if (value === null) return "–";
  const pct = value * 100;
  return `${pct > 0 && pct < 1 ? "<1" : Math.round(pct)}%`;
}

/** Durations given in days: "5 h", "3 d", "2.5 mo", "1.2 y"; "–" for null. */
export function formatDays(days: number | null): string {
  if (days === null) return "–";
  if (days < 1) {
    const hours = days * 24;
    return hours < 1
      ? `${Math.max(1, Math.round(hours * 60))} min`
      : `${Math.round(hours)} h`;
  }
  if (days < 60) return `${Math.round(days)} d`;
  if (days < 365) return `${(days / 30).toFixed(1)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}

export function formatSeconds(seconds: number | null): string {
  if (seconds === null) return "–";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return `${(seconds / 60).toFixed(1)} min`;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Compact token counts: 950, 12.4K, 1.3M. */
export function formatCompact(n: number): string {
  if (n < 1000) return integer.format(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "2026-12-14" → "Dec 14" (dates are UTC week starts). */
export function formatWeek(isoDate: string): string {
  const [, month, day] = isoDate.split("-").map(Number);
  return `${MONTHS[(month ?? 1) - 1]} ${day}`;
}

/** "2026-12-18T09:29:00Z" → "18 Dec 2026" (UTC). */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export const PURPOSE_LABELS: Record<string, string> = {
  classify: "Classification",
  judge_duplicates: "Duplicate judging",
  embed: "Embeddings",
  investigate: "Investigations",
};

export const PATTERN_KIND_LABELS: Record<string, string> = {
  component: "Component",
  error_message: "Error message",
  code_area: "Code area",
};

/** "#2, #3, #5" with at most `max` numbers, then "+n more". */
export function formatIssueNumbers(numbers: readonly number[], max = 6): string {
  const shown = numbers.slice(0, max).map((n) => `#${n}`);
  const rest = numbers.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest} more` : shown.join(", ");
}
