"use client";
import {
  AsOfChip, Button, ChartCard, DataTable, Money, Num, RequirePermission, SelectField,
  SxLineChart, Units, chartSummary, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { sxUrl } from "@/lib/sx/api";
import { formatMonth, formatMoney } from "@/lib/sx/format";
import { Download } from "lucide-react";

export default function ComparePage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["dimension", "a", "b"]);
  const dimension = values.dimension || "location";
  const { data, loading, error, refresh } = useSx<{
    dimension: string;
    options: Array<{ value: string; label: string }>;
    rows: Array<{ key: string; units: number; value: number; hits: number; best: boolean; worst: boolean }>;
    series: { keys: string[]; rows: Array<Record<string, string | number | null>> };
    a: string | null; b: string | null; months: string[]; asOf: string; hasData: boolean;
  }>("compare", { dimension, a: values.a, b: values.b });

  return (
    <PageShell
      title="Compare"
      section="Customers"
      subtitle="Put two of anything side by side."
      explain={
        <>
          Compare stores, main stores against branches, part groups, brands or suppliers over the last three
          months, and chart any two of them against each other over the year. The best and
          worst are marked so you do not have to scan for them.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      actions={<Button size="sm" icon={Download} href={sxUrl("export/csv", { dataset: "movements" })}>Download</Button>}
      filters={`${dimension}|${values.a}|${values.b}`}
    >
      <div className="sx-card mb-4 grid gap-2 p-3 md:grid-cols-3">
        <SelectField label="Compare" value={dimension} onChange={(e) => set({ dimension: e.target.value, a: "", b: "" })}
          options={[
            { value: "location", label: "Stores" }, { value: "kind", label: "Main store or branch" },
            { value: "group", label: "Part groups" }, { value: "brand", label: "Brands" },
            { value: "supplier", label: "Suppliers" },
          ]} />
        <SelectField label="This one" value={values.a} onChange={(e) => set({ a: e.target.value })}
          placeholder="Choose one" options={data?.options ?? []} />
        <SelectField label="Against this one" value={values.b} onChange={(e) => set({ b: e.target.value })}
          placeholder="Choose one" options={data?.options ?? []} />
      </div>

      {(values.a || values.b) && (
        <ChartCard className="mb-4" title="Side by side" subtitle="Sales value over 13 months"
          asOf={data?.asOf} source="erp" loading={loading} error={error} onRetry={refresh}
          legend={(data?.series.keys ?? []).map((k, i) => ({ key: k, label: k, slot: i }))}
          summary={chartSummary(data?.series.rows ?? [], "month",
            (data?.series.keys ?? []).map((k) => ({ key: k, label: k })),
            { noun: "Sales", format: (v) => formatMoney(v, currency, { compact: true }) })}
          table={tableFromSeries(data?.series.rows ?? [], "month",
            (data?.series.keys ?? []).map((k) => ({ key: k, label: k })),
            { xHeader: "Month", xFormat: (m) => formatMonth(m), format: (v) => formatMoney(v, currency) })}>
          <SxLineChart data={(data?.series.rows ?? []) as unknown as Array<Record<string, unknown>>}
            xKey="month" xFormat={(m) => formatMonth(m)}
            series={(data?.series.keys ?? []).map((k) => ({ key: k, label: k }))}
            format={(v) => formatMoney(v, currency, { compact: true })} />
        </ChartCard>
      )}

      <DataTable
        caption="Everything compared"
        columns={[
          { key: "key", header: "Name", priority: 0, render: (r) => (
            <span className="flex items-center gap-1.5">
              <span className="font-medium">{r.key}</span>
              {r.best && <span className="sx-chip bg-good-soft text-good-ink">Best</span>}
              {r.worst && <span className="sx-chip bg-bad-soft text-bad-ink">Worst</span>}
            </span>
          ) },
          { key: "value", header: "Sales", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.value,
            render: (r) => <Money value={r.value} currency={currency} compact /> },
          { key: "units", header: "Units", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.units,
            render: (r) => <Units value={r.units} compact /> },
          { key: "hits", header: "Separate demands", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.hits, render: (r) => <Num value={r.hits} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.key} loading={loading} error={error} onRetry={refresh} pageSize={25} hasData={data?.hasData}
        empty={{ title: "Nothing to compare", description: "No demand was recorded over the last three months." }}
      />

    </PageShell>
  );
}
