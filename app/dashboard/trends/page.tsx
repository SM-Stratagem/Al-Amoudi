"use client";
import {
  ErrorState, Card, ChartCard, EmptyState, FilterBar, RequirePermission, SelectField, StoreKindFilter, SxAreaChart, SxBarChart,
  SxLineChart, Tabs, chartSummary, tableFromSeries,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";

export default function TrendsPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "metric", "by", "from", "to", "stores"]);
  return (
    <PageShell
      title="Trends"
      section="Insights"
      subtitle="Pick a measure, split it, and look at it over time."
      explain={
        <>
          Every chart here leaves a gap where a month has no data rather than joining the line
          through it, because a missing month is not a zero. Each one also has a
          <strong> Show as table</strong> toggle and a written summary, so nothing depends on
          being able to see colour.
        </>
      }
      filters={`${values.metric}|${values.by}|${values.stores}`}
    >
      <FilterBar>
        <StoreKindFilter value={values.stores} onChange={(v) => set({ stores: v })} />
      </FilterBar>
      <Tabs ariaLabel="Trend views" tabs={[
        { key: "explore", label: "Explore" },
        { key: "gallery", label: "Gallery" },
      ]}>
        {(tab) => tab === "gallery" ? <Gallery stores={values.stores} /> : <Explore values={values} set={set} />}
      </Tabs>
    </PageShell>
  );
}

function Explore({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency } = useAccess();
  const { data: options } = useSx<{
    measures: ReadonlyArray<{ key: string; label: string }>;
    splits: ReadonlyArray<{ key: string; label: string }>;
    months: string[];
  }>("trends/options");
  const metric = values.metric || "units";
  const by = values.by || "none";
  const { data, loading, error, refresh } = useSx<{
    measure: string; measureLabel: string; split: string; splitLabel: string;
    from: string; to: string; keys: string[];
    rows: Array<Record<string, string | number | null>>;
    total: number; empty: string | null; hasData: boolean; asOf: string;
  }>("trends/explore", { metric, by, from: values.from, to: values.to, stores: values.stores });

  const isMoney = metric === "value";
  const fmt = (v: number | null) => (v === null ? "—" : isMoney ? formatMoney(v, currency, { compact: true }) : formatNumber(v));
  const series = (data?.keys ?? []).map((k, i) => ({ key: k, label: k, slot: i }));

  return (
    <>
      <div className="sx-card mb-4 grid gap-2 p-3 md:grid-cols-4">
        <SelectField label="Measure" value={metric} onChange={(e) => set({ metric: e.target.value })}
          options={(options?.measures ?? []).map((m) => ({ value: m.key, label: m.label }))} />
        <SelectField label="Split it by" value={by} onChange={(e) => set({ by: e.target.value })}
          options={(options?.splits ?? []).map((s) => ({ value: s.key, label: s.label }))} />
        <SelectField label="From" value={values.from} onChange={(e) => set({ from: e.target.value })}
          placeholder="13 months ago"
          options={(options?.months ?? []).map((m) => ({ value: m, label: formatMonth(m, { long: true }) }))} />
        <SelectField label="To" value={values.to} onChange={(e) => set({ to: e.target.value })}
          placeholder="Last month"
          options={(options?.months ?? []).map((m) => ({ value: m, label: formatMonth(m, { long: true }) }))} />
      </div>

      <ChartCard
        title={data?.measureLabel ?? "Measure"}
        subtitle={by === "none" ? "Everything together" : `Split by ${data?.splitLabel?.toLowerCase()}`}
        asOf={data?.asOf} source="erp" loading={loading} error={error} onRetry={refresh} height={340}
        legend={series.length >= 2 ? series : undefined}
        summary={chartSummary(data?.rows ?? [], "month", series, { noun: data?.measureLabel, format: fmt })}
        table={tableFromSeries(data?.rows ?? [], "month", series,
          { xHeader: "Month", xFormat: (m) => formatMonth(m), format: fmt })}
        empty={data && !data.hasData ? { reason: "nodata" }
          : data?.empty ? { title: "Nothing to show", description: data.empty } : undefined}
      >
        {series.length > 1
          ? <SxLineChart data={(data?.rows ?? []) as unknown as Array<Record<string, unknown>>}
              xKey="month" xFormat={(m) => formatMonth(m)} series={series} format={fmt} height={340} />
          : <SxAreaChart data={(data?.rows ?? []) as unknown as Array<Record<string, unknown>>}
              xKey="month" xFormat={(m) => formatMonth(m)} series={series} format={fmt} height={340} />}
      </ChartCard>
    </>
  );
}

function Gallery({ stores }: { stores: string }) {
  const { currency } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    sets: Array<{ key: string; title: string; subtitle: string; rows: unknown }>;
    months: string[]; asOf: string; hasData: boolean;
  }>("trends/gallery", { stores });

  const render = (set: { key: string; title: string; subtitle: string; rows: unknown }) => {
    const rows = Array.isArray(set.rows)
      ? (set.rows as Array<Record<string, unknown>>)
      : ((set.rows as { rows: Array<Record<string, unknown>>; keys: string[] })?.rows ?? []);
    const keys = Array.isArray(set.rows)
      ? Object.keys(rows[0] ?? {}).filter((k) => k !== "month")
      : ((set.rows as { keys: string[] })?.keys ?? []);
    const series = keys.map((k, i) => ({ key: k, label: k === "value" ? "Sales value" : k === "units" ? "Units" : k, slot: i }));
    const isMoney = keys.includes("value");
    const fmt = (v: number | null) => (v === null ? "—" : isMoney && keys.length === 1
      ? formatMoney(v, currency, { compact: true }) : formatNumber(v));

    return (
      <ChartCard key={set.key} title={set.title} subtitle={set.subtitle}
        asOf={data?.asOf} source="erp" loading={loading} height={240}
        legend={series.length >= 2 ? series : undefined}
        legendKind={set.key === "received-vs-sold" || set.key === "returns" ? "swatch" : "line"}
        summary={chartSummary(rows, "month", series, { noun: set.title, format: fmt })}
        table={tableFromSeries(rows, "month", series, { xHeader: "Month", xFormat: (m) => formatMonth(m), format: fmt })}
        empty={data && !data.hasData ? { reason: "nodata" }
          : rows.length === 0 ? { title: "Nothing recorded in the last thirteen months" } : undefined}>
        {set.key === "received-vs-sold" || set.key === "returns" || set.key === "lost-sales"
          ? <SxBarChart data={rows} xKey="month" xFormat={(m) => formatMonth(m)} series={series} height={240} format={fmt} />
          : <SxLineChart data={rows} xKey="month" xFormat={(m) => formatMonth(m)} series={series} height={240} format={fmt} />}
      </ChartCard>
    );
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {(data?.sets ?? []).map(render)}
      {error && !data && <Card><ErrorState message={error} onRetry={refresh} /></Card>}
      {!loading && !error && (data?.sets ?? []).length === 0 && (
        <Card><EmptyState reason="nodata" /></Card>
      )}
    </div>
  );
}
