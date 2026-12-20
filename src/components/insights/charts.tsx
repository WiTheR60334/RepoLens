"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/*
 * Small, dependency-free charts for the Insights dashboard. Marks follow one
 * spec everywhere: bars at most 24px thick with a 4px rounded data end,
 * hairline grid, 2px lines, 8px markers with a surface ring, values and
 * labels in text colours (never the series colour), a hover/focus tooltip on
 * every mark, and a table view under each chart for exact numbers.
 */

const fmt = new Intl.NumberFormat("en-US");

export type SeriesColor = "chart-1" | "chart-2" | "chart-3";
const FILL: Record<SeriesColor, string> = {
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
};
const STROKE: Record<SeriesColor, string> = {
  "chart-1": "var(--chart-1)",
  "chart-2": "var(--chart-2)",
  "chart-3": "var(--chart-3)",
};

function Tooltip({
  children,
  className,
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      role="tooltip"
      style={style}
      className={cn(
        "pointer-events-none absolute z-10 min-w-32 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** "Show as table" disclosure for exact values. */
export function TableView({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: string[];
  rows: (string | number)[][];
}) {
  return (
    <details className="group text-xs">
      <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">
        Show as table
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse tabular-nums">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column, i) => (
                <th
                  key={column}
                  scope="col"
                  className={cn(
                    "border-b px-2 py-1 font-medium text-muted-foreground",
                    i === 0 ? "text-left" : "text-right",
                  )}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row[0])}>
                {row.map((cell, i) => (
                  <td
                    key={i}
                    className={cn(
                      "border-b border-border/50 px-2 py-1",
                      i === 0 ? "text-left" : "text-right",
                    )}
                  >
                    {typeof cell === "number" ? fmt.format(cell) : cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export type BarListItem = {
  key: string;
  label: string;
  value: number;
  /** Extra lines for the tooltip. */
  detail?: string[];
  href?: string;
};

/** Horizontal bars, one hue, value at the tip. For ranked counts. */
export function BarList({
  items,
  ariaLabel,
  max,
}: {
  items: BarListItem[];
  ariaLabel: string;
  max?: number;
}) {
  const [active, setActive] = useState<string | null>(null);
  const top = Math.max(max ?? 0, ...items.map((item) => item.value), 1);
  return (
    <ul aria-label={ariaLabel} className="flex flex-col gap-2.5">
      {items.map((item) => {
        const width = (item.value / top) * 100;
        const show = active === item.key;
        return (
          <li
            key={item.key}
            tabIndex={0}
            aria-label={`${item.label}: ${fmt.format(item.value)}`}
            className="relative flex flex-col gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onMouseEnter={() => setActive(item.key)}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(item.key)}
            onBlur={() => setActive(null)}
          >
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate" title={item.label}>
                {item.label}
              </span>
              <span className="font-medium tabular-nums">{fmt.format(item.value)}</span>
            </div>
            <div className="h-2 w-full rounded-r-sm bg-muted/60">
              {item.value > 0 ? (
                <div
                  className="h-2 rounded-r-[4px] bg-chart-1"
                  style={{ width: `${Math.max(width, 1.5)}%` }}
                />
              ) : null}
            </div>
            {show && item.detail && item.detail.length > 0 ? (
              <Tooltip className="top-full left-0 mt-1">
                <div className="font-medium">{item.label}</div>
                {item.detail.map((line) => (
                  <div key={line} className="text-muted-foreground">
                    {line}
                  </div>
                ))}
              </Tooltip>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export type ColumnDatum = {
  key: string;
  label: string;
  /** Axis label; defaults to `label`. */
  axisLabel?: string;
  value: number;
  detail?: string;
};

/** Vertical columns from one baseline, one hue. For ordered buckets. */
export function ColumnChart({
  data,
  ariaLabel,
  height = 160,
  labelEvery = 1,
}: {
  data: ColumnDatum[];
  ariaLabel: string;
  height?: number;
  /** Show every n-th x label, counted back from the last. */
  labelEvery?: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1, ...data.map((d) => d.value));
  const ticks = niceTicks(top);
  const scaleMax = ticks[ticks.length - 1]!;
  return (
    <div role="img" aria-label={ariaLabel} className="flex flex-col gap-1">
      <div className="flex gap-2">
        <div
          className="relative w-6 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums"
          style={{ height }}
          aria-hidden
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2"
              style={{ top: `${100 - (tick / scaleMax) * 100}%` }}
            >
              {tick}
            </span>
          ))}
        </div>
        <div className="relative flex-1" style={{ height }}>
          {ticks.map((tick) => (
            <div
              key={tick}
              aria-hidden
              className={cn(
                "absolute inset-x-0 h-px",
                tick === 0 ? "bg-chart-axis" : "bg-chart-grid",
              )}
              style={{ top: `${100 - (tick / scaleMax) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {data.map((d, i) => (
              <div
                key={d.key}
                className="relative flex h-full flex-1 items-end justify-center"
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
              >
                {d.value > 0 ? (
                  <div
                    className="w-full max-w-6 rounded-t-[4px] bg-chart-1"
                    style={{ height: `${(d.value / scaleMax) * 100}%` }}
                  />
                ) : null}
                {active === i ? (
                  <>
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-0 rounded-sm bg-foreground/5"
                    />
                    <Tooltip className="bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap">
                      <div className="font-medium">{d.label}</div>
                      <div className="text-muted-foreground">
                        {d.detail ?? fmt.format(d.value)}
                      </div>
                    </Tooltip>
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex gap-2 pl-8 text-[11px] text-muted-foreground" aria-hidden>
        {data.map((d, i) => (
          <span key={d.key} className="flex flex-1 justify-center whitespace-nowrap">
            {(data.length - 1 - i) % labelEvery === 0 ? (d.axisLabel ?? d.label) : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Clean 0-based ticks for small counts: 0..n with at most five steps. */
export function niceTicks(max: number): number[] {
  if (max <= 4)
    return Array.from({ length: Math.max(1, Math.ceil(max)) + 1 }, (_, i) => i);
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough)!;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: top / step + 1 }, (_, i) => i * step);
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export type LineSeries = {
  key: string;
  label: string;
  color: SeriesColor;
  values: number[];
};

/** Lines over shared x labels, with a crosshair tooltip and a legend. */
export function LineChart({
  labels,
  series,
  ariaLabel,
  height = 180,
}: {
  labels: string[];
  series: LineSeries[];
  ariaLabel: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(top);
  const scaleMax = ticks[ticks.length - 1]!;
  const padX = 8;
  const padY = 8;
  const plotW = Math.max(0, width - padX * 2);
  const plotH = height - padY * 2;
  const x = (i: number) =>
    padX + (labels.length <= 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
  const y = (v: number) => padY + plotH - (v / scaleMax) * plotH;
  const labelEvery = width > 0 && width < 420 ? 3 : 2;

  return (
    <div className="flex flex-col gap-2">
      <ul
        className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
        aria-label="Legend"
      >
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("h-0.5 w-3 rounded-full", FILL[s.color])} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <div
          className="relative w-6 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums"
          style={{ height }}
          aria-hidden
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2"
              style={{ top: y(tick) }}
            >
              {tick}
            </span>
          ))}
        </div>
        <div ref={ref} className="relative flex-1" style={{ height }}>
          {width > 0 ? (
            <svg
              role="img"
              aria-label={ariaLabel}
              width={width}
              height={height}
              className="block overflow-visible"
              onMouseLeave={() => setActive(null)}
              onMouseMove={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const px = event.clientX - box.left - padX;
                const step = labels.length <= 1 ? plotW : plotW / (labels.length - 1);
                const i = Math.round(px / Math.max(step, 1));
                setActive(Math.min(labels.length - 1, Math.max(0, i)));
              }}
            >
              {ticks.map((tick) => (
                <line
                  key={tick}
                  x1={padX}
                  x2={padX + plotW}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={tick === 0 ? "var(--chart-axis)" : "var(--chart-grid)"}
                  strokeWidth={1}
                />
              ))}
              {active !== null ? (
                <line
                  x1={x(active)}
                  x2={x(active)}
                  y1={padY}
                  y2={padY + plotH}
                  stroke="var(--chart-axis)"
                  strokeWidth={1}
                />
              ) : null}
              {series.map((s) => (
                <polyline
                  key={s.key}
                  fill="none"
                  stroke={STROKE[s.color]}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
                />
              ))}
              {series.map((s) =>
                s.values.map((v, i) =>
                  v > 0 || active === i ? (
                    <circle
                      key={`${s.key}-${i}`}
                      cx={x(i)}
                      cy={y(v)}
                      r={4}
                      fill={STROKE[s.color]}
                      stroke="var(--card)"
                      strokeWidth={2}
                    />
                  ) : null,
                ),
              )}
            </svg>
          ) : null}
          {active !== null && width > 0 ? (
            <Tooltip
              className={cn(
                "top-0",
                x(active) > width / 2 ? "-translate-x-[calc(100%+8px)]" : "translate-x-2",
              )}
              style={{ left: x(active) }}
            >
              <div className="font-medium">{labels[active]}</div>
              {series.map((s) => (
                <div key={s.key} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <span
                      aria-hidden
                      className={cn("size-2 rounded-full", FILL[s.color])}
                    />
                    {s.label}
                  </span>
                  <span className="font-medium tabular-nums">
                    {fmt.format(s.values[active] ?? 0)}
                  </span>
                </div>
              ))}
            </Tooltip>
          ) : null}
        </div>
      </div>
      <div className="flex gap-2 pl-8 text-[11px] text-muted-foreground" aria-hidden>
        <div className="relative h-4 flex-1">
          {labels.map((label, i) =>
            i % labelEvery === (labels.length - 1) % labelEvery ? (
              <span
                key={label}
                className="absolute -translate-x-1/2 whitespace-nowrap"
                style={{ left: x(i) }}
              >
                {label}
              </span>
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}

export type Segment = { key: string; label: string; value: number; className: string };

/** One 100% bar split into parts, with a legend that carries the numbers. */
export function SegmentedBar({
  segments,
  ariaLabel,
}: {
  segments: Segment[];
  ariaLabel: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  return (
    <div className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={ariaLabel}
        className="relative flex h-2.5 w-full gap-[2px]"
      >
        {total === 0 ? (
          <div className="h-full w-full rounded-sm bg-muted/60" />
        ) : (
          segments
            .filter((s) => s.value > 0)
            .map((s, i, shown) => (
              <div
                key={s.key}
                className={cn(
                  "relative h-full",
                  s.className,
                  i === 0 && "rounded-l-[4px]",
                  i === shown.length - 1 && "rounded-r-[4px]",
                )}
                style={{ width: `${(s.value / total) * 100}%` }}
                onMouseEnter={() => setActive(s.key)}
                onMouseLeave={() => setActive(null)}
              >
                {active === s.key ? (
                  <Tooltip className="bottom-full left-0 mb-1 whitespace-nowrap">
                    <span className="font-medium">{s.label}</span>{" "}
                    <span className="text-muted-foreground">
                      {fmt.format(s.value)} of {fmt.format(total)}
                    </span>
                  </Tooltip>
                ) : null}
              </div>
            ))
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {segments.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-[2px]", s.className)} />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="font-medium tabular-nums">{fmt.format(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
