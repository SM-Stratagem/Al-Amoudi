"use client";
/* The board.
 *
 * Every other page answers a question you brought. This one tells you what
 * it found. Each card carries its own figure, the picture behind it, the
 * sentence that explains it and the page that fixes it. */
import * as React from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, Boxes, Coins,
  ShieldAlert, Users, UserRound,
} from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, EmptyState, Money, Num, Pct,
  RequirePermission, Segmented, Skeleton, SxBarChart, SxLineChart, cx,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";

type Tone = "good" | "warn" | "bad" | "neutral";

interface Bar { label: string; value: number | null; note?: string | null; href?: string | null }

interface Insight {
  key: string;
  theme: "money" | "stock" | "customers" | "people" | "risk";
  title: string;
  value: number | null;
  unit: "money" | "count" | "%" | "days" | "units";
  previous?: number | null;
  tone: Tone;
  detail: string;
  action: string | null;
  href: string | null;
  series?: Array<{ x: string; y: number | null }>;
  seriesLabel?: string;
  bars?: Bar[];
  barsLabel?: string;
  reason?: string | null;
}

const THEMES: Array<{ key: string; label: string; icon: React.ElementType }> = [
  { key: "", label: "Everything", icon: ArrowRight },
  { key: "money", label: "Money", icon: Coins },
  { key: "stock", label: "Stock", icon: Boxes },
  { key: "customers", label: "Customers", icon: Users },
  { key: "people", label: "People", icon: UserRound },
  { key: "risk", label: "Risk", icon: ShieldAlert },
];

const TONE_RING: Record<Tone, string> = {
  good: "border-good/45",
  warn: "border-warn/55",
  bad: "border-bad/55",
  neutral: "border-line",
};

const TONE_TEXT: Record<Tone, string> = {
  good: "text-good-ink",
  warn: "text-warn-ink",
  bad: "text-bad-ink",
  neutral: "text-muted",
};

