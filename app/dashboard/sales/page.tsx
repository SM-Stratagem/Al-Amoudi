"use client";
import {
  ErrorState, AsOfChip, Card, ChartCard, DataTable, FilterBar, Money, RequirePermission, Stat, StoreKindFilter, SxAreaChart,
  Units, chartSummary, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { SalesByStore } from "@/components/dashboard/SalesByStore";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatDate, formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";

const SERIES = [{ key: "trade", label: "Main store" }, { key: "counter", label: "Branch" }];

export default function SalesPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  /* Main store / Branch / All: ?stores= narrows every figure on the page */
  const { values, set } = useParams(["stores"]);
  const stores = values.stores;
  type Mtd = { now: number | null; lastMonth: number | null; lastYear: number | null; days: number; to: string | null; reason: string | null };
  const { data, loading, error, refresh } = useSx<{
    /* counter is the branches, trade the main stores */
    counter: Mtd;
    trade: Mtd;
    byMonth: Array<{ month: string; counter: number | null; trade: number | null }>;
    rising: Array<{ partNo: string; name: string; now: number; before: number; change: number; link: { href: string } }>;
    falling: Array<{ partNo: string; name: string; now: number; before: number; change: number; link: { href: string } }>;
    topVehicles: Array<{ make: string; model: string; units: number }>;
    byCustomer: Array<{ code: string; name: string; value: number; link: { href: string } }>;
    byRegion: Array<{ region: string; value: number; units: number }>;
    months: string[]; asOf: string; hasData: boolean;
  }>("sales/summary", { stores });
  const hasData = data?.hasData;

  const delta = (now: number | null, before: number | null) =>
    now !== null && before !== null && before !== 0 ? { pct: (now - before) / before, vs: "" } : undefined;

  return (
    <PageShell
      title="Sales summary"
      section="Sales"
      subtitle="What each store sold, and what is moving."
      explain={
        <>
          Each company has a <strong>main store</strong> and, for most, a <strong>branch</strong>.
          Sales is what left the shelf to a customer, less returns, read from the same lines as
          Today and The group. <strong>This month</strong> runs to the last day with sales on record
          and is compared with the same days of last month, never a part-run month with a whole one.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={stores}
    >
      <FilterBar>
        <StoreKindFilter value={stores} onChange={(v) => set({ stores: v })} />
      </FilterBar>

      <SalesByStore stores={stores} className="mb-4" pickPeriod />

      {error && !data ? <Card><ErrorState message={error} onRetry={refresh} /></Card> : (<>

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stores !== "main" && <>
          <Stat label="Branch sales this month" hero
            value={data?.counter.now === null || data?.counter.now === undefined ? null
              : <Money value={data.counter.now} currency={currency} compact />}
            reason={data?.counter.reason ?? undefined}
            delta={delta(data?.counter.now ?? null, data?.counter.lastMonth ?? null)}
            loading={loading} asOf={data?.counter.to ?? null} source="erp" />
          <Stat label="Branch, same days last year"
            value={data?.counter.lastYear === null || data?.counter.lastYear === undefined ? null
              : <Money value={data.counter.lastYear} currency={currency} compact />}
            reason="Nothing on record for those days." loading={loading} />
        </>}
        {stores !== "branch" && <>
          <Stat label="Main store sales this month" hero={stores === "main" ? true : undefined}
            value={data?.trade.now === null || data?.trade.now === undefined ? null
              : <Money value={data.trade.now} currency={currency} compact />}
            reason={data?.trade.reason ?? undefined}
            delta={delta(data?.trade.now ?? null, data?.trade.lastMonth ?? null)}
            loading={loading} asOf={data?.trade.to ?? null} source="erp" />
          <Stat label="Main store, same days last year"
            value={data?.trade.lastYear === null || data?.trade.lastYear === undefined ? null
              : <Money value={data.trade.lastYear} currency={currency} compact />}
            reason="Nothing on record for those days." loading={loading} />
        </>}
      </div>

      <ChartCard className="mb-4" title="Main store and branch sales" subtitle="Fourteen months"
        asOf={data?.asOf} source="erp" loading={loading} height={300}
        legend={SERIES}
        summary={chartSummary(data?.byMonth ?? [], "month", SERIES,
          { noun: "Sales", format: (v) => formatMoney(v, currency, { compact: true }) })}
        table={tableFromSeries(data?.byMonth ?? [], "month", SERIES,
          { xHeader: "Month", xFormat: (m) => formatMonth(m), format: (v) => formatMoney(v, currency) })}>
        <SxAreaChart data={(data?.byMonth ?? []) as unknown as Array<Record<string, unknown>>}
          xKey="month" xFormat={(m) => formatMonth(m)} height={300}
          series={SERIES}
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
            loading={loading} pageSize={5} hasData={hasData}
            empty={{ title: "Nothing is rising", description: "No part sold more this month than last." }} />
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
            loading={loading} pageSize={5} hasData={hasData}
            empty={{ title: "Nothing is falling", description: "No part sold less this month than last." }} />
        </Card>

        <Card title="Top five vehicles driving demand" subtitle="Last three months" padding="none">
          <DataTable caption="Vehicles driving demand" className="border-0 shadow-none"
            columns={[
              { key: "make", header: "Make", priority: 0, render: (r) => r.make },
              { key: "model", header: "Model", priority: 1, render: (r) => r.model },
              { key: "units", header: "Units behind it", priority: 2, numeric: true, render: (r) => <Units value={r.units} compact /> },
            ]}
            rows={data?.topVehicles} rowKey={(r) => `${r.make}-${r.model}`} loading={loading} pageSize={5}
            hasData={hasData}
            empty={{ title: "No fitment data yet", description: "Sales can be tied to vehicles once the parts' fitment is loaded." }} />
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
            hasData={hasData}
            empty={{ title: "No sales in the last three months" }} />
        </Card>

        <Card title="Top customers" subtitle="Last three months" padding="none" className="xl:col-span-2">
          <DataTable caption="Top customers by value" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
              { key: "value", header: "Sales", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.value,
                render: (r) => <Money value={r.value} currency={currency} compact /> },
            ]}
            rows={data?.byCustomer} rowKey={(r) => r.code} rowHref={(r) => r.link.href}
            loading={loading} pageSize={10} hasData={hasData}
            empty={{ title: "No named customer in the last three months", description: "Every sale in the window was to a walk-in." }} />
        </Card>
      </div>
      </>)}

      <ReportedSales />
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
        <Card key={r.id} className="mt-4"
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
                { key: "name", header: "Store", priority: 0, render: (x) => x.name },
                { key: "sales", header: "Sales", priority: 1, numeric: true, render: (x) => <Money value={x.sales} currency={currency} compact /> },
                { key: "share", header: "Share", priority: 3, numeric: true, render: (x) => pct(x.share) },
                { key: "margin", header: "Margin", priority: 2, numeric: true, render: (x) => pct(x.margin) },
                { key: "qty", header: "Units", priority: 4, numeric: true, render: (x) => <Units value={x.qty} /> },
              ] as Array<Column<Report["byLocation"][number]>>}
              rows={r.byLocation} rowKey={(x) => x.code} pageSize={6} hasData />
            <DataTable caption={`${r.companyName} sales by salesman`}
              columns={[
                { key: "name", header: "Salesman", priority: 0, render: (x) => <span className="block">
                  <span className="font-medium">{x.name}</span>
                  <span className="block text-[12px] text-muted">{x.code} &middot; {x.locationName}</span></span> },
                { key: "sales", header: "Sales", priority: 1, numeric: true, render: (x) => <Money value={x.sales} currency={currency} compact /> },
                { key: "margin", header: "Margin", priority: 2, numeric: true, render: (x) => pct(x.margin) },
                { key: "qty", header: "Units", priority: 3, numeric: true, render: (x) => <Units value={x.qty} /> },
              ] as Array<Column<Report["bySalesman"][number]>>}
              rows={r.bySalesman} rowKey={(x) => `${x.code}-${x.location}`} pageSize={8} hasData />
          </div>
          {r.ledgerShare !== null && r.ledgerShare < 0.95 && (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
              The stock ledger loaded for the same months accounts for {formatMoney(r.ledgerSales, currency, { compact: true })},
              about {pct(r.ledgerShare)} of these sales. The ledger export was cut short, so the charts
              above, which are built from the ledger, show only part of the trade. These totals are the
              ones the company&rsquo;s own report printed.
            </p>
          )}
        </Card>
      ))}
    </>
  );
}
