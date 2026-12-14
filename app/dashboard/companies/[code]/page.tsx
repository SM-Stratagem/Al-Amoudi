"use client";
/* One company, in depth — the screen that answers "how is Al Amoudi doing?"
 * without making anybody read five other pages and add up.
 *
 * The whole page is dated by the company's OWN feed. Al Amoudi's ERP stops
 * on 31 October while the clock says December, so a month after that is
 * drawn as a gap, never as a zero: a zero and a silence are opposite stories
 * told by the same digit. */
import * as React from "react";
import { use } from "react";
import { Boxes, TriangleAlert, Truck, Users, Warehouse } from "lucide-react";
import {
  AsOfChip, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Money, NeedsData, Num, Pct, ProgressBar, RequirePermission, Skeleton, Stat,
  StatusPill, SxAreaChart, SxBarChart, SxDonut, Tabs, Units, chartSummary, cx,
  tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { LOST_SALE_REASONS, titleise } from "@/lib/sx/constants";
import { formatDateShort, formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";

/* ------------------------------------------------------------- the shape */

interface Site {
  code: string; name: string; kind: string; kindLabel: string;
  city: string | null; region: string | null; openedOn: string | null;
  stoppedReportingOn: string | null; tracked: boolean;
  salesSixMonths: number | null; unitsSixMonths: number | null; linesSixMonths: number | null;
  stockUnits: number | null; stockValue: number | null;
  stockLines: number | null; emptyLines: number | null; stockAsOf: string | null;
  fillRate: number | null; fillReason: string | null;
  link: { href: string };
}

interface TradeMonth {
  month: string; sales: number | null; counter: number | null; trade: number | null;
  units: number | null; lines: number | null; purchases: number | null; marginPct: number | null;
}

interface Person {
  code: string; name: string; role: string; isSalesman: boolean; status: string;
  locationCode: string | null; locationName: string | null; startedOn: string | null;
  monthlyTarget: number | null; soldSixMonths: number | null;
  linesSixMonths: number | null; lastSaleOn: string | null;
}

interface Company {
  code: string; name: string; shortName: string; kind: string; isGroup: boolean;
  currency: string; tradeLicence: string | null; vatTrn: string | null;
  brand: string | null; markUrl: string | null;
  asOf: string;
  feed: {
    lastMovementOn: string | null; lastStockOn: string | null; lastReportedMonth: string | null;
    daysBehind: number | null; stale: boolean; monthsMissing: boolean; reason: string | null;
    rows: Array<{ key: string; label: string; asOf: string | null; source: string }>;
  };
  locations: Site[];
  months: string[];
  trade: TradeMonth[];
  tradeNotes: { counter: string | null; trade: string | null; purchases: string | null; monthsWithSales: number };
  stock:
    | { available: false; reason: string }
    | { available: true; units: number | null; costValue: number | null; lines: number;
        emptyLines: number | null; negativeLines: number | null; linesWithoutCost: number | null;
        asOf: string | null; costReason: string | null };
  ageing:
    | { available: false; reason: string }
    | { available: true; basis: string; totalUnits: number | null; onHandUnits: number | null;
        reconciles: boolean | null; caveat: string | null;
        rows: Array<{ bucket: string; label: string; units: number | null; costValue: number | null }> };
  people: { headcount: number; salesmen: number; rows: Person[]; attribution: string | null; reason: string | null };
  customers:
    | { available: false; reason: string }
    | { available: true; reason: string | null;
        rows: Array<{ code: string; name: string; value: number | null; units: number | null; lines: number; link: { href: string } }> };
  suppliers: { available: true; reason: string | null;
    rows: Array<{ code: string; name: string; costValue: number | null; units: number | null; lines: number; link: { href: string } }> };
  availability: {
    fillRate: number | null; carried: number | null; held: number | null; fillReason: string | null;
    belowMin: number | null; belowMinReason: string | null; shelfAsOf: string | null;
    toOrder: number | null; urgent: number | null;
    lostByReason: Array<{ reason: string; lines: number; units: number | null }>;
    linesLost: number | null; lostReason: string | null; window: string;
  };
  receivables: {
    exposure: number | null; overdue: number | null; overLimit: number | null;
    overLimitReason: string | null; overdueReason: string | null;
    accounts: number | null; note: string; reason: string | null;
  };
}

/* --------------------------------------------------------------- helpers */

const monthTick = (m: string) => formatMonth(m);

/** The last twelve months that carry a figure, so a stopped feed does not
 *  draw a cliff made of the calendar. */
function lastReal(rows: TradeMonth[], key: keyof TradeMonth): number | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = rows[i][key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function sumOf(rows: TradeMonth[], key: keyof TradeMonth, take: number): number | null {
  const vals = rows.slice(-take).map((r) => r[key]).filter((v): v is number => typeof v === "number");
  return vals.length === 0 ? null : vals.reduce((a, b) => a + b, 0);
}

/* ============================================================== the page */

export default function CompanyPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return (
    <RequirePermission perm="dashboard.view">
      <Inner code={decodeURIComponent(code)} />
    </RequirePermission>
  );
}

function Inner({ code }: { code: string }) {
  const { can } = useAccess();
  const { data, loading, error } = useSx<Company>("companies/one", { code });
  const canCost = can("cost.view");
  const currency = data?.currency ?? "AED";

  if (error) {
    return (
      <PageShell title={code} section="Overview" explain="One company, in depth.">
        <Card><EmptyState title="We could not open that company" description={error.message} /></Card>
      </PageShell>
    );
  }

  const feed = data?.feed;
  const quiet = (feed?.monthsMissing && feed.reason) || undefined;
  const behind = (feed?.stale && feed.reason) || undefined;
  const salesYear = data ? sumOf(data.trade, "sales", 12) : null;
  const unitsYear = data ? sumOf(data.trade, "units", 12) : null;
  const lastMonthSales = data ? lastReal(data.trade, "sales") : null;
  const monthsWithFigure = data ? data.trade.slice(-12).filter((t) => t.sales !== null).length : 0;
  const stock = data?.stock;

  return (
    <PageShell
      title={data?.name ?? code}
      subtitle={data
        ? `${data.code} · ${data.locations.length === 1 ? "one site" : `${data.locations.length} sites`}`
          + `${data.tradeLicence ? ` · licence ${data.tradeLicence}` : ""}`
        : undefined}
      breadcrumbs={[{ label: "Overview", href: "/dashboard/group" }, { label: data?.shortName ?? code }]}
      explain={
        <>
          <p>
            Everything this company reports, on one screen: what it sold month by month,
            what it holds on the shelf, who sells it, who buys it, and how often the
            counter had the part.
          </p>
          <p className="mt-2">
            Every figure is dated by <strong>this company&rsquo;s own feed</strong>, not by
            today. A month the ERP never sent is drawn as a gap in the line, because
            &ldquo;we have nothing for October&rdquo; and &ldquo;we sold nothing in October&rdquo;
            are different sentences.
          </p>
        </>
      }
      meta={feed ? <AsOfChip asOf={feed.lastMovementOn} source="erp" /> : undefined}
      filters={code}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {data && (
        <>
          {/* the five figures somebody reads first */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Card>
              <Stat hero label="Sold, last 12 months"
                value={salesYear === null ? null : <Money value={salesYear} currency={currency} compact />}
                asOf={feed?.lastMovementOn} source="erp"
                reason="No month in the last two years carries a sales figure for this company."
                help={`The last twelve months on the calendar. ${monthsWithFigure} of them carry a figure; the rest were never reported, and nothing is counted for them.`} />
            </Card>
            <Card>
              <Stat label={feed?.lastReportedMonth ? `Sold in ${formatMonth(feed.lastReportedMonth)}` : "Last reported month"}
                value={lastMonthSales === null ? null : <Money value={lastMonthSales} currency={currency} compact />}
                asOf={feed?.lastMovementOn} source="erp"
                reason={quiet ?? "Nothing has been reported for this company yet."}
                help="The most recent month the feed carries a figure for — which may not be last month." />
            </Card>
            <Card>
              <Stat label="Stock in trade" icon={Warehouse}
                value={stock?.available && stock.costValue !== null
                  ? <Money value={stock.costValue} currency={currency} compact /> : null}
                asOf={stock?.available ? stock.asOf : feed?.lastStockOn} source="erp"
                reason={stock?.available
                  ? (stock.costValue === null
                      ? (stock.costReason ?? "No part on these shelves carries a cost, so the stock cannot be valued.")
                      : undefined)
                  : stock?.reason}
                help="On hand times cost, for the sites whose balance the ERP tracks." />
            </Card>
            <Card>
              <Stat label="Fill rate" icon={Boxes}
                value={data.availability.fillRate === null ? null
                  : <Pct value={data.availability.fillRate} alreadyPercent decimals={1} />}
                reason={data.availability.fillReason ?? undefined}
                asOf={stock?.available ? stock.asOf : feed?.lastStockOn} source="erp"
                status={data.availability.fillRate === null ? undefined
                  : data.availability.fillRate >= 95 ? "good"
                  : data.availability.fillRate >= 85 ? "warn" : "bad"}
                help="Of the parts this company says it carries, how many are actually on the shelf." />
            </Card>
            <Card>
              <Stat label="On the register" icon={Users}
                value={data.people.headcount === 0 ? null : <Num value={data.people.headcount} />}
                reason={data.people.reason ?? undefined}
                help={data.people.headcount > 0
                  ? `${data.people.salesmen} of them sell.`
                  : undefined} />
            </Card>
          </div>

          {(quiet || behind) && (
            <p className={cx("sx-card mt-3 flex items-start gap-2 p-3 text-[13px] leading-relaxed",
              quiet ? "border border-warn/50" : "border border-line")}>
              <TriangleAlert size={16} strokeWidth={2} aria-hidden="true"
                className={cx("mt-0.5 shrink-0", quiet ? "text-warn-ink" : "text-muted")} />
              <span>{quiet || behind}</span>
            </p>
          )}

          <Tabs ariaLabel="Company views" className="mt-4" tabs={[
            { key: "trade", label: "Trade" },
            { key: "stock", label: "Stock" },
            { key: "people", label: "People", count: data.people.headcount || undefined },
            { key: "who", label: "Who we trade with" },
            { key: "availability", label: "Availability" },
            { key: "company", label: "The company" },
          ]}>
            {(tab) =>
              tab === "stock" ? <StockTab d={data} currency={currency} canCost={canCost} />
              : tab === "people" ? <PeopleTab d={data} currency={currency} />
              : tab === "who" ? <WhoTab d={data} currency={currency} canCost={canCost} />
              : tab === "availability" ? <AvailabilityTab d={data} />
              : tab === "company" ? <CompanyTab d={data} currency={currency} />
              : <TradeTab d={data} currency={currency} canCost={canCost} unitsYear={unitsYear} />
            }
          </Tabs>
        </>
      )}
    </PageShell>
  );
}

/* ================================================================= trade */

function TradeTab({ d, currency, canCost, unitsYear }:
  { d: Company; currency: string; canCost: boolean; unitsYear: number | null }) {
  const money = (v: number | null) => formatMoney(v ?? 0, currency, { compact: true });
  const rows = d.trade as unknown as Array<Record<string, unknown>>;
  const asOf = d.feed.lastMovementOn;

  const salesSeries = [{ key: "sales", label: "Invoiced sales" }];
  const splitSeries = [
    { key: "trade", label: "Trade shop" },
    { key: "counter", label: "Counter branch" },
  ];
  const buySeries = [
    { key: "sales", label: "Invoiced sales" },
    { key: "purchases", label: "Goods received, at cost" },
  ];

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <ChartCard title="Sales, month by month" className="xl:col-span-2"
        subtitle={`Twenty-four months. ${d.tradeNotes.monthsWithSales} of them carry a figure; the rest are gaps in the feed, not empty months.`}
        asOf={asOf} source="erp" height={300}
        legend={salesSeries}
        summary={chartSummary(rows, "month", salesSeries, { noun: "Sales", format: money })}
        table={tableFromSeries(rows, "month",
          [...salesSeries, { key: "units", label: "Units" }, { key: "lines", label: "Lines" }],
          { xHeader: "Month", xFormat: monthTick })}>
        <SxAreaChart data={rows} xKey="month" xFormat={monthTick}
          series={salesSeries} format={money} height={300} />
      </ChartCard>

      <ChartCard title="Counter against trade"
        subtitle={d.tradeNotes.counter ?? d.tradeNotes.trade ?? "Walk-in counter sales beside sales to trade accounts."}
        asOf={asOf} source="erp" legendKind="swatch" legend={splitSeries}
        empty={d.tradeNotes.counter && d.tradeNotes.trade
          ? { title: "Needs data", description: "This company reports neither a shop nor a branch." }
          : undefined}
        summary={chartSummary(rows, "month", splitSeries, { noun: "The counter and trade split", format: money })}
        table={tableFromSeries(rows, "month", splitSeries, { xHeader: "Month", xFormat: monthTick })}>
        <SxBarChart data={rows} xKey="month" xFormat={monthTick}
          series={splitSeries} format={money} stacked />
      </ChartCard>

      <ChartCard title="What we bought against what we sold"
        subtitle={d.tradeNotes.purchases ?? "Goods received at cost, against invoiced sales."}
        asOf={asOf} source="erp" legend={buySeries}
        empty={canCost ? undefined : { title: "Needs access", description: "Purchases are a cost figure." }}
        summary={chartSummary(rows, "month", buySeries, { noun: "Buying and selling", format: money })}
        table={tableFromSeries(rows, "month", buySeries, { xHeader: "Month", xFormat: monthTick })}>
        <SxAreaChart data={rows} xKey="month" xFormat={monthTick} series={buySeries} format={money} />
      </ChartCard>

      <ChartCard title="Units and lines sold" className="xl:col-span-2"
        subtitle="How much went over the counter, and how many separate demands that was."
        asOf={asOf} source="erp"
        legend={[{ key: "units", label: "Units" }, { key: "lines", label: "Demand lines" }]}
        summary={chartSummary(rows, "month",
          [{ key: "units", label: "Units" }, { key: "lines", label: "Demand lines" }],
          { noun: "Volume", format: (v) => (v === null ? "no data" : formatNumber(v)) })}
        table={tableFromSeries(rows, "month",
          [{ key: "units", label: "Units" }, { key: "lines", label: "Demand lines" }],
          { xHeader: "Month", xFormat: monthTick })}>
        <SxBarChart data={rows} xKey="month" xFormat={monthTick}
          series={[{ key: "units", label: "Units" }, { key: "lines", label: "Demand lines" }]} />
      </ChartCard>

      <Card title="The year in figures" subtitle="Added over the months the feed actually carries.">
        <KeyValueList>
          <KeyValueRow label="Units sold" mono><Units value={unitsYear} /></KeyValueRow>
          <KeyValueRow label="Demand lines" mono><Num value={sumOf(d.trade, "lines", 12)} /></KeyValueRow>
          <KeyValueRow label="Goods received, at cost" mono>
            {canCost ? <Money value={sumOf(d.trade, "purchases", 12)} currency={currency} compact />
              : <span className="text-muted">Costs are not yours to see</span>}
          </KeyValueRow>
          <KeyValueRow label="Margin, last reported month" mono>
            <Pct value={lastReal(d.trade, "marginPct")} alreadyPercent decimals={1} />
          </KeyValueRow>
          <KeyValueRow label="Last month with a figure" mono>
            {d.feed.lastReportedMonth ? formatMonth(d.feed.lastReportedMonth, { long: true })
              : <span className="text-muted">None</span>}
          </KeyValueRow>
        </KeyValueList>
      </Card>

      <Card title="What we are owed" subtitle={d.receivables.note}>
        {d.receivables.reason ? (
          <NeedsData reason={d.receivables.reason} compact />
        ) : (
          <KeyValueList>
            <KeyValueRow label="Owed by these accounts" mono>
              <Money value={d.receivables.exposure} currency={currency} compact /></KeyValueRow>
            <KeyValueRow label="Of that, overdue" mono
              help={d.receivables.overdueReason
                ? <span className="text-[12px] font-normal text-muted">{d.receivables.overdueReason}</span>
                : undefined}>
              <Money value={d.receivables.overdue} currency={currency} compact /></KeyValueRow>
            <KeyValueRow label="Accounts over their limit" mono
              help={d.receivables.overLimitReason
                ? <span className="text-[12px] font-normal text-muted">{d.receivables.overLimitReason}</span>
                : undefined}>
              <Num value={d.receivables.overLimit} /></KeyValueRow>
            <KeyValueRow label="Accounts traded with" mono><Num value={d.receivables.accounts} /></KeyValueRow>
          </KeyValueList>
        )}
      </Card>
    </div>
  );
}

/* ================================================================= stock */

function StockTab({ d, currency, canCost }: { d: Company; currency: string; canCost: boolean }) {
  const siteRows = d.locations as unknown as Array<Record<string, unknown>>;
  const stockAsOf = d.stock.available ? d.stock.asOf : d.feed.lastStockOn;

  const siteSeries = [
    { key: "stockValue", label: "Stock at cost" },
    { key: "salesSixMonths", label: "Sold, six months" },
  ];

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {!d.stock.available ? (
        <Card className="xl:col-span-2"><NeedsData reason={d.stock.reason} /></Card>
      ) : (
        <Card title="What is on the shelf" subtitle={`As the ERP last reported it${d.stock.asOf ? ` on ${formatDateShort(d.stock.asOf)}` : ""}.`}>
          <KeyValueList>
            <KeyValueRow label="Value at cost" mono>
              {canCost ? <Money value={d.stock.costValue} currency={currency} compact />
                : <span className="text-muted">Costs are not yours to see</span>}
            </KeyValueRow>
            <KeyValueRow label="Units on hand" mono><Units value={d.stock.units} /></KeyValueRow>
            <KeyValueRow label="Stock lines" mono><Num value={d.stock.lines} /></KeyValueRow>
            <KeyValueRow label="Lines with nothing on them" mono
              help={<span className="text-[12px] text-muted">A line we keep a shelf for, holding none.</span>}>
              <Num value={d.stock.emptyLines} />
            </KeyValueRow>
            <KeyValueRow label="Lines reading below zero" mono>
              <span className={cx((d.stock.negativeLines ?? 0) > 0 && "font-semibold text-bad-ink")}>
                <Num value={d.stock.negativeLines} />
              </span>
            </KeyValueRow>
          </KeyValueList>
          {d.stock.costReason && <p className="mt-3 text-[12px] text-muted">{d.stock.costReason}</p>}
          {(d.stock.negativeLines ?? 0) > 0 && (
            <p className="mt-2 text-[12px] text-muted">
              A balance below zero is a counting error, and often the same part filed under two
              spellings of its number. Records → &ldquo;One part number, several codes&rdquo; lists them.
            </p>
          )}
        </Card>
      )}

      <ChartCard title="How long it has been sitting"
        subtitle={d.ageing.available
          ? (d.ageing.reconciles === false
              ? `${d.ageing.basis} Shown as a share, not as a balance.`
              : d.ageing.basis)
          : undefined}
        asOf={stockAsOf} source="erp" height={240}
        legendKind="swatch"
        legend={d.ageing.available
          ? d.ageing.rows.map((r, i) => ({ key: r.bucket, label: r.label, slot: i }))
          : undefined}
        empty={d.ageing.available ? undefined : { title: "Needs data", description: d.ageing.reason }}
        summary={d.ageing.available
          ? `Stock by age: ${d.ageing.rows.map((r) => `${r.label}, ${r.units === null ? "no figure" : formatNumber(r.units)} units`).join("; ")}.`
          : undefined}>
        {d.ageing.available && (
          <>
            <SxDonut height={240}
              data={d.ageing.rows.map((r, i) => ({ name: r.label, value: r.units, slot: i }))}
              format={(v) => (v === null ? "no data" : `${formatNumber(v)} units`)} />
            {d.ageing.caveat && (
              <p className="mt-2 text-[12px] leading-relaxed text-muted">{d.ageing.caveat}</p>
            )}
          </>
        )}
      </ChartCard>

      <ChartCard title="Each site: what it holds against what it sells" className="xl:col-span-2"
        subtitle="Stock at cost beside six months of sales, so a shop carrying more than it turns stands out."
        asOf={stockAsOf} source="erp" legendKind="swatch" legend={siteSeries}
        empty={siteRows.length === 0 ? { title: "No sites", description: "This company has no active shop or branch." } : undefined}
        summary={`Stock and sales at each site: ${d.locations.map((l) =>
          `${l.name}, stock ${l.stockValue === null ? "not known" : formatMoney(l.stockValue, currency, { compact: true })}`
          + `, sold ${l.salesSixMonths === null ? "not known" : formatMoney(l.salesSixMonths, currency, { compact: true })}`
        ).join("; ")}.`}
        table={tableFromSeries(siteRows, "name", siteSeries, { xHeader: "Site" })}>
        <SxBarChart data={siteRows} xKey="name" series={siteSeries}
          format={(v) => formatMoney(v ?? 0, currency, { compact: true })} />
      </ChartCard>

      <Card title="Site by site" className="xl:col-span-2" padding="none">
        <DataTable caption="Stock and trade at each site of this company" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Site", priority: 0, sortable: true, sortValue: (r) => r.name, render: (r) => r.name },
            { key: "kindLabel", header: "What it is", priority: 4, render: (r) => r.kindLabel },
            { key: "city", header: "City", priority: 5, render: (r) => r.city ?? <span className="text-muted">Not recorded</span> },
            { key: "stockValue", header: "Stock at cost", priority: 1, numeric: true, sortable: true,
              sortValue: (r) => r.stockValue, render: (r) => <Money value={r.stockValue} currency={currency} compact /> },
            { key: "stockUnits", header: "Units", priority: 2, numeric: true, sortable: true,
              sortValue: (r) => r.stockUnits, render: (r) => <Units value={r.stockUnits} /> },
            { key: "emptyLines", header: "Empty lines", priority: 6, numeric: true, sortable: true,
              sortValue: (r) => r.emptyLines, render: (r) => <Num value={r.emptyLines} /> },
            { key: "fillRate", header: "Fill rate", priority: 3, numeric: true, sortable: true,
              sortValue: (r) => r.fillRate,
              render: (r) => r.fillRate === null
                ? <span className="text-muted" title={r.fillReason ?? "Not known"}>&mdash;</span>
                : <Pct value={r.fillRate} alreadyPercent decimals={1} /> },
          ] as Array<Column<Site>>}
          rows={d.locations} rowKey={(r) => r.code} rowHref={(r) => r.link.href} pageSize={20}
          empty={{ title: "No sites on record", description: "Nothing is filed under this company yet." }} />
      </Card>
    </div>
  );
}

