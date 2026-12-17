"use client";
import * as React from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { Table2, ChartLine } from "lucide-react";
import { cx, Card, AsOfChip } from "./primitives";
import { Button } from "./controls";
import { EmptyState, ErrorState, Skeleton, type EmptyReason } from "./states";
import { DataTable, type Column } from "./table";
import {
  AXIS_PROPS, CHART_MARGIN, GRID_PROPS, seriesColor, seriesDash, seriesLabel,
} from "@/lib/sx/constants";
import { DASH, formatNumber } from "@/lib/sx/format";
import type { SxError } from "@/lib/sx/api";

export interface SeriesDef {
  key: string;
  label: string;
  /** Omit and the slot comes from the fixed palette by position. */
  color?: string;
  dash?: string;
  /** Pin an entity to a palette slot so it keeps its colour across pages. */
  slot?: number;
}

export type ValueFormat = (v: number | null) => string;

/* ----- one tick format per axis: once it can reach 10,000, all are compact */
export function axisFormatter(values: number[]): (v: number) => string {
  const max = values.length ? Math.max(...values.map((v) => Math.abs(v))) : 0;
  if (max >= 10_000) {
    return (v: number) => v.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
  }
  return (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: max < 10 ? 1 : 0 });
}

/* ===========================================================  ChartFrame  */

export function ChartFrame({ height = 280, children }:
  { height?: number; children: React.ReactElement }) {
  return (
    <div style={{ width: "100%", height }}>
      <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
    </div>
  );
}

/* ============================================================  SxTooltip  */

export function SxTooltip({ format }: { format?: ValueFormat }) {
  return (
    <Tooltip
      cursor={{ stroke: "var(--line-strong)", strokeWidth: 1, strokeDasharray: "3 3" }}
      wrapperStyle={{ outline: "none" }}
      content={({ active, payload, label }) => {
        if (!active || !payload?.length) return null;
        return (
          <div className="sx-card px-3 py-2 text-[12px] shadow-pop">
            <p className="mb-1 font-semibold">{String(label)}</p>
            <ul className="flex flex-col gap-0.5">
              {payload.map((p, i) => (
                <li key={`${p.dataKey}-${i}`} className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: String(p.color ?? p.stroke ?? p.fill) }} />
                  <span className="text-muted">{p.name}</span>
                  <span className="sx-tabular ml-auto font-semibold">
                    {p.value === null || p.value === undefined
                      ? DASH
                      : format ? format(Number(p.value)) : formatNumber(Number(p.value))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      }}
    />
  );
}

/* =============================================================  Legend    */

export function ChartLegend({ series, kind = "line" }:
  { series: SeriesDef[]; kind?: "line" | "swatch" }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {series.map((s, i) => {
        const slot = s.slot ?? i;
        const colour = s.color ?? seriesColor(slot);
        const dash = s.dash ?? seriesDash(slot);
        return (
          <li key={s.key} className="flex items-center gap-1.5 text-[12px]">
            {kind === "line" ? (
              <svg width="18" height="8" aria-hidden="true" className="shrink-0">
                <line x1="0" y1="4" x2="18" y2="4" stroke={colour} strokeWidth="2"
                  strokeDasharray={dash || undefined} strokeLinecap="round" />
              </svg>
            ) : (
              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colour }} />
            )}
            <span className="text-muted">{s.label}</span>
            <span className="sx-sr">{`, shown in ${seriesLabel(slot)}${dash ? ", dashed" : ""}`}</span>
          </li>
        );
      })}
    </ul>
  );
}

/* ============================================================  ChartCard  */

export interface ChartCardProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  asOf?: string | number | null;
  source?: string | null;
  actions?: React.ReactNode;
  legend?: SeriesDef[];
  legendKind?: "line" | "swatch";
  /** Show-as-table data; build it with tableFromSeries(). */
  table?: { columns: Array<Column<Record<string, unknown>>>; rows: Array<Record<string, unknown>>; caption: string };
  /** One sentence for screen readers. */
  summary?: string;
  loading?: boolean;
  refreshing?: boolean;
  error?: SxError | string | null;
  onRetry?: () => void;
  /* reason "nodata" gives the shared "No data yet" copy when no title is set */
  empty?: { title?: string; description?: string; reason?: EmptyReason };
  height?: number;
  className?: string;
  children?: React.ReactNode;
}