export default function InsightsPage() {
  return <RequirePermission perm="dashboard.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["theme"]);
  const theme = values.theme || "";
  const { data, loading, error, refresh } = useSx<{
    asOf: string | null; month: string; themes: string[]; insights: Insight[]; note: string; hasData?: boolean;
  }>("insights/board", { theme });

  const rows = data?.insights ?? [];
  const headline = rows.filter((r) => ["sales_momentum", "margin_trend", "fill_rate", "lost_sales", "dead_stock", "stock_cover"].includes(r.key));
  const bad = rows.filter((r) => r.tone === "bad").length;

  return (
    <PageShell
      title="Insights"
      section="Insights"
      subtitle="What the numbers are saying this month, and what to do about it."
      explain={
        <>
          Read from the same tables every other page uses — nothing here is estimated or
          invented. An insight whose inputs are missing shows <strong>no number and says
          why</strong>, because a zero and &ldquo;we do not know&rdquo; are opposite
          answers. Each card ends with the page that acts on it.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="computed" /> : undefined}
      filters={theme}
      noInsights
      actions={<Button size="sm" onClick={() => refresh()}>Re-read</Button>}
    >
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-center">
        <Segmented
          ariaLabel="Which insights to show"
          value={theme}
          onChange={(v) => set({ theme: v })}
          options={THEMES.map((t) => ({ value: t.key, label: t.label, icon: t.icon }))}
        />
        <p className="text-[12px] text-muted md:ml-auto">
          {loading ? "Reading…" : data?.hasData === false ? "No data yet" : `${rows.length} insights · ${bad} need attention`}
        </p>
      </div>

      {/* the six figures the owner reads first */}
      {!theme && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {loading && headline.length === 0
            ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[6.5rem] rounded-xl" />)
            : headline.map((i) => <Headline key={i.key} insight={i} currency={currency} />)}
        </div>
      )}

      {error && (
        <Card><EmptyState icon={AlertTriangle} title="The board could not be read"
          description={typeof error === "string" ? error : error.message} /></Card>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        {loading && rows.length === 0
          ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[22rem] rounded-xl" />)
          : rows.map((i) => <InsightCard key={i.key} insight={i} currency={currency} />)}
      </div>

      {!loading && rows.length === 0 && !error && (
        <Card>{data?.hasData === false
          ? <EmptyState reason="nodata" />
          : <EmptyState title="Nothing to report"
              description="No insight in this theme has enough data behind it yet." />}</Card>
      )}

      <p className="mt-4 text-[12px] text-muted">{data?.note}</p>
    </PageShell>
  );
}

/* --------------------------------------------------------------- headline */

function Headline({ insight, currency }: { insight: Insight; currency: string }) {
  const delta = insight.previous !== null && insight.previous !== undefined && insight.previous !== 0 && insight.value !== null
    ? ((insight.value - insight.previous) / Math.abs(insight.previous)) * 100
    : null;
  return (
    <div className={cx("sx-card border p-4", TONE_RING[insight.tone])}>
      <p className="text-[12px] font-semibold uppercase tracking-wide text-muted">{insight.title}</p>
      <p className="mt-1 flex items-baseline gap-2">
        <span className="sx-tabular text-[26px] font-semibold leading-none">
          <Figure insight={insight} currency={currency} />
        </span>
        {delta !== null && (
          <span className={cx("flex items-center gap-0.5 text-[12px] font-semibold",
            delta >= 0 ? "text-good-ink" : "text-bad-ink")}>
            {delta >= 0 ? <ArrowUpRight size={13} strokeWidth={2.4} /> : <ArrowDownRight size={13} strokeWidth={2.4} />}
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
      </p>
      <p className="mt-2 line-clamp-3 text-[12.5px] leading-snug text-muted">{insight.detail}</p>
    </div>
  );
}

function Figure({ insight, currency }: { insight: Insight; currency: string }) {
  if (insight.value === null) return <span className="text-[16px] text-muted">Not known</span>;
  if (insight.unit === "money") return <Money value={insight.value} currency={currency} compact />;
  if (insight.unit === "%") return <Pct value={insight.value} alreadyPercent decimals={1} />;
  if (insight.unit === "days") return <>{formatNumber(insight.value)}<span className="ml-1 text-[13px] font-normal text-muted">months</span></>;
  if (insight.unit === "units") return <>{formatNumber(insight.value)}<span className="ml-1 text-[13px] font-normal text-muted">units</span></>;
  return <Num value={insight.value} />;
}

/* ------------------------------------------------------------------ card */

function InsightCard({ insight, currency }: { insight: Insight; currency: string }) {
  const fmt = (v: number | null) => {
    if (v === null) return "—";
    if (insight.unit === "money") return v.toLocaleString("en-GB", { style: "currency", currency, maximumFractionDigits: 0, notation: Math.abs(v) >= 10_000 ? "compact" : "standard" });
    if (insight.unit === "%") return `${v.toFixed(1)}%`;
    return formatNumber(v);
  };

  const hasSeries = (insight.series ?? []).some((p) => p.y !== null);
  const hasBars = (insight.bars ?? []).some((b) => b.value !== null);
  const href = safeHref(insight.href ?? "");

  return (
    <ChartCard
      className={cx("border", TONE_RING[insight.tone])}
      title={
        <span className="flex items-center gap-2">
          {insight.title}
          {insight.tone !== "neutral" && (
            <span className={cx("rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide",
              insight.tone === "good" ? "bg-good-soft text-good-ink"
                : insight.tone === "warn" ? "bg-warn-soft text-warn-ink" : "bg-bad-soft text-bad-ink")}>
              {insight.tone === "good" ? "healthy" : insight.tone === "warn" ? "watch" : "act"}
            </span>
          )}
        </span>
      }
      subtitle={hasSeries && (insight.seriesLabel ?? "").toLowerCase().includes("month")
        ? `${insight.seriesLabel} \u00B7 the last point is the month so far`
        : insight.seriesLabel ?? insight.barsLabel}
      height={200}
      actions={href ? <Button size="sm" variant="ghost" href={href}>{insight.action ?? "Open"}</Button> : undefined}
      summary={insight.detail}
    >
      <p className="mb-2 flex items-baseline gap-2">
        <span className={cx("sx-tabular text-[22px] font-semibold leading-none", TONE_TEXT[insight.tone])}>
          <Figure insight={insight} currency={currency} />
        </span>
      </p>
      <p className="mb-3 text-[13px] leading-snug text-muted">{insight.detail}</p>

      {insight.value === null && insight.reason && (
        <p className="rounded-lg bg-cream px-3 py-2 text-[12px] text-muted">{insight.reason}</p>
      )}

      {hasSeries && (
        <SxLineChart
          height={180}
          data={(insight.series ?? []).map((p) => ({ x: p.x, y: p.y }))}
          xKey="x"
          series={[{ key: "y", label: insight.seriesLabel ?? insight.title, slot: 0 }]}
          format={fmt}
        />
      )}

      {!hasSeries && hasBars && insight.unit !== "money" && (insight.bars ?? []).length <= 6 && (
        <SxBarChart
          height={180}
          data={(insight.bars ?? []).map((b) => ({ x: b.label, y: b.value }))}
          xKey="x"
          series={[{ key: "y", label: insight.barsLabel ?? insight.title, slot: 1 }]}
          format={fmt}
        />
      )}

      {!hasSeries && hasBars && (insight.unit === "money" || (insight.bars ?? []).length > 6) && (
        <RankedBars bars={insight.bars ?? []} fmt={fmt} />
      )}
    </ChartCard>
  );
}

/** A ranked list reads better than a bar chart once names get long or the
 *  values run both ways. Negative values draw left of the baseline. */
function RankedBars({ bars, fmt }: { bars: Bar[]; fmt: (v: number | null) => string }) {
  const vals = bars.map((b) => b.value ?? 0);
  const max = Math.max(...vals.map(Math.abs), 1);
  const anyNegative = vals.some((v) => v < 0);

  return (
    <ul className="flex flex-col gap-1.5">
      {bars.map((b, i) => {
        const v = b.value ?? 0;
        const w = (Math.abs(v) / max) * (anyNegative ? 50 : 100);
        const href = safeHref(b.href ?? "");
        const inner = (
          <>
            <span className="relative z-10 flex min-w-0 items-baseline gap-2">
              <span className="truncate text-[12.5px] font-medium">{b.label}</span>
              {b.note && <span className="shrink-0 truncate text-[11px] text-muted">{b.note}</span>}
            </span>
            <span className={cx("relative z-10 shrink-0 sx-tabular text-[12.5px] font-semibold",
              v < 0 ? "text-bad-ink" : "")}>{fmt(b.value)}</span>
          </>
        );
        return (
          <li key={`${b.label}-${i}`} className="relative overflow-hidden rounded-lg border border-line">
            <span aria-hidden="true"
              className={cx("absolute inset-y-0 block", v < 0 ? "bg-bad-soft" : "bg-brand-soft")}
              style={anyNegative
                ? { left: v < 0 ? `${50 - w}%` : "50%", width: `${w}%` }
                : { left: 0, width: `${w}%` }} />
            {anyNegative && <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />}
            {href ? (
              <a href={href} className="sx-focus relative flex min-h-[34px] items-center justify-between gap-2 px-2.5 py-1.5 hover:underline">{inner}</a>
            ) : (
              <span className="relative flex min-h-[34px] items-center justify-between gap-2 px-2.5 py-1.5">{inner}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