/* ================================================================ people */

function PeopleTab({ d, currency }: { d: Company; currency: string }) {
  const salesmen = d.people.rows.filter((p) => p.isSalesman && p.soldSixMonths !== null);
  const chart = salesmen.map((p) => ({ name: p.name, sold: p.soldSixMonths }));
  const series = [{ key: "sold", label: "Sold, six months" }];

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {d.people.attribution && (
        <p className="sx-card xl:col-span-2 flex items-start gap-2 border border-info/50 p-3 text-[13px] leading-relaxed">
          <TriangleAlert size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-info-ink" aria-hidden="true" />
          <span>{d.people.attribution}</span>
        </p>
      )}

      <ChartCard title="Who sold what" className="xl:col-span-2"
        subtitle="The last six months, for the people the stock lines actually name."
        asOf={d.feed.lastMovementOn} source="erp"
        empty={chart.length === 0
          ? { title: "Needs data",
              description: "No sale in the last six months is filed against a named salesman here." }
          : undefined}
        summary={chart.length === 0 ? "No salesman is named on a stock line here."
          : `Sold in the last six months: ${chart.map((c) =>
              `${c.name}, ${formatMoney(c.sold ?? 0, currency, { compact: true })}`).join("; ")}.`}
        table={tableFromSeries(chart as unknown as Array<Record<string, unknown>>, "name", series, { xHeader: "Salesman" })}>
        <SxBarChart data={chart as unknown as Array<Record<string, unknown>>} xKey="name" series={series}
          format={(v) => formatMoney(v ?? 0, currency, { compact: true })} />
      </ChartCard>

      <Card title="The register" className="xl:col-span-2" padding="none"
        subtitle="Everyone on this company's books who has not left.">
        <DataTable caption="Everyone on this company's register" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Name", priority: 0, sortable: true, sortValue: (r) => r.name, render: (r) => r.name },
            { key: "role", header: "Role", priority: 2, render: (r) => titleise(r.role) },
            { key: "status", header: "Status", priority: 4, render: (r) => <StatusPill kind="employee" status={r.status} /> },
            { key: "locationName", header: "Where", priority: 5,
              render: (r) => r.locationName ?? <span className="text-muted">Not posted to a site</span> },
            { key: "soldSixMonths", header: "Sold, six months", priority: 1, numeric: true, sortable: true,
              sortValue: (r) => r.soldSixMonths,
              render: (r) => r.isSalesman
                ? <Money value={r.soldSixMonths} currency={currency} compact />
                : <span className="text-muted" title="Not a selling role">&mdash;</span> },
            { key: "monthlyTarget", header: "Monthly target", priority: 6, numeric: true, sortable: true,
              sortValue: (r) => r.monthlyTarget,
              render: (r) => <Money value={r.monthlyTarget} currency={currency} compact /> },
            { key: "startedOn", header: "Started", priority: 7,
              render: (r) => r.startedOn ? formatDateShort(r.startedOn) : <span className="text-muted">Not recorded</span> },
          ] as Array<Column<Person>>}
          rows={d.people.rows} rowKey={(r) => r.code} pageSize={25}
          empty={{ title: "Nobody on the register", description: d.people.reason ?? undefined }} />
      </Card>
    </div>
  );
}