export function ChartCard({
  title, subtitle, asOf, source, actions, legend, legendKind = "line", table, summary,
  loading, refreshing, error, onRetry, empty, height = 280, className, children,
}: ChartCardProps) {
  const [asTable, setAsTable] = React.useState(false);
  const showLegend = legend && legend.length >= 2;

  const body = () => {
    if (error) return <ErrorState message={error} onRetry={onRetry} compact />;
    if (loading) return <Skeleton className="w-full rounded-lg" style={{ height }} />;
    if (empty) return <EmptyState reason={empty.reason} title={empty.title} description={empty.description} compact />;
    if (asTable && table) {
      return (
        <DataTable
          caption={table.caption}
          columns={table.columns}
          rows={table.rows}
          rowKey={(r) => String(r.__key ?? JSON.stringify(r))}
          pageSize={12}
          maxHeight={`${height}px`}
          className="border-0 shadow-none"
        />
      );
    }
    return children;
  };

  return (
    <Card
      className={cx("min-w-0", className)}
      refreshing={refreshing}
      title={title}
      subtitle={subtitle}
      meta={(asOf !== undefined || source) ? <AsOfChip asOf={asOf} source={source} /> : undefined}
      actions={
        (actions || table) ? (
          <>
            {actions}
            {table && (
              <Button size="sm" variant="ghost" icon={asTable ? ChartLine : Table2}
                onClick={() => setAsTable((v) => !v)}
                aria-pressed={asTable}>
                {asTable ? "Show as chart" : "Show as table"}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {/* the chart sits at the bottom so two cards side by side share a baseline */}
      <div className="flex h-full flex-col">
        {showLegend && !asTable && <div className="mb-3"><ChartLegend series={legend!} kind={legendKind} /></div>}
        {summary && <p className="sx-sr">{summary}</p>}
        <div className="mt-auto min-w-0">{body()}</div>
      </div>
    </Card>
  );
}

/* ============================================================  the charts */

interface BaseChartProps {
  data: Array<Record<string, unknown>>;
  xKey: string;
  series: SeriesDef[];
  format?: ValueFormat;
  xFormat?: (v: string) => string;
  stacked?: boolean;
  height?: number;
  yWidth?: number;
}

function numbersIn(data: Array<Record<string, unknown>>, series: SeriesDef[]): number[] {
  const out: number[] = [];
  for (const row of data) for (const s of series) {
    const v = row[s.key];
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  }
  return out;
}

export interface SxLineChartProps extends BaseChartProps {
  /** A line to read the series against, such as a target. Drawn dashed and labelled. */
  reference?: { y: number; label: string };
  /** Fit the y-axis to the figures (and the reference) instead of starting at zero. */
  fitY?: boolean;
}

export function SxLineChart({
  data, xKey, series, format, xFormat, height = 280, yWidth = 46, reference, fitY,
}: SxLineChartProps) {
  const values = numbersIn(data, series);
  const tick = axisFormatter(values);
  /* A fitted axis keeps some headroom either side, so a series that moves a
     few points is not drawn as a flat line along the top of a 0–100 frame. */
  let domain: [number, number] | undefined;
  if (fitY && values.length > 0) {
    const all = reference ? [...values, reference.y] : values;
    const lo = Math.min(...all), hi = Math.max(...all);
    const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.02, 1);
    domain = [Math.floor(lo - pad), Math.ceil(hi + pad)];
  }
  return (
    <ChartFrame height={height}>
      <LineChart data={data} margin={CHART_MARGIN}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey={xKey} {...AXIS_PROPS} tickFormatter={xFormat} minTickGap={16} />
        <YAxis {...AXIS_PROPS} width={yWidth} tickFormatter={tick} domain={domain} allowDataOverflow={false} />
        <SxTooltip format={format} />
        {reference && (
          <ReferenceLine y={reference.y} stroke="var(--muted)" strokeDasharray="4 4"
            label={{ value: reference.label, position: "insideTopRight", fontSize: 11, fill: "var(--muted)" }}
            ifOverflow="extendDomain" />
        )}
        {series.map((s, i) => {
          const slot = s.slot ?? i;
          return (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={s.color ?? seriesColor(slot)}
              strokeWidth={2}
              strokeDasharray={(s.dash ?? seriesDash(slot)) || undefined}
              dot={false}
              activeDot={{ r: 3.5 }}
              /* null points leave gaps — never connect through missing data */
              connectNulls={false}
              isAnimationActive={false}
            />
          );
        })}
      </LineChart>
    </ChartFrame>
  );
}

export function SxBarChart({
  data, xKey, series, format, xFormat, stacked, height = 280, yWidth = 46,
}: BaseChartProps) {
  const tick = axisFormatter(numbersIn(data, series));
  return (
    <ChartFrame height={height}>
      <BarChart data={data} margin={CHART_MARGIN}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey={xKey} {...AXIS_PROPS} tickFormatter={xFormat} minTickGap={8} />
        <YAxis {...AXIS_PROPS} width={yWidth} tickFormatter={tick} />
        <SxTooltip format={format} />
        {series.map((s, i) => {
          const slot = s.slot ?? i;
          return (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId={stacked ? "a" : undefined}
              fill={s.color ?? seriesColor(slot)}
              radius={stacked ? 0 : [3, 3, 0, 0]}
              isAnimationActive={false}
              maxBarSize={44}
            />
          );
        })}
      </BarChart>
    </ChartFrame>
  );
}

export function SxAreaChart({
  data, xKey, series, format, xFormat, stacked, height = 280, yWidth = 46,
}: BaseChartProps) {
  const tick = axisFormatter(numbersIn(data, series));
  return (
    <ChartFrame height={height}>
      <AreaChart data={data} margin={CHART_MARGIN}>
        <defs>
          {series.map((s, i) => {
            const colour = s.color ?? seriesColor(s.slot ?? i);
            return (
              <linearGradient key={s.key} id={`sx-fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colour} stopOpacity={0.26} />
                <stop offset="100%" stopColor={colour} stopOpacity={0.02} />
              </linearGradient>
            );
          })}
        </defs>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey={xKey} {...AXIS_PROPS} tickFormatter={xFormat} minTickGap={16} />
        <YAxis {...AXIS_PROPS} width={yWidth} tickFormatter={tick} />
        <SxTooltip format={format} />
        {series.map((s, i) => {
          const slot = s.slot ?? i;
          const colour = s.color ?? seriesColor(slot);
          return (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stackId={stacked ? "a" : undefined}
              stroke={colour}
              strokeWidth={2}
              strokeDasharray={(s.dash ?? seriesDash(slot)) || undefined}
              fill={`url(#sx-fill-${s.key})`}
              connectNulls={false}
              isAnimationActive={false}
            />
          );
        })}
      </AreaChart>
    </ChartFrame>
  );
}

export function SxDonut({
  data, height = 220, format,
}: {
  data: Array<{ name: string; value: number | null; slot?: number; color?: string }>;
  height?: number;
  format?: ValueFormat;
}) {
  const real = data.filter((d) => d.value !== null && Number.isFinite(d.value));
  if (real.length === 0) return <EmptyState title="Needs data" description="Nothing to show for this yet." compact />;
  return (
    <ChartFrame height={height}>
      <PieChart>
        <Pie data={real} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="86%"
          paddingAngle={1.5} isAnimationActive={false} stroke="var(--surface)" strokeWidth={2}>
          {real.map((d, i) => (
            <Cell key={d.name} fill={d.color ?? seriesColor(d.slot ?? i)} />
          ))}
        </Pie>
        <SxTooltip format={format} />
      </PieChart>
    </ChartFrame>
  );
}

/* =======================================================  tableFromSeries */

/** Builds the "Show as table" view from the same data the chart drew. */
export function tableFromSeries(
  data: Array<Record<string, unknown>>,
  xKey: string,
  series: SeriesDef[],
  opts?: { xHeader?: string; format?: ValueFormat; xFormat?: (v: string) => string; caption?: string },
): NonNullable<ChartCardProps["table"]> {
  const fmt = opts?.format ?? ((v: number | null) => (v === null ? DASH : formatNumber(v)));
  const columns: Array<Column<Record<string, unknown>>> = [
    {
      key: xKey,
      header: opts?.xHeader ?? "Period",
      priority: 0,
      sortable: true,
      sortValue: (r) => String(r[xKey] ?? ""),
      render: (r) => (opts?.xFormat ? opts.xFormat(String(r[xKey])) : String(r[xKey] ?? DASH)),
    },
    ...series.map((s, i) => ({
      key: s.key,
      header: s.label,
      priority: i + 1,
      numeric: true,
      sortable: true,
      sortValue: (r: Record<string, unknown>) => (typeof r[s.key] === "number" ? (r[s.key] as number) : null),
      render: (r: Record<string, unknown>) => {
        const v = r[s.key];
        return typeof v === "number" && Number.isFinite(v)
          ? fmt(v)
          : <span className="text-muted" title="No data yet">{DASH}</span>;
      },
    })),
  ];
  const rows = data.map((r, i) => ({ ...r, __key: `${r[xKey] ?? i}` }));
  return { columns, rows, caption: opts?.caption ?? "Chart data" };
}

/** A plain-words sentence for screen readers, generated from the data. */
export function chartSummary(
  data: Array<Record<string, unknown>>,
  xKey: string,
  series: SeriesDef[],
  opts?: { noun?: string; format?: ValueFormat },
): string {
  if (data.length === 0) return "No data to show.";
  const fmt = opts?.format ?? ((v: number | null) => (v === null ? "no data" : formatNumber(v)));
  const parts = series.map((s) => {
    const vals = data.map((d) => (typeof d[s.key] === "number" ? (d[s.key] as number) : null));
    const real = vals.filter((v): v is number => v !== null);
    if (real.length < 2) return `${s.label}: not enough history to compare.`;
    const first = real[0], last = real[real.length - 1];
    const dir = last > first ? "rose" : last < first ? "fell" : "held steady";
    const pct = first === 0 ? null : Math.abs(((last - first) / first) * 100);
    return `${s.label} ${dir}${pct === null ? "" : ` ${pct.toFixed(0)}%`} from ${fmt(first)} to ${fmt(last)}.`;
  });
  /* The span has to be the months that carry a figure, not the width of the
     axis. A company whose feed stops in October, plotted on a thirteen-month
     axis, was read out as "sales over 2025-12 to 2026-12 ... to AED 12.7k" —
     and 12.7k is October's, not December's. */
  const carries = (d: Record<string, unknown>) => series.some((s) => typeof d[s.key] === "number");
  const live = data.filter(carries);
  const ends = live.length > 0 ? live : data;
  const span = `${String(ends[0][xKey])} to ${String(ends[ends.length - 1][xKey])}`;
  return `${opts?.noun ?? "Chart"} over ${span}. ${parts.join(" ")}`;
}
