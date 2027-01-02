"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { Button, DataTable, Money, Num, Pct, RequirePermission, Segmented, Stat, cx, type Column } from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { NO_PERIOD, PeriodPicker, periodParams, type Period } from "@/components/dashboard/PeriodPicker";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { sxUrl } from "@/lib/sx/api";
import { useParams } from "@/lib/sx/page";
import { formatDate } from "@/lib/sx/format";

interface Row { key: string; name: string; sales: number; share: number | null; units: number; lines: number; previous: number | null; change: number | null; cost?: number | null; margin?: number | null; marginPct?: number | null }
interface Data {
  by: string; label: string; dimensions: Array<{ key: string; label: string }>;
  from: string; to: string; prevFrom: string; prevTo: string;
  rows: Row[]; total: number; totals: { sales: number; margin?: number | null; marginPct?: number | null; previous: number }; canCost: boolean;
}

export default function MarginPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["by"]);
  const [when, setWhen] = React.useState<Period>(NO_PERIOD);
  const by = values.by || "brand";
  const params = { by, ...periodParams(when) };
  const { data, loading, refreshing, error, refresh } = useSx<Data>("sales/breakdown", params);
  const change = data && data.totals.previous ? (data.totals.sales - data.totals.previous) / Math.abs(data.totals.previous) : null;

  const columns: Array<Column<Row>> = [
    { key: "name", header: data?.label ?? "Name", priority: 0, sortable: true, sortValue: (r) => r.name, render: (r) => <span className="block">
      <span className="font-medium">{r.name}</span>
      {r.key && r.key !== r.name && <span className="block text-[12px] text-muted">{r.key}</span>}</span> },
    { key: "sales", header: "Sales", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.sales, render: (r) => <Money value={r.sales} currency={currency} className="whitespace-nowrap" /> },
    { key: "share", header: "Share", priority: 3, numeric: true, render: (r) => <Pct value={r.share} decimals={1} /> },
    { key: "change", header: "vs the period before", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.change ?? -Infinity,
      render: (r) => <span title={r.previous === null ? "Nothing in the period before" : undefined}>
        <Pct value={r.change} signed decimals={1} className={cx("font-semibold", r.change !== null && (r.change >= 0 ? "text-good-ink" : "text-bad-ink"))} /></span> },
    ...(data?.canCost ? [
      { key: "margin", header: "Margin", priority: 1, numeric: true, sortable: true, sortValue: (r: Row) => r.margin ?? -Infinity, render: (r: Row) => <Money value={r.margin} currency={currency} className="whitespace-nowrap" /> },
      { key: "marginPct", header: "Margin %", priority: 1, numeric: true, sortable: true, sortValue: (r: Row) => r.marginPct ?? -Infinity, render: (r: Row) => <Pct value={r.marginPct} decimals={1} /> },
    ] as Array<Column<Row>> : []),
    { key: "units", header: "Units", priority: 4, numeric: true, render: (r) => <Num value={r.units} /> },
    { key: "lines", header: "Lines", priority: 5, numeric: true, render: (r) => <Num value={r.lines} /> },
  ];

  return (
    <PageShell
      title="Sales and margin"
      section="Sales"
      subtitle={data ? `${formatDate(data.from)} to ${formatDate(data.to)}, against ${formatDate(data.prevFrom)} to ${formatDate(data.prevTo)}` : "Where the sales and the margin come from."}
      explain={
        <>
          Sales for any period, split by brand, part group, part, customer, salesman or shop, each set beside the
          same number of days just before. <strong>Margin</strong> is sales less cost, over the lines that carry a
          cost; a row with no cost on any line shows none rather than a wrong one.
        </>
      }
      actions={can("export") ? <Button size="sm" icon={Download} href={sxUrl("sales/breakdown", { ...params, format: "csv" })}>Download</Button> : undefined}
    >
      <div className="sx-card mb-4 flex flex-col gap-3 p-3 md:flex-row md:items-end md:justify-between">
        <Segmented ariaLabel="Split by" value={by} onChange={(v) => set({ by: v })}
          options={(data?.dimensions ?? [{ key: "brand", label: "Brand" }]).map((d) => ({ value: d.key, label: d.label }))} />
        <PeriodPicker value={when} onChange={setWhen} />
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Sales" value={<Money value={data?.totals.sales ?? null} currency={currency} compact />} loading={loading}
          delta={change === null ? undefined : { pct: change, vs: "the period before" }} />
        {data?.canCost && <Stat label="Margin" value={<Money value={data.totals.margin ?? null} currency={currency} compact />} loading={loading} />}
        {data?.canCost && <Stat label="Margin %" value={<Pct value={data.totals.marginPct ?? null} decimals={1} />} loading={loading} />}
      </div>
      <DataTable exportable={false} caption={`Sales by ${(data?.label ?? "brand").toLowerCase()}`} columns={columns} rows={data?.rows} rowKey={(r) => r.key || "none"}
        loading={loading} refreshing={refreshing} error={error} onRetry={() => void refresh()} total={data?.total} pageSize={25}
        empty={{ title: "No sales in that period", description: "Choose a longer period, or check the data is loaded in Data Centre." }} />
    </PageShell>
  );
}