/* ================================================= who we trade with */

function WhoTab({ d, currency, canCost }: { d: Company; currency: string; canCost: boolean }) {
  const custRows = d.customers.available ? d.customers.rows : [];
  const share = custRows.slice(0, 8).map((c, i) => ({ name: c.name, value: c.value, slot: i }));

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Their biggest customers" subtitle={d.availability.window} padding="none">
        {!d.customers.available ? (
          <NeedsData reason={d.customers.reason} />
        ) : (
          <DataTable caption="Biggest customers of this company" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
              { key: "value", header: "Invoiced", priority: 1, numeric: true, sortable: true,
                sortValue: (r) => r.value, render: (r) => <Money value={r.value} currency={currency} compact /> },
              { key: "units", header: "Units", priority: 2, numeric: true, sortable: true,
                sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
              { key: "lines", header: "Lines", priority: 3, numeric: true, sortable: true,
                sortValue: (r) => r.lines, render: (r) => <Num value={r.lines} /> },
            ]}
            rows={custRows} rowKey={(r) => r.code} rowHref={(r) => r.link.href} pageSize={12}
            empty={{ title: "No named customer", description: d.customers.reason ?? undefined }} />
        )}
      </Card>

      <ChartCard title="How much of the trade the top accounts are"
        subtitle="The eight biggest, by what they were invoiced."
        asOf={d.feed.lastMovementOn} source="erp" height={260}
        legendKind="swatch"
        legend={share.map((s, i) => ({ key: s.name, label: s.name, slot: i }))}
        empty={share.length === 0
          ? { title: "Needs data", description: d.customers.available
              ? (d.customers.reason ?? "No invoiced line names a customer here.")
              : d.customers.reason }
          : undefined}
        summary={share.length === 0 ? undefined
          : `The eight biggest accounts: ${share.map((s) => `${s.name}, ${formatMoney(s.value ?? 0, currency, { compact: true })}`).join("; ")}.`}>
        <SxDonut data={share} height={260}
          format={(v) => formatMoney(v ?? 0, currency, { compact: true })} />
      </ChartCard>

      <Card title="Who they buy from" className="xl:col-span-2" padding="none"
        subtitle="Taken from the supplier on each part received, because a stock movement does not name one.">
        <DataTable caption="Suppliers this company received goods from" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Supplier", priority: 0, render: (r) => r.name },
            { key: "code", header: "Code", priority: 4, render: (r) => r.code },
            { key: "costValue", header: "Received, at cost", priority: 1, numeric: true, sortable: true,
              sortValue: (r) => r.costValue ?? null,
              render: (r) => canCost ? <Money value={r.costValue} currency={currency} compact />
                : <span className="text-muted" title="Costs are not yours to see">&mdash;</span> },
            { key: "units", header: "Units", priority: 2, numeric: true, sortable: true,
              sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
            { key: "lines", header: "Receipts", priority: 3, numeric: true, sortable: true,
              sortValue: (r) => r.lines, render: (r) => <Num value={r.lines} /> },
          ]}
          rows={d.suppliers.rows} rowKey={(r) => r.code} rowHref={(r) => r.link.href} pageSize={12}
          empty={{ title: "No named supplier", description: d.suppliers.reason ?? undefined }} />
      </Card>
    </div>
  );
}

