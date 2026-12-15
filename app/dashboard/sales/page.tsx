"use client";
import {
  ErrorState, AsOfChip, Card, ChartCard, DataTable, Money, RequirePermission, Stat, SxAreaChart, Units, chartSummary, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { formatDate, formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";

export default function SalesPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    counter: { now: number | null; lastMonth: number | null; lastYear: number | null };
    trade: { now: number | null; lastMonth: number | null; lastYear: number | null };
    byMonth: Array<{ month: string; counter: number | null; trade: number | null }>;
    rising: Array<{ partNo: string; name: string; now: number; before: number; change: number; link: { href: string } }>;
    falling: Array<{ partNo: string; name: string; now: number; before: number; change: number; link: { href: string } }>;
    topVehicles: Array<{ make: string; model: string; units: number }>;
    byCustomer: Array<{ code: string; name: string; value: number; link: { href: string } }>;
    byRegion: Array<{ region: string; value: number; units: number }>;
    months: string[]; asOf: string;
  }>("sales/summary");

  const delta = (now: number | null, before: number | null) =>
    now !== null && before !== null && before !== 0 ? { pct: (now - before) / before, vs: "" } : undefined;

  return (
    <PageShell
      title="Sales summary"
      section="Insights"
      subtitle="What left the shelf, what we invoiced, and what is moving."
      explain={
        <>
          <strong>Counter sales</strong> is what actually left a branch shelf.
          <strong> Sales to trade accounts</strong> is what we invoiced to workshops, garages and
          fleets. They are different numbers and answer different questions: one is demand, the
          other is revenue.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
    >
      <ReportedSales />

      {error && !data ? <Card><ErrorState message={error} onRetry={refresh} /></Card> : (<>

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Counter sales this month" hero
          value={<Money value={data?.counter.now ?? null} currency={currency} compact />}
          delta={delta(data?.counter.now ?? null, data?.counter.lastMonth ?? null)}
          loading={loading} asOf={data?.asOf} source="erp" />
        <Stat label="Counter, same month last year"
          value={<Money value={data?.counter.lastYear ?? null} currency={currency} compact />} loading={loading} />
        <Stat label="Trade sales this month"
          value={<Money value={data?.trade.now ?? null} currency={currency} compact />}
          delta={delta(data?.trade.now ?? null, data?.trade.lastMonth ?? null)} loading={loading} />
        <Stat label="Trade, same month last year"
          value={<Money value={data?.trade.lastYear ?? null} currency={currency} compact />} loading={loading} />
      </div>

      <ChartCard className="mb-4" title="Counter and trade sales" subtitle="Fourteen months"
        asOf={data?.asOf} source="erp" loading={loading} height={300}
        legend={[{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }]}
        summary={chartSummary(data?.byMonth ?? [], "month",
          [{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }],
          { noun: "Sales", format: (v) => formatMoney(v, currency, { compact: true }) })}
        table={tableFromSeries(data?.byMonth ?? [], "month",
          [{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }],
          { xHeader: "Month", xFormat: (m) => formatMonth(m), format: (v) => formatMoney(v, currency) })}>
        <SxAreaChart data={(data?.byMonth ?? []) as unknown as Array<Record<string, unknown>>}
          xKey="month" xFormat={(m) => formatMonth(m)} height={300}
          series={[{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }]}
          format={(v) => formatMoney(v, currency, { compact: true })} />
      </ChartCard>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Top five rising" subtitle="Against last month" padding="none">
          <DataTable caption="Parts rising" className="border-0 shadow-none"
            columns={[
              { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
                <span className="font-medium">{r.partNo}</span>
                <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
              { key: "before", header: "Last month", priority: 2, numeric: true, render: (r) => <Units value={r.before} /> },
              { key: "now", header: "This month", priority: 1, numeric: true, render: (r) => <Units value={r.now} /> },
              { key: "change", header: "Change", priority: 3, numeric: true,
                render: (r) => <span className="sx-tabular font-semibold text-good-ink">+{formatNumber(r.change)}</span> },
            ] as Array<Column<NonNullable<typeof data>["rising"][number]>>}
            rows={data?.rising} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
            loading={loading} pageSize={5}
            empty={{ title: "Nothing is rising" }} />
        </Card>

        <Card title="Top five falling" subtitle="Against last month" padding="none">
          <DataTable caption="Parts falling" className="border-0 shadow-none"
            columns={[
              { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
                <span className="font-medium">{r.partNo}</span>
                <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
              { key: "before", header: "Last month", priority: 2, numeric: true, render: (r) => <Units value={r.before} /> },
              { key: "now", header: "This month", priority: 1, numeric: true, render: (r) => <Units value={r.now} /> },
              { key: "change", header: "Change", priority: 3, numeric: true,
                render: (r) => <span className="sx-tabular font-semibold text-bad-ink">{formatNumber(r.change)}</span> },
            ] as Array<Column<NonNullable<typeof data>["falling"][number]>>}
            rows={data?.falling} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
            loading={loading} pageSize={5}
            empty={{ title: "Nothing is falling" }} />
        </Card>

        <Card title="Top five vehicles driving demand" subtitle="Last three months" padding="none">
          <DataTable caption="Vehicles driving demand" className="border-0 shadow-none"
            columns={[
              { key: "make", header: "Make", priority: 0, render: (r) => r.make },
              { key: "model", header: "Model", priority: 1, render: (r) => r.model },
              { key: "units", header: "Units behind it", priority: 2, numeric: true, render: (r) => <Units value={r.units} compact /> },
            ]}
            rows={data?.topVehicles} rowKey={(r) => `${r.make}-${r.model}`} loading={loading} pageSize={5}
            empty={{ title: "No fitment data to attribute demand to vehicles" }} />
        </Card>

        <Card title="By region" subtitle="Last three months" padding="none">
          <DataTable caption="Sales by region" className="border-0 shadow-none"
            columns={[
              { key: "region", header: "Region", priority: 0, render: (r) => r.region },
              { key: "value", header: "Sales", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.value,
                render: (r) => <Money value={r.value} currency={currency} compact /> },
              { key: "units", header: "Units", priority: 2, numeric: true, render: (r) => <Units value={r.units} compact /> },
            ]}
            rows={data?.byRegion} rowKey={(r) => r.region} loading={loading} pageSize={8}
            empty={{ title: "No sales on record" }} />
        </Card>

        <Card title="Top customers" subtitle="Last three months" padding="none" className="xl:col-span-2">
          <DataTable caption="Top customers by value" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
              { key: "value", header: "Sales", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.value,
                render: (r) => <Money value={r.value} currency={currency} compact /> },
            ]}
            rows={data?.byCustomer} rowKey={(r) => r.code} rowHref={(r) => r.link.href}
            loading={loading} pageSize={10}
            empty={{ title: "No customer has bought anything" }} />
        </Card>
      </div>
      </>)}
    </PageShell>
  );
}

interface Report {
  id: number; company: string; companyName: string; from: string; to: string; months: number;
  filename: string | null; qty: number; sales: number; cost: number; margin: number | null; perMonth: number;
  byLocation: Array<{ code: string; name: string; qty: number; sales: number; cost: number; margin: number | null; share: number | null }>;
  bySalesman: Array<{ code: string | null; name: string | null; location: string | null; locationName: string | null;
    qty: number; sales: number; margin: number | null }>;
  ledgerSales: number; ledgerShare: number | null;
}

const pct = (v: number | null) => (v === null ? "\u2014" : `${(100 * v).toFixed(1)}%`);

/** The sales a company's own ERP printed for a period: the real totals,
 *  whatever the stock ledger happens to hold. */
function ReportedSales() {
  const { currency } = useAccess();
  const { data, loading } = useSx<{ reports: Report[] }>("sales/reports");
  if (loading || !data || data.reports.length === 0) return null;
  return (
    <>
      {data.reports.map((r) => (
        <Card key={r.id} className="mb-4"
          title={`${r.companyName}: sales as reported`}
          subtitle={`${formatDate(r.from)} to ${formatDate(r.to)} \u00b7 from ${r.filename ?? "the company's sales report"}`}>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Sales" hero value={<Money value={r.sales} currency={currency} compact />} />
            <Stat label="Gross margin" value={pct(r.margin)} />
            <Stat label="Units sold" value={<Units value={r.qty} />} />
            <Stat label="A month, on average" value={<Money value={r.perMonth} currency={currency} compact />} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <DataTable caption={`${r.companyName} sales by shop`}
              columns={[
                { key: "name", header: "Shop", priority: 0, render: (x) => x.name },
                { key: "sales", header: "Sales", priority: 1, numeric: true, render: (x) => <Money value={x.sales} currency={currency} compact /> },
                { key: "share", header: "Share", priority: 3, numeric: true, render: (x) => pct(x.share) },
                { key: "margin", header: "Margin", priority: 2, numeric: true, render: (x) => pct(x.margin) },
                { key: "qty", header: "Units", priority: 4, numeric: true, render: (x) => <Units value={x.qty} /> },
              ] as Array<Column<Report["byLocation"][number]>>}
              rows={r.byLocation} rowKey={(x) => x.code} pageSize={6} />
            <DataTable caption={`${r.companyName} sales by salesman`}
              columns={[
                { key: "name", header: "Salesman", priority: 0, render: (x) => <span className="block">
                  <span className="font-medium">{x.name}</span>
                  <span className="block text-[12px] text-muted">{x.code} &middot; {x.locationName}</span></span> },
                { key: "sales", header: "Sales", priority: 1, numeric: true, render: (x) => <Money value={x.sales} currency={currency} compact /> },
                { key: "margin", header: "Margin", priority: 2, numeric: true, render: (x) => pct(x.margin) },
                { key: "qty", header: "Units", priority: 3, numeric: true, render: (x) => <Units value={x.qty} /> },
              ] as Array<Column<Report["bySalesman"][number]>>}
              rows={r.bySalesman} rowKey={(x) => `${x.code}-${x.location}`} pageSize={8} />
          </div>
          {r.ledgerShare !== null && r.ledgerShare < 0.95 && (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
              The stock ledger loaded for the same months accounts for {formatMoney(r.ledgerSales, currency, { compact: true })},
              about {pct(r.ledgerShare)} of these sales. The ledger export was cut short, so the charts
              below, which are built from the ledger, show only part of the trade. These totals are the
              ones the company&rsquo;s own report printed.
            </p>
          )}
        </Card>
      ))}
    </>
  );
}
