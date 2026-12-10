"use client";
/* The group at a glance — the owner's screen.
 *
 * The one page that deliberately crosses companies. Everything else answers
 * for whatever the switcher is set to; this answers for all of them at once,
 * so the owner can see which company is carrying the division and which is
 * not, in a shape that can be read from across a desk. */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import {
  AsOfChip, Card, ChartCard, DataTable, Money, Num, Pct, ProgressBar,
  RequirePermission, Segmented, Sparkline, Stat, SxAreaChart, SxBarChart, SxDonut,
  cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";

interface Row {
  code: string; name: string; brand: string | null; markUrl: string | null;
  byMonth: Array<{ month: string; value: number | null }>;
  mtd: number | null; mtdLastMonth: number | null; mtdYearAgo: number | null; dayOfMonth: number;
  sales: number | null; salesLastMonth: number | null; salesYearAgo: number | null;
  lines: number | null; units: number | null;
  stockUnits: number | null; stockValue: number | null;
  marginPct?: number | null;
  fillRate: number | null; fillReason: string | null;
  linesLost: number; unitsLost: number | null;
  people: number; salesmen: number; salesPerHead: number | null;
  sites: number; branches: number;
  reason: string | null;
}

interface Data {
  month: string;
  months: string[];
  asOf: string;
  dayOfMonth: number;
  receivables: { exposure: number | null; overdue: number | null; overLimit: number | null; accounts: number | null; note: string };
  groupByMonth: Array<{ month: string; value: number; lines: number; costValue?: number }>;
  rows: Row[];
}

const shortMonth = (m: string) => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(2, 4)}`;
};

export default function GroupPage() {
  return <RequirePermission anyOf={["dashboard.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["measure"]);
  const measure = values.measure || "sales";
  const { data, loading, error } = useSx<Data>("companies/overview");
  const rows = data?.rows ?? [];
  const canCost = can("cost.view");

  const sum = (pick: (r: Row) => number | null) =>
    rows.length === 0 || rows.every((r) => pick(r) === null)
      ? null
      : rows.reduce((a, r) => a + (pick(r) ?? 0), 0);

  /* Month to date, against the same days of the months before it. */
  const groupSales = sum((r) => r.mtd);
  const groupPrev = sum((r) => r.mtdLastMonth);
  const groupYear = sum((r) => r.mtdYearAgo);
  const days = data?.dayOfMonth ?? 0;
  const groupStock = sum((r) => r.stockValue);
  const groupPeople = rows.reduce((a, r) => a + r.people, 0);
  const groupLost = rows.reduce((a, r) => a + r.linesLost, 0);
  const groupSites = rows.reduce((a, r) => a + r.sites, 0);

  /* A weighted fill rate, not an average of averages: a company with one
     branch would otherwise pull the group's number around as much as one
     with four. */
  const fillWeighted = (() => {
    const withFill = rows.filter((r) => r.fillRate !== null);
    if (withFill.length === 0) return null;
    const totalSites = withFill.reduce((a, r) => a + r.sites, 0);
    if (totalSites === 0) return null;
    return withFill.reduce((a, r) => a + (r.fillRate ?? 0) * r.sites, 0) / totalSites;
  })();

  const delta = (now: number | null, then: number | null) =>
    now === null || then === null || then === 0 ? null : ((now - then) / Math.abs(then)) * 100;

  const change = (r: Row) => delta(r.mtd, r.mtdLastMonth);

  /* the stacked chart: one key per company, one row per month */
  const stacked = (data?.months ?? []).map((m) => {
    const out: Record<string, unknown> = { x: shortMonth(m) };
    for (const r of rows) out[r.code] = r.byMonth.find((b) => b.month === m)?.value ?? null;
    return out;
  });
  const series = rows.map((r, i) => ({ key: r.code, label: r.name, color: r.brand ?? undefined, slot: i }));

  const MEASURES: Record<string, { label: string; get: (r: Row) => number | null; fmt: (v: number | null) => string }> = {
    sales: { label: "Month to date", get: (r) => r.mtd, fmt: (v) => (v === null ? "—" : formatNumber(v)) },
    stock: { label: "Stock value", get: (r) => r.stockValue, fmt: (v) => (v === null ? "—" : formatNumber(v)) },
    fill: { label: "Fill rate %", get: (r) => r.fillRate, fmt: (v) => (v === null ? "—" : `${v}%`) },
    people: { label: "Sales per head", get: (r) => r.salesPerHead, fmt: (v) => (v === null ? "—" : formatNumber(v)) },
  };
  const active = MEASURES[measure] ?? MEASURES.sales;

  const columns: Column<Row>[] = [
    {
      key: "name", header: "Company", priority: 1,
      render: (r) => (
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="h-6 w-1.5 shrink-0 rounded-full"
            style={r.brand ? { background: r.brand } : undefined} />
          {r.markUrl && <img src={r.markUrl} alt="" width={22} height={22} className="h-[22px] w-[22px] shrink-0 rounded object-cover" />}
          <span className="min-w-0">
            <span className="block truncate font-semibold">{r.name}</span>
            <span className="block text-[11px] text-muted">{r.sites} shop{r.sites === 1 ? "" : "s"} · {r.people} people</span>
          </span>
        </span>
      ),
    },
    {
      /* complete months only: a sparkline that ends on a half-run month
         draws a cliff that is the calendar, not the trade */
      key: "trend", header: "Twelve months", priority: 4,
      render: (r) => <Sparkline points={r.byMonth.slice(0, -1).map((b) => b.value)}
        label={`${r.name} over the last twelve complete months`} />,
    },
    { key: "mtd", header: "Month to date", priority: 1, numeric: true,
      render: (r) => <Money value={r.mtd} currency={currency} compact /> },
    { key: "change", header: "vs last month", priority: 2, numeric: true,
      render: (r) => {
        const c = change(r);
        if (c === null) return <Pct value={null} />;
        return <span className={cx("sx-tabular", c < 0 ? "text-bad-ink" : "text-good-ink")}>
          {c > 0 ? "+" : ""}{c.toFixed(1)}%
        </span>;
      } },
    { key: "yoy", header: "vs a year ago", priority: 5, numeric: true,
      render: (r) => {
        const c = delta(r.mtd, r.mtdYearAgo);
        if (c === null) return <Pct value={null} />;
        return <span className={cx("sx-tabular", c < 0 ? "text-bad-ink" : "text-good-ink")}>
          {c > 0 ? "+" : ""}{c.toFixed(1)}%
        </span>;
      } },
    ...(canCost ? [{
      key: "marginPct", header: "Margin", priority: 3, numeric: true,
      render: (r: Row) => <Pct value={r.marginPct ?? null} alreadyPercent decimals={1} />,
    } as Column<Row>] : []),
    { key: "fillRate", header: "Fill rate", priority: 2, numeric: true,
      render: (r) => r.fillRate === null
        ? <span className="text-muted" title={r.fillReason ?? ""}>—</span>
        : <Pct value={r.fillRate} alreadyPercent decimals={1} /> },
    { key: "linesLost", header: "Turned away", priority: 3, numeric: true,
      render: (r) => <span className={cx("sx-tabular", r.linesLost > 0 && "text-bad-ink")}>{r.linesLost}</span> },
    { key: "lines", header: "Lines", priority: 5, numeric: true, render: (r) => <Num value={r.lines} /> },
    { key: "stockValue", header: "Stock value", priority: 2, numeric: true,
      render: (r) => <Money value={r.stockValue} currency={currency} compact /> },
    { key: "salesPerHead", header: "Per head", priority: 4, numeric: true,
      render: (r) => <Money value={r.salesPerHead} currency={currency} compact /> },
  ];

  return (
    <PageShell
      title="The group"
      subtitle="Every company in the division, side by side, for the month so far."
      breadcrumbs={[{ label: "Overview" }, { label: "The group" }]}
      explain={
        <>
          <p>
            One row per trading company, the same measures for each. The sales figure is
            <strong> month to date against the same days of the month before</strong>, never a
            part-run month set beside a whole one. A company that has not reported shows a
            dash and the reason rather than a zero, because the two mean opposite things.
          </p>
          <p className="mt-2">
            The group fill rate is weighted by how many shops each company runs, so a
            single-branch company cannot pull the division&rsquo;s number around.
          </p>
        </>
      }
      actions={data?.asOf ? <AsOfChip asOf={data.asOf} source="erp" /> : null}
    >
      {/* the figures the owner reads first */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Card>
          <Stat hero label={days ? `Month to date (${days} days)` : "Sales this month"} loading={loading}
            value={<Money value={groupSales} currency={currency} compact />}
            delta={{
              pct: delta(groupSales, groupPrev) === null ? null : (delta(groupSales, groupPrev) as number) / 100,
              vs: "same days last month",
            }} />
        </Card>
        <Card>
          <Stat label="Against last year" loading={loading}
            help={`The same ${days} days of the same month last year, so the comparison is like for like.`}
            value={<Pct value={delta(groupSales, groupYear)} alreadyPercent decimals={1} signed />}
            status={(delta(groupSales, groupYear) ?? 0) >= 0 ? "good" : "bad"} />
        </Card>
        <Card>
          <Stat label="Fill rate" loading={loading}
            value={<Pct value={fillWeighted} alreadyPercent decimals={1} />}
            status={fillWeighted === null ? undefined : fillWeighted >= 92 ? "good" : fillWeighted >= 85 ? "warn" : "bad"}
            help="Of everything our shops choose to carry, how much is actually on the shelf." />
        </Card>
        <Card>
          <Stat label="Stock value" loading={loading}
            value={<Money value={groupStock} currency={currency} compact />}
            reason={canCost ? undefined : "Stock value needs cost access."} />
        </Card>
        <Card>
          <Stat label="Turned away" loading={loading} value={<Num value={groupLost} />}
            status={groupLost > 0 ? "bad" : "good"}
            help="Requests the counter could not fill this month, across the division." />
        </Card>
        <Card>
          <Stat label="People" loading={loading} value={<Num value={groupPeople} />}
            help={`${groupSites} shops across ${rows.length} companies.`} />
        </Card>
      </div>

      {/* what the division is owed — one account per customer, not per company */}
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card>
          <Stat label="Owed to us" loading={loading}
            value={<Money value={data?.receivables.exposure ?? null} currency={currency} compact />}
            help={data?.receivables.note} />
        </Card>
        <Card>
          <Stat label="Of that, overdue" loading={loading}
            value={<Money value={data?.receivables.overdue ?? null} currency={currency} compact />}
            status={(data?.receivables.overdue ?? 0) > 0 ? "warn" : "good"} />
        </Card>
        <Card>
          <Stat label="Accounts over their limit" loading={loading}
            value={<Num value={data?.receivables.overLimit ?? null} />}
            status={(data?.receivables.overLimit ?? 0) > 0 ? "bad" : "good"}
            href="/dashboard/accounts" />
        </Card>
        <Card>
          <Stat label="Open accounts" loading={loading}
            value={<Num value={data?.receivables.accounts ?? null} />}
            href="/dashboard/customers" />
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <ChartCard
          title="Thirteen months, company by company"
          subtitle="Stacked, so the top line is the division. The last column is the month so far and is still filling up."
          height={290}
          loading={loading}
          error={error}
          legend={series}
          legendKind="swatch"
          summary="Monthly sales for each company in the division over the last thirteen months, stacked."
        >
          <SxAreaChart
            height={290} stacked
            data={stacked}
            xKey="x"
            series={series}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>

        <ChartCard
          title="Share of the month so far"
          subtitle="Who is carrying the division right now"
          height={290}
          loading={loading}
          summary="Each company's share of the division's sales this month."
        >
          <SxDonut
            height={290}
            data={rows.map((r, i) => ({
              name: r.name,
              value: r.mtd ?? 0,
              color: r.brand ?? undefined,
              slot: i,
            }))}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>
      </div>

      <ChartCard
        className="mt-4"
        title="Side by side"
        subtitle="One measure at a time, so the comparison is honest"
        height={260}
        loading={loading}
        actions={
          <Segmented ariaLabel="Which measure" value={measure} onChange={(v) => set({ measure: v })}
            options={[
              { value: "sales", label: "Sales" },
              { value: "stock", label: "Stock" },
              { value: "fill", label: "Fill rate" },
              { value: "people", label: "Per head" },
            ]} />
        }
        summary={`${active.label} for each company in the division.`}
      >
        <SxBarChart
          height={260}
          data={rows.map((r) => ({ x: r.name, y: active.get(r) }))}
          xKey="x"
          series={[{ key: "y", label: active.label, slot: 0 }]}
          format={active.fmt}
        />
      </ChartCard>

      {/* a card per company, for the owner who wants the shape not the table */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => {
          const c = change(r);
          return (
            <Card key={r.code} className="overflow-hidden">
              <span aria-hidden="true" className="-mx-4 -mt-4 mb-3 block h-1.5"
                style={r.brand ? { background: r.brand } : undefined} />
              <div className="flex items-center gap-2">
                {r.markUrl && <img src={r.markUrl} alt="" width={26} height={26} className="h-[26px] w-[26px] rounded object-cover" />}
                <p className="min-w-0 truncate text-[14px] font-semibold">{r.name}</p>
              </div>
              <p className="mt-2 flex items-baseline gap-2">
                <span className="sx-tabular text-[22px] font-semibold leading-none">
                  <Money value={r.mtd} currency={currency} compact />
                </span>
                {c !== null && (
                  <span className={cx("flex items-center gap-0.5 text-[12px] font-semibold",
                    c >= 0 ? "text-good-ink" : "text-bad-ink")}>
                    {c >= 0 ? <ArrowUpRight size={13} strokeWidth={2.4} /> : <ArrowDownRight size={13} strokeWidth={2.4} />}
                    {Math.abs(c).toFixed(1)}%
                  </span>
                )}
              </p>
              <div className="mt-3 flex flex-col gap-2">
                <ProgressBar label="Fill rate" value={r.fillRate} max={100}
                  valueLabel={r.fillRate === null ? "—" : `${r.fillRate}%`}
                  tone={r.fillRate === null ? "info" : r.fillRate >= 92 ? "good" : r.fillRate >= 85 ? "warn" : "bad"} />
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
                <dt className="text-muted">Shops</dt><dd className="sx-tabular text-right font-medium">{r.sites}</dd>
                <dt className="text-muted">People</dt><dd className="sx-tabular text-right font-medium">{r.people}</dd>
                <dt className="text-muted">Turned away</dt>
                <dd className={cx("sx-tabular text-right font-medium", r.linesLost > 0 && "text-bad-ink")}>{r.linesLost}</dd>
                {canCost && (<>
                  <dt className="text-muted">Margin</dt>
                  <dd className="sx-tabular text-right font-medium"><Pct value={r.marginPct ?? null} alreadyPercent decimals={1} /></dd>
                </>)}
              </dl>
              {r.reason && <p className="mt-2 text-[11.5px] text-muted">{r.reason}</p>}
            </Card>
          );
        })}
      </div>

      <Card className="mt-4" title="Every company, every measure">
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