/* ========================================================== availability */

function AvailabilityTab({ d }: { d: Company }) {
  const a = d.availability;
  const siteRows = d.locations
    .filter((s) => s.fillRate !== null)
    .map((s) => ({ name: s.name, fillRate: s.fillRate }));
  const series = [{ key: "fillRate", label: "Fill rate" }];
  const lost = a.lostByReason.map((r, i) => ({
    name: LOST_SALE_REASONS[r.reason] ?? titleise(r.reason),
    value: r.lines, slot: i,
  }));

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Could we sell it?"
        subtitle={`The shelf as the ERP last reported it${a.shelfAsOf ? ` on ${formatDateShort(a.shelfAsOf)}` : ""}.`}>
        {a.fillRate === null ? (
          <NeedsData reason={a.fillReason ?? "A fill rate cannot be worked out for this company."} compact />
        ) : (
          <ProgressBar label="Parts carried that are actually on the shelf" value={a.fillRate} max={100}
            valueLabel={`${a.fillRate.toFixed(1)}%`}
            tone={a.fillRate >= 95 ? "good" : a.fillRate >= 85 ? "warn" : "bad"} />
        )}
        <KeyValueList className="mt-3">
          <KeyValueRow label="Parts this company carries" mono><Num value={a.carried} /></KeyValueRow>
          <KeyValueRow label="Of those, on the shelf" mono><Num value={a.held} /></KeyValueRow>
          <KeyValueRow label="Lines below their minimum" mono
            help={a.belowMinReason ? <span className="text-[12px] font-normal text-muted">{a.belowMinReason}</span> : undefined}>
            <Num value={a.belowMin} />
          </KeyValueRow>
          <KeyValueRow label="Lines the plan says to order" mono><Num value={a.toOrder} /></KeyValueRow>
          <KeyValueRow label="Of those, critical or high" mono>
            <span className={cx((a.urgent ?? 0) > 0 && "font-semibold text-bad-ink")}><Num value={a.urgent} /></span>
          </KeyValueRow>
        </KeyValueList>
      </Card>

      <ChartCard title="Why the counter turned somebody away"
        subtitle={a.window} asOf={d.feed.lastMovementOn} source="counter" height={260}
        legendKind="swatch"
        legend={lost.map((l, i) => ({ key: l.name, label: l.name, slot: i }))}
        empty={lost.length === 0 ? { title: "Nothing logged", description: a.lostReason ?? undefined } : undefined}
        summary={lost.length === 0 ? undefined
          : `Lost lines by reason: ${lost.map((l) => `${l.name}, ${formatNumber(l.value ?? 0)}`).join("; ")}.`}>
        <SxDonut data={lost} height={260}
          format={(v) => (v === null ? "no data" : `${formatNumber(v)} lines`)} />
      </ChartCard>

      <ChartCard title="Fill rate, site by site" className="xl:col-span-2"
        subtitle="A site that stopped reporting is listed rather than counted as empty."
        asOf={d.stock.available ? d.stock.asOf : d.feed.lastStockOn} source="erp"
        legendKind="swatch" legend={series}
        empty={siteRows.length === 0
          ? { title: "Needs data", description: a.fillReason ?? "No site here reports a balance to measure." }
          : undefined}
        summary={`Fill rate at each site: ${siteRows.map((r) =>
          `${r.name}, ${(r.fillRate ?? 0).toFixed(1)}%`).join("; ")}.`}
        table={tableFromSeries(siteRows as unknown as Array<Record<string, unknown>>, "name", series,
          { xHeader: "Site", format: (v) => (v === null ? "—" : `${v.toFixed(1)}%`) })}>
        <SxBarChart data={siteRows as unknown as Array<Record<string, unknown>>} xKey="name" series={series}
          format={(v) => (v === null ? "no data" : `${v.toFixed(1)}%`)} />
      </ChartCard>

      {d.locations.some((s) => s.fillReason) && (
        <Card title="Sites that cannot be measured" className="xl:col-span-2">
          <ul className="flex flex-col gap-2 text-[13px]">
            {d.locations.filter((s) => s.fillReason).map((s) => (
              <li key={s.code} className="flex flex-col gap-0.5">
                <span className="font-semibold">{s.name}</span>
                <span className="text-muted">{s.fillReason}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/* =========================================================== the company */

function CompanyTab({ d, currency }: { d: Company; currency: string }) {
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="The company">
        <KeyValueList>
          <KeyValueRow label="Trading name">{d.name}</KeyValueRow>
          <KeyValueRow label="Short name">{d.shortName}</KeyValueRow>
          <KeyValueRow label="Code" mono>{d.code}</KeyValueRow>
          <KeyValueRow label="Currency" mono>{currency}</KeyValueRow>
          <KeyValueRow label="Trade licence" mono>
            {d.tradeLicence ?? <span className="text-muted">Not on record</span>}</KeyValueRow>
          <KeyValueRow label="VAT registration" mono>
            {d.vatTrn ?? <span className="text-muted">Not on record</span>}</KeyValueRow>
        </KeyValueList>
      </Card>

      <Card title="Where the figures come from"
        subtitle="The ERP, counter and shipment dates are this company's own. The reorder plan and e-invoicing run once for the whole division.">
        <KeyValueList>
          {d.feed.rows.map((f) => (
            <KeyValueRow key={f.key} label={f.label}>
              <AsOfChip asOf={f.asOf} source={f.source} />
            </KeyValueRow>
          ))}
        </KeyValueList>
        <p className="mt-3 text-[13px] leading-relaxed text-muted">
          {d.feed.reason
            ?? (d.feed.lastMovementOn
              ? `The last stock movement on record is ${formatDateShort(d.feed.lastMovementOn)}. Every figure on this page is worked out up to that day.`
              : "No stock movement has ever come across for this company.")}
        </p>
      </Card>

      <Card title="Sites" className="xl:col-span-2" padding="none">
        <DataTable caption="Every active shop and branch of this company" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Site", priority: 0, render: (r) => r.name },
            { key: "code", header: "Code", priority: 3, render: (r) => r.code },
            { key: "kindLabel", header: "What it is", priority: 1, render: (r) => r.kindLabel },
            { key: "city", header: "City", priority: 2,
              render: (r) => r.city ?? <span className="text-muted">Not recorded</span> },
            { key: "region", header: "Region", priority: 5,
              render: (r) => r.region ?? <span className="text-muted">Not set</span> },
            { key: "openedOn", header: "Opened", priority: 4,
              render: (r) => r.openedOn ? formatDateShort(r.openedOn) : <span className="text-muted">Not recorded</span> },
            { key: "stoppedReportingOn", header: "Still reporting?", priority: 6,
              render: (r) => r.stoppedReportingOn
                ? <span className="text-bad-ink">Stopped {formatDateShort(r.stoppedReportingOn)}</span>
                : r.tracked ? "Yes" : <span className="text-muted">Balance not tracked</span> },
          ] as Array<Column<Site>>}
          rows={d.locations} rowKey={(r) => r.code} rowHref={(r) => r.link.href} pageSize={20}
          empty={{ title: "No sites on record" }} />
      </Card>

      <Card title="What this company is for" className="xl:col-span-2">
        <p className="text-[13px] leading-relaxed">
          {d.shortName} is one of the trading companies in the division. Every figure on this
          page is counted over its own shops and branches only, and over the accounts it has
          actually traded with &mdash; never over a sister company&rsquo;s. If a figure here does
          not match the group board, that is the reason.
        </p>
        <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
          <Truck size={15} strokeWidth={1.8} aria-hidden="true" />
          Goods received are valued at cost, as the ERP posts them. Sales are invoiced value.
        </p>
      </Card>
    </div>
  );
}
