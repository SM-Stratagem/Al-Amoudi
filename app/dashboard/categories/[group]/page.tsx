"use client";
/* One category: twelve months of sales, its brands, best parts and biggest customers. */
import { use } from "react";
import Link from "next/link";
import {
  AsOfChip, Card, ChartCard, DataTable, EmptyState, Money, RequirePermission, Skeleton, Stat, SxBarChart, Units, chartSummary, tableFromSeries,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { formatMonth, formatNumber } from "@/lib/sx/format";

interface Row { units: number; value: number }
interface Data {
  group: string; asOf: string;
  months: Array<Row & { month: string }>;
  brands: Array<Row & { brand: string | null }>;
  parts: Array<Row & { part_no: string; name: string; link: { href: string } }>;
  customers: Array<Row & { code: string; name: string; link: { href: string } }>;
  stock: { units: number; value: number } | null;
}

export default function CategoryPage({ params }: { params: Promise<{ group: string }> }) {
  const { group } = use(params);
  return <RequirePermission perm="sales.view"><Inner group={decodeURIComponent(group)} /></RequirePermission>;
}

function Inner({ group }: { group: string }) {
  const { currency } = useAccess();
  const { data, loading, error } = useSx<Data>("categories/one", { group });
  const series = [{ key: "value", label: "Sales value" }];
  const rows = (data?.months ?? []) as unknown as Array<Record<string, unknown>>;
  const tick = (m: unknown) => formatMonth(String(m));
  const total = (data?.months ?? []).reduce((a, m) => a + m.value, 0);
  const units = (data?.months ?? []).reduce((a, m) => a + m.units, 0);

  return (
    <PageShell title={group} section="Categories"
      breadcrumbs={[{ label: "Categories", href: "/dashboard/categories" }, { label: group }]}
      explain="One part group over the last twelve months: what it sold, which brands and parts carry it, and who buys it."
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}>
      {error ? <Card><EmptyState title="We could not open that category" description={error.message} /></Card>
        : loading && !data ? <Skeleton className="h-64" /> : data && (
        <div className="grid gap-4 xl:grid-cols-2">
          <div className="grid gap-3 sm:grid-cols-3 xl:col-span-2">
            <Stat label="Sales, 12 months" value={<Money value={total} currency={currency} compact />} hero />
            <Stat label="Units, 12 months" value={formatNumber(units)} />
            <Stat label="On the shelf now, at cost" value={<Money value={data.stock?.value ?? 0} currency={currency} compact />}
              unit={`${formatNumber(data.stock?.units ?? 0)} units`} />
          </div>
          <ChartCard title="Sales by month" className="xl:col-span-2" asOf={data.asOf} source="erp" legend={series}
            summary={chartSummary(rows, "month", series, { noun: "Sales", format: (v) => (v === null ? "no data" : formatNumber(v)) })}
            table={tableFromSeries(rows, "month", series, { xHeader: "Month", xFormat: tick })}>
            <SxBarChart data={rows} xKey="month" xFormat={tick} series={series} />
          </ChartCard>
          <Card title="Best parts" padding="none">
            <DataTable caption="Best parts" className="border-0 shadow-none"
              columns={[
                { key: "part", header: "Part", priority: 0, render: (r: Data["parts"][number]) => <Link className="text-brand hover:underline" href={r.link.href}>{r.part_no} · {r.name}</Link> },
                { key: "units", header: "Units", priority: 2, numeric: true, render: (r: Data["parts"][number]) => <Units value={r.units} /> },
                { key: "value", header: "Sales", priority: 1, numeric: true, render: (r: Data["parts"][number]) => <Money value={r.value} currency={currency} compact /> },
              ]}
              rows={data.parts} rowKey={(r: Data["parts"][number]) => r.part_no} pageSize={8} empty={{ title: "Nothing sold" }} />
          </Card>
          <Card title="Biggest customers" padding="none">
            <DataTable caption="Biggest customers" className="border-0 shadow-none"
              columns={[
                { key: "name", header: "Customer", priority: 0, render: (r: Data["customers"][number]) => <Link className="text-brand hover:underline" href={r.link.href}>{r.name}</Link> },
                { key: "units", header: "Units", priority: 2, numeric: true, render: (r: Data["customers"][number]) => <Units value={r.units} /> },
                { key: "value", header: "Sales", priority: 1, numeric: true, render: (r: Data["customers"][number]) => <Money value={r.value} currency={currency} compact /> },
              ]}
              rows={data.customers} rowKey={(r: Data["customers"][number]) => r.code} pageSize={8} empty={{ title: "No named customers" }} />
          </Card>
          <Card title="Brands" padding="none" className="xl:col-span-2">
            <DataTable caption="Brands" className="border-0 shadow-none"
              columns={[
                { key: "brand", header: "Brand", priority: 0, render: (r: Data["brands"][number]) => r.brand ?? "Unbranded" },
                { key: "units", header: "Units", priority: 2, numeric: true, render: (r: Data["brands"][number]) => <Units value={r.units} /> },
                { key: "value", header: "Sales", priority: 1, numeric: true, render: (r: Data["brands"][number]) => <Money value={r.value} currency={currency} compact /> },
              ]}
              rows={data.brands} rowKey={(r: Data["brands"][number]) => String(r.brand)} pageSize={10} empty={{ title: "No brands" }} />
          </Card>
        </div>
      )}
    </PageShell>
  );
}
