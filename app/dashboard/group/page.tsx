"use client";
/* The group at a glance.
 *
 * The one page that deliberately crosses companies. Everything else answers
 * for whatever the switcher is set to; this answers for all of them at once,
 * one row each, so the owner can see which company is carrying the division
 * and which is not. */
import {
  AsOfChip, Card, DataTable, Money, Num, Pct, RequirePermission, Stat, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";

interface Row {
  code: string; name: string; brand: string | null; markUrl: string | null;
  sales: number | null; salesLastMonth: number | null;
  lines: number | null; units: number | null;
  stockUnits: number | null; stockValue: number | null;
  reason: string | null;
}

export default function GroupPage() {
  return <RequirePermission anyOf={["dashboard.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { data, loading, error } = useSx<{ month: string; rows: Row[] }>("companies/overview");
  const rows = data?.rows ?? [];

  const sum = (pick: (r: Row) => number | null) =>
    rows.every((r) => pick(r) === null) ? null : rows.reduce((a, r) => a + (pick(r) ?? 0), 0);

  const change = (r: Row) =>
    r.sales === null || r.salesLastMonth === null || r.salesLastMonth === 0
      ? null
      : ((r.sales - r.salesLastMonth) / r.salesLastMonth) * 100;

  const columns: Column<Row>[] = [
    {
      key: "name", header: "Company", priority: 1,
      render: (r) => (
        <span className="flex items-center gap-2">
          {r.markUrl && <img src={r.markUrl} alt="" width={22} height={22} className="h-[22px] w-[22px] shrink-0 rounded object-cover" />}
          <span className="font-semibold">{r.name}</span>
        </span>
      ),
    },
    { key: "sales", header: "Sales this month", priority: 1, numeric: true,
      render: (r) => <Money value={r.sales} currency={currency} compact /> },
    { key: "change", header: "vs last month", priority: 2, numeric: true,
      render: (r) => {
        const c = change(r);
        if (c === null) return <Pct value={null} />;
        return <span className={cx("sx-tabular", c < 0 ? "text-bad-ink" : "text-good-ink")}>
          {c > 0 ? "+" : ""}{c.toFixed(1)}%
        </span>;
      } },
    { key: "lines", header: "Lines", priority: 3, numeric: true, render: (r) => <Num value={r.lines} /> },
    { key: "units", header: "Units", priority: 4, numeric: true, render: (r) => <Num value={r.units} /> },
    { key: "stockUnits", header: "Stock on hand", priority: 3, numeric: true, render: (r) => <Num value={r.stockUnits} /> },
    { key: "stockValue", header: "Stock value", priority: 2, numeric: true,
      render: (r) => <Money value={r.stockValue} currency={currency} compact /> },
  ];

  return (
    <PageShell
      title="The group"
      subtitle="Every company in the division, side by side, for the month so far."
      breadcrumbs={[{ label: "Overview" }, { label: "The group" }]}
      explain={<p>One row per trading company, same measures, for the month so far. A company that has not reported shows a dash and the reason rather than a zero, because the two mean opposite things.</p>}
      actions={data?.month ? <AsOfChip asOf={data.month} source="erp" /> : null}
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card><Stat label="Companies" value={<Num value={rows.length} />} loading={loading} /></Card>
        <Card><Stat label="Sales this month" value={<Money value={sum((r) => r.sales)} currency={currency} compact />} loading={loading} /></Card>
        <Card><Stat label="Lines" value={<Num value={sum((r) => r.lines)} />} loading={loading} /></Card>
        <Card><Stat label="Stock value" value={<Money value={sum((r) => r.stockValue)} currency={currency} compact />} loading={loading} /></Card>
      </div>

      <Card className="mt-3" title="By company">
        <DataTable
          caption="Every company in the division for the month so far"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.code}
          loading={loading}
          error={error}
          empty={{ title: "No companies", description: "Nothing has been set up for this group yet." }}
          pageSize={10}
        />
      </Card>
    </PageShell>
  );
}
