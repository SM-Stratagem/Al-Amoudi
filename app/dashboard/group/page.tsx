"use client";
/* The group at a glance — the owner's screen.
 *
 * This is the group's own daily sheet, read from the ERP instead of typed
 * in: one row per salesman, the shop under them, the division under that,
 * and the same columns they keep by hand. The one page that deliberately
 * crosses companies. */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight, TriangleAlert } from "lucide-react";
import {
  AsOfChip, Card, ChartCard, DataTable, EmptyState, Money, Num, Pct,
  ProgressBar, RequirePermission, Segmented, Skeleton, Sparkline, Stat,
  SxAreaChart, SxBarChart, SxDonut, Tabs, cx, type Column, TableDownload,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { SalesByStore } from "@/components/dashboard/SalesByStore";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatDate, formatDateShort, formatNumber, todayIso } from "@/lib/sx/format";

/* ------------------------------------------------------------- the board */

interface Line {
  kind: "person" | "shop" | "company" | "group";
  locationCode: string | null; locationName: string;
  companyCode: string | null; companyName: string | null; brand: string | null;
  salesmanCode: string | null; salesmanName: string | null;
  daySales: number | null; dayPurchases: number | null;
  mtd: number | null; purchasesMtd: number | null;
  lastMonth: number | null; lastMonthSameDays: number | null;
  pctVsLastMonth: number | null; pctVsSameDays: number | null;
  target: number | null; pctOfTarget: number | null; pctOfTargetProRata: number | null;
  purchasePct: number | null; overCap: boolean;
  reason: string | null;
}

interface Board {
  asOf: string; stockAsOf: string; month: string; lastMonth: string;
  dayOfMonth: number; daysInMonth: number;
  rows: Line[];
  shortfall: Array<{ salesmanCode: string | null; name: string | null; locationName: string; amount: number; mtd: number | null; lastMonthSameDays: number | null }>;
  stock: Array<{ locationCode: string; name: string; kind: string; kindLabel?: string; companyCode: string; companyName: string | null; units: number | null; value: number | null; timesSales: number | null; reason: string | null; asOf: string | null }>;
  stockTotal: number | null;
  stockTimesSales: number | null;
  summary: Array<{ locationCode: string; name: string; companyCode: string; companyName: string | null; brand: string | null; salesMtd: number; purchasesMtd: number | null; stockValue: number | null; salesLastMonth: number; salesLastMonthSameDays: number }>;
  /* movedBy and direction are null while there is nothing to compare */
  headline: { movedBy: number | null; direction: string | null; pct: number | null; againstWhat: string };
  /* The last day with a sale on record, and whether there is any at all.
     The board's day defaults to latestDay, not the calendar's today. */
  latestDay: string | null; hasData: boolean;
  /* Whether the ERP is still sending. A shop whose export stopped must say
     so where the zero would otherwise be read as a quiet day. */
  feed: { lastMovementOn: string | null; daysBehind: number | null; stale: boolean; reason: string | null };
  purchases: { mtd: number | null; today: number | null; pctOfSales: number | null; cap: number; overCap: boolean; note: string };
  totals: { daySales: number | null; mtd: number | null; lastMonth: number | null; lastMonthSameDays: number | null; target: number | null };
  note: string;
}

/* ------------------------------------------------ the thirteen-month view */

interface Row {
  code: string; name: string; brand: string | null; markUrl: string | null;
  byMonth: Array<{ month: string; value: number | null }>;
  mtd: number | null; mtdLastMonth: number | null; mtdYearAgo: number | null; dayOfMonth: number;
  sales: number | null; salesLastMonth: number | null; salesYearAgo: number | null;
  lines: number | null; units: number | null;
  stockUnits: number | null; stockValue: number | null;
  marginPct?: number | null;
  fillRate: number | null; fillReason: string | null;
  linesLost: number | null; unitsLost: number | null; lostReason: string | null;
  people: number | null; salesmen: number | null; peopleReason: string | null; salesPerHead: number | null;
  sites: number; branches: number;
  reason: string | null;
}

interface Overview {
  month: string; months: string[]; asOf: string; dayOfMonth: number;
  receivables: { exposure: number | null; overdue: number | null; overLimit: number | null; accounts: number | null; note: string };
  rows: Row[];
}

const shortMonth = (m: string) => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(2, 4)}`;
};

export default function GroupPage() {
  /* The sheet is sales figures from top to bottom, so it asks for the same
     permission the sales pages do. */
  return <RequirePermission anyOf={["sales.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { data, loading, error } = useSx<Board>("owner/board");
  const canCost = can("cost.view");
  const t = data?.totals;
  const h = data?.headline;
  const quiet = (data?.feed?.stale && data.feed.reason) || undefined;
  /* "Sales today" only when the board's day is today; otherwise the label
     names the day, so a figure from the 14th is not read as the 15th. */
  const today = todayIso();
  const dayLabel = !data || data.asOf === today ? "Sales today" : `Sales on ${formatDateShort(data.asOf)}`;

  return (
    <PageShell
      title="The group"
      subtitle="The daily sheet for every shop in the division, read from the ERP."
      breadcrumbs={[{ label: "Overview" }, { label: "The group" }]}
      explain={
        <>
          <p>
            Laid out the way the group&rsquo;s own daily sheet is laid out: one row per
            salesman, the shop under them, the division under that, and the same columns —
            day, month to date, last month, target, purchases.
          </p>
          <p className="mt-2">
            Last month is given <strong>both ways</strong>. &ldquo;Last month&rdquo; is the
            whole month, the column the sheet keeps; <strong>&ldquo;same days&rdquo;</strong>{" "}
            is the honest comparison part-way through a month, and it is the one the headline
            uses. Purchases are goods received at cost, and a shop buying more than the cap
            says is flagged.
          </p>
        </>
      }
      actions={data ? <AsOfChip asOf={data.hasData ? data.asOf : null} source="erp" /> : null}
    >
      {/* the five figures the owner reads first */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Card>
          <Stat hero label={dayLabel} loading={loading}
            value={<Money value={t?.daySales ?? null} currency={currency} compact />}
            reason={quiet}
            help="Everything posted to that day, net of credit notes." />
        </Card>
        <Card>
          <Stat label={data ? `Month to date (${data.dayOfMonth} days)` : "Month to date"} loading={loading}
            value={<Money value={t?.mtd ?? null} currency={currency} compact />}
            reason={quiet}
            delta={h?.pct === null || h?.pct === undefined ? undefined : {
              pct: h.pct / 100,
              vs: "same days last month",
            }} />
        </Card>
        <Card>
          <Stat label="Last month, whole" loading={loading} reason={data && !data.hasData ? quiet : undefined}
            value={<Money value={t?.lastMonth ?? null} currency={currency} compact />}
            help="The full month, which is the column the sheet keeps. A part-run month is not comparable with it until the month is over." />
        </Card>
        <Card>
          <Stat label="Purchases this month" loading={loading}
            value={<Money value={data?.purchases.mtd ?? null} currency={currency} compact />}
            reason={canCost ? quiet : "Purchases are a cost figure."}
            status={quiet || data?.purchases.pctOfSales == null ? undefined : data.purchases.overCap ? "bad" : "good"}
            help={data?.purchases.note} />
        </Card>
        <Card>
          <Stat label="Stock in trade" loading={loading}
            value={<Money value={data?.stockTotal ?? null} currency={currency} compact />}
            asOf={data?.stockAsOf} source="erp"
            reason={canCost ? undefined : "Stock value is a cost figure."}
            help="As on the previous day, which is when the ERP closes." />
        </Card>
      </div>

      {/* The sentence their sheet puts at the top — but only while there is
          something to compare. "Sales gained by AED 0.00" against a month
          with no figures in it is a sentence that says nothing twice. */}
      {quiet && (
        <p className="sx-card mt-3 flex items-start gap-2 border border-warn/50 p-3 text-[13px] leading-relaxed">
          <TriangleAlert size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-warn-ink" aria-hidden="true" />
          <span>{quiet}</span>
        </p>
      )}

      {h && !quiet && h.movedBy !== null && (
        <div className={cx("sx-card mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border p-3",
          h.movedBy >= 0 ? "border-good/45" : "border-bad/55")}>
          <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
            {h.movedBy >= 0
              ? <ArrowUpRight size={17} strokeWidth={2.4} className="text-good" aria-hidden="true" />
              : <ArrowDownRight size={17} strokeWidth={2.4} className="text-bad" aria-hidden="true" />}
            Sales {h.direction} by{" "}
            <span className="sx-tabular"><Money value={Math.abs(h.movedBy)} currency={currency} /></span>
            {h.pct !== null && <span className="font-normal text-muted">({h.pct > 0 ? "+" : ""}{h.pct}%)</span>}
          </p>
          <p className="text-[12.5px] text-muted">against {h.againstWhat}</p>
          {data?.purchases.pctOfSales !== null && data?.purchases.pctOfSales !== undefined && (
            <p className={cx("flex items-center gap-1.5 text-[12.5px] md:ml-auto",
              data.purchases.overCap ? "font-semibold text-bad-ink" : "text-muted")}>
              {data.purchases.overCap && <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />}
              Purchases are {data.purchases.pctOfSales}% of sales
              <span className="opacity-70">· cap {data.purchases.cap}%</span>
            </p>
          )}
          {data?.stockTimesSales !== null && data?.stockTimesSales !== undefined && (
            <p className="text-[12.5px] text-muted">
              Stock is <span className="sx-tabular font-semibold text-ink">{data.stockTimesSales}×</span> a month of sales
            </p>
          )}
        </div>
      )}

      <SalesByStore className="mt-4" />

      <Tabs ariaLabel="Group views" className="mt-4" tabs={[
        { key: "sheet", label: "The daily sheet" },
        { key: "stock", label: "Stock in trade" },
        { key: "charts", label: "Charts" },
      ]}>
        {(tab) =>
          tab === "stock" ? <StockTab data={data} loading={loading} currency={currency} />
          : tab === "charts" ? <ChartsTab board={data} />
          : <SheetTab data={data} loading={loading} error={error} currency={currency} canCost={canCost} />
        }
      </Tabs>

      <p className="mt-4 text-[12px] text-muted">{data?.note}</p>
    </PageShell>
  );
}

/* ==================================================== the daily sheet */

function SheetTab({ data, loading, error, currency, canCost }: {
  data: Board | undefined; loading: boolean; error: unknown; currency: string; canCost: boolean;
}) {
  const sheetRef = React.useRef<HTMLTableElement>(null);
  const [showPeople, setShowPeople] = React.useState(true);
  const rows = (data?.rows ?? []).filter((r) => showPeople || r.kind !== "person");

  const money = (v: number | null) =>
    v === null ? <span className="text-muted">&mdash;</span> : <Money value={v} currency={currency} compact />;

  const pct = (v: number | null, good = 100) =>
    v === null ? <span className="text-muted">&mdash;</span>
      : <span className={cx("sx-tabular", v >= good ? "text-good-ink" : v >= good * 0.8 ? "" : "text-bad-ink")}>{v}%</span>;

  const TONE: Record<Line["kind"], string> = {
    person: "",
    shop: "bg-cream font-semibold",
    company: "bg-brand-soft font-semibold",
    group: "bg-brand-soft font-bold",
  };

  return (
    <>
      <div className="sx-card mb-3 flex flex-wrap items-center gap-3 p-3">
        <Segmented ariaLabel="How much detail" value={showPeople ? "people" : "shops"}
          onChange={(v) => setShowPeople(v === "people")}
          options={[{ value: "people", label: "By salesman" }, { value: "shops", label: "Shops only" }]} />
        <p className="text-[12px] text-muted">
          {data
            ? `Day ${data.dayOfMonth} of ${data.daysInMonth}. "% of target" is month to date against the whole month's target, the way the sheet keeps it; "pro rata" beside it says whether they are on track today.`
            : ""}
        </p>
        <TableDownload table={sheetRef} name="Daily sheet" />
      </div>

      {error ? (
        <Card><EmptyState title="The sheet could not be read"
          description={typeof error === "string" ? error : (error as { message?: string })?.message} /></Card>
      ) : loading && rows.length === 0 ? (
        <Skeleton className="h-[30rem] rounded-xl" />
      ) : (
        <div className="sx-card overflow-hidden p-0">
          <div className="sx-scroll-x">
            <table ref={sheetRef} className="w-full min-w-[66rem] border-collapse text-[13px]">
              <caption className="sx-sr">
                The group&rsquo;s daily sheet: one row per salesman, with shop, company and division totals.
              </caption>
              <thead>
                <tr className="border-b border-line-strong bg-surface text-[11.5px] uppercase tracking-wide text-muted">
                  <th scope="col" className="px-3 py-2 text-left">Where and who</th>
                  <th scope="col" className="px-3 py-2 text-right">Day sales</th>
                  <th scope="col" className="px-3 py-2 text-right">Month to date</th>
                  <th scope="col" className="px-3 py-2 text-right">Last month</th>
                  <th scope="col" className="px-3 py-2 text-right">Same days</th>
                  <th scope="col" className="px-3 py-2 text-right">MTD vs same</th>
                  <th scope="col" className="px-3 py-2 text-right">Target</th>
                  <th scope="col" className="px-3 py-2 text-right">% of target</th>
                  <th scope="col" className="px-3 py-2 text-right">Pro rata</th>
                  {canCost && <th scope="col" className="px-3 py-2 text-right">Purch. today</th>}
                  {canCost && <th scope="col" className="px-3 py-2 text-right">Purch. MTD</th>}
                  {canCost && <th scope="col" className="px-3 py-2 text-right">Purch. %</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.kind}-${r.locationCode ?? ""}-${r.salesmanCode ?? ""}-${i}`}
                    className={cx("border-b border-line", TONE[r.kind])}>
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <span className="flex items-center gap-2">
                        {r.brand && r.kind !== "person" && (
                          <span aria-hidden="true" className="h-4 w-1 shrink-0 rounded-full"
                            style={{ background: r.brand }} />
                        )}
                        <span className={cx("min-w-0", r.kind === "person" && "pl-3")}>
                          <span className={cx("block truncate", r.kind !== "person" && "font-semibold")}>
                            {r.kind === "person" ? r.salesmanName : r.locationName}
                          </span>
                          {r.kind === "person" && (
                            <span className="block text-[11px] text-muted">{r.locationName}</span>
                          )}
                          {r.reason && <span className="block text-[11px] text-warn-ink">{r.reason}</span>}
                        </span>
                      </span>
                    </th>
                    <td className="sx-tabular px-3 py-2 text-right">{money(r.daySales)}</td>
                    <td className="sx-tabular px-3 py-2 text-right">{money(r.mtd)}</td>
                    <td className="sx-tabular px-3 py-2 text-right text-muted">{money(r.lastMonth)}</td>
                    <td className="sx-tabular px-3 py-2 text-right">{money(r.lastMonthSameDays)}</td>
                    <td className="px-3 py-2 text-right">{pct(r.pctVsSameDays)}</td>
                    <td className="sx-tabular px-3 py-2 text-right text-muted">{money(r.target)}</td>
                    <td className="sx-tabular px-3 py-2 text-right text-muted">
                      {r.pctOfTarget === null ? <span>&mdash;</span> : `${r.pctOfTarget}%`}
                    </td>
                    <td className="px-3 py-2 text-right">{pct(r.pctOfTargetProRata)}</td>
                    {canCost && <td className="sx-tabular px-3 py-2 text-right">{money(r.dayPurchases)}</td>}
                    {canCost && <td className="sx-tabular px-3 py-2 text-right">{money(r.purchasesMtd)}</td>}
                    {canCost && (
                      <td className="px-3 py-2 text-right">
                        {r.purchasePct === null ? <span className="text-muted">&mdash;</span> : (
                          <span className={cx("sx-tabular", r.overCap && "font-semibold text-bad-ink")}>
                            {r.purchasePct}%
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* who is behind, and by how much */}
      <Card className="mt-4" title="Sales shortfall"
        subtitle="Against the same days of last month, worst first — the list their sheet keeps beside the table">
        {(data?.shortfall ?? []).length === 0
          ? data && !data.hasData
            ? <EmptyState reason="nodata" compact />
            : <EmptyState reason={data ? "clear" : undefined} title="Nobody is behind"
                description="Every salesman is level with or ahead of the same point last month." compact />
          : (
            <ul className="flex flex-col gap-1.5">
              {(data?.shortfall ?? []).map((s) => {
                const max = Math.max(...(data?.shortfall ?? []).map((x) => x.amount), 1);
                return (
                  <li key={s.salesmanCode ?? s.name} className="relative overflow-hidden rounded-lg border border-line">
                    <span aria-hidden="true" className="absolute inset-y-0 left-0 block bg-bad-soft"
                      style={{ width: `${(s.amount / max) * 100}%` }} />
                    <span className="relative flex min-h-[38px] items-center justify-between gap-2 px-3 py-1.5">
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium">{s.name}</span>
                        <span className="block text-[11px] text-muted">{s.locationName}</span>
                      </span>
                      <span className="sx-tabular shrink-0 text-[13px] font-semibold text-bad-ink">
                        <Money value={s.amount} currency={currency} compact />
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
      </Card>
    </>
  );
}

/* ========================================================= stock in trade */

function StockTab({ data, loading, currency }: { data: Board | undefined; loading: boolean; currency: string }) {
  const stock = data?.stock ?? [];
  const columns: Column<Board["stock"][number]>[] = [
    { key: "name", header: "Shop", priority: 1,
      render: (r) => (
        <span className="min-w-0">
          <span className="block truncate font-semibold">{r.name}</span>
          <span className="block text-[11px] text-muted">{r.companyName ?? r.companyCode} · {r.kindLabel ?? r.kind}</span>
        </span>
      ) },
    { key: "units", header: "Units", priority: 3, numeric: true,
      render: (r) => r.units === null
        ? <span className="text-muted" title={r.reason ?? ""}>Not tracked</span>
        : <Num value={r.units} /> },
    { key: "value", header: "Stock at cost", priority: 1, numeric: true,
      render: (r) => <Money value={r.value} currency={currency} compact /> },
    { key: "timesSales", header: "Months of selling", priority: 2, numeric: true,
      render: (r) => r.timesSales === null ? <span className="text-muted">&mdash;</span>
        : <span className={cx("sx-tabular",
            r.timesSales > 4 ? "text-bad-ink" : r.timesSales > 2.5 ? "text-warn-ink" : "text-good-ink")}>
            {r.timesSales}&times;
          </span> },
  ];

  const maxTimes = Math.max(...stock.map((s) => s.timesSales ?? 0), 1);

  return (
    <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
      <Card title="Stock in trade"
        subtitle={data ? `As on ${formatDate(data.stockAsOf)} — the ERP's close, not this morning` : undefined}>
        <DataTable
          caption="Stock held at each shop, at cost"
          columns={columns} rows={stock} rowKey={(r) => r.locationCode}
          loading={loading} pageSize={12}
          empty={{ title: "No stock on record", description: "No shop reports a tracked balance yet." }}
          footer={
            <span className="flex items-center justify-between gap-3 text-[13px]">
              <span className="font-semibold">Total stock in trade</span>
              <span className="sx-tabular font-semibold">
                <Money value={data?.stockTotal ?? null} currency={currency} />
              </span>
            </span>
          }
        />
      </Card>

      <Card title="How many months the shelf holds"
        subtitle="Stock at cost over a month of selling, at this month's rate">
        <div className="flex flex-col gap-2.5">
          {stock.filter((s) => s.timesSales !== null).map((s) => (
            <ProgressBar key={s.locationCode} label={s.name} value={s.timesSales} max={maxTimes}
              valueLabel={`${s.timesSales}×`}
              tone={(s.timesSales ?? 0) > 4 ? "bad" : (s.timesSales ?? 0) > 2.5 ? "warn" : "good"} />
          ))}
          {stock.every((s) => s.timesSales === null) && (
            <p className="py-6 text-center text-[13px] text-muted">
              Nothing sold this month, so the ratio cannot be worked out.
            </p>
          )}
        </div>
        <p className="mt-3 text-[12px] text-muted">
          The group&rsquo;s own sheet calls this &ldquo;Stock vs Sales (Times)&rdquo;. Four months
          and up is money parked on a shelf; under two and a half is a shop that will run out.
        </p>
      </Card>
    </div>
  );
}

/* ============================================================== the charts */

function ChartsTab({ board }: { board: Board | undefined }) {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["measure"]);
  const measure = values.measure || "sales";
  const { data, loading, error } = useSx<Overview>("companies/overview");
  const rows = data?.rows ?? [];
  const canCost = can("cost.view");
  const summary = board?.summary ?? [];

  const stacked = (data?.months ?? []).map((m) => {
    const out: Record<string, unknown> = { x: shortMonth(m) };
    for (const r of rows) out[r.code] = r.byMonth.find((b) => b.month === m)?.value ?? null;
    return out;
  });
  const series = rows.map((r, i) => ({ key: r.code, label: r.name, color: r.brand ?? undefined, slot: i }));
  const num = (v: number | null) => (v === null ? "—" : formatNumber(v));

  const MEASURES: Record<string, { label: string; get: (r: Row) => number | null; fmt: (v: number | null) => string }> = {
    sales: { label: "Month to date", get: (r) => r.mtd, fmt: num },
    stock: { label: "Stock value", get: (r) => r.stockValue, fmt: num },
    fill: { label: "Fill rate %", get: (r) => r.fillRate, fmt: (v) => (v === null ? "—" : `${v}%`) },
    people: { label: "Sales per head", get: (r) => r.salesPerHead, fmt: num },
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
    { key: "trend", header: "Twelve months", priority: 4,
      render: (r) => <Sparkline points={r.byMonth.slice(0, -1).map((b) => b.value)}
        label={`${r.name} over the last twelve complete months`} /> },
    { key: "mtd", header: "Month to date", priority: 1, numeric: true,
      render: (r) => <Money value={r.mtd} currency={currency} compact /> },
    { key: "change", header: "vs last month", priority: 2, numeric: true,
      render: (r) => {
        const c = r.mtd !== null && r.mtdLastMonth ? ((r.mtd - r.mtdLastMonth) / r.mtdLastMonth) * 100 : null;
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
        ? <span className="text-muted" title={r.fillReason ?? ""}>&mdash;</span>
        : <Pct value={r.fillRate} alreadyPercent decimals={1} /> },
    { key: "linesLost", header: "Turned away", priority: 3, numeric: true,
      /* null is "this counter does not log what it could not fill", which
         is a different thing from a counter that turned nobody away. */
      render: (r) => r.linesLost === null
        ? <span className="sx-tabular text-muted" title={r.lostReason ?? undefined}>—</span>
        : <span className={cx("sx-tabular", r.linesLost > 0 && "text-bad-ink")}>{r.linesLost}</span> },
    { key: "stockValue", header: "Stock value", priority: 2, numeric: true,
      render: (r) => <Money value={r.stockValue} currency={currency} compact /> },
  ];

  return (
    <>
      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Sales against purchases, this month"
          subtitle="Shop by shop. Purchases taller than sales is money going out faster than it comes in."
          height={280}
          legend={[{ key: "sales", label: "Sales", slot: 0 }, { key: "purchases", label: "Purchases", slot: 3 }]}
          summary="Sales and purchases month to date for each shop."
        >
          <SxBarChart
            height={280}
            data={summary.map((s) => ({ x: s.name, sales: s.salesMtd, purchases: s.purchasesMtd }))}
            xKey="x"
            series={[{ key: "sales", label: "Sales", slot: 0 }, { key: "purchases", label: "Purchases", slot: 3 }]}
            format={num}
          />
        </ChartCard>

        <ChartCard
          title="This month against last"
          subtitle="The same days of each, shop by shop"
          height={280}
          legend={[{ key: "now", label: "This month", slot: 0 }, { key: "then", label: "Same days last month", slot: 5 }]}
          summary="Each shop's sales so far this month against the same days of last month."
        >
          <SxBarChart
            height={280}
            data={summary.map((s) => ({ x: s.name, now: s.salesMtd, then: s.salesLastMonthSameDays }))}
            xKey="x"
            series={[{ key: "now", label: "This month", slot: 0 }, { key: "then", label: "Same days last month", slot: 5 }]}
            format={num}
          />
        </ChartCard>

        <ChartCard
          title="Thirteen months, company by company"
          subtitle="Stacked, so the top line is the division. The last column is the month so far."
          height={290}
          loading={loading}
          error={error}
          legend={series}
          legendKind="swatch"
          summary="Monthly sales for each company in the division over the last thirteen months, stacked."
        >
          <SxAreaChart height={290} stacked data={stacked} xKey="x" series={series} format={num} />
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
            data={rows.map((r, i) => ({ name: r.name, value: r.mtd ?? 0, color: r.brand ?? undefined, slot: i }))}
            format={num}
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

      {/* what the division is owed */}
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card>
          <Stat label="Owed to us" loading={loading}
            value={<Money value={data?.receivables.exposure ?? null} currency={currency} compact />}
            help={data?.receivables.note} />
        </Card>
        <Card>
          <Stat label="Of that, overdue" loading={loading}
            value={<Money value={data?.receivables.overdue ?? null} currency={currency} compact />}
            status={data?.receivables.overdue == null ? undefined : data.receivables.overdue > 0 ? "warn" : "good"} />
        </Card>
        <Card>
          <Stat label="Accounts over their limit" loading={loading}
            value={<Num value={data?.receivables.overLimit ?? null} />}
            status={data?.receivables.overLimit == null ? undefined : data.receivables.overLimit > 0 ? "bad" : "good"}
            href="/dashboard/accounts" />
        </Card>
        <Card>
          <Stat label="Open accounts" loading={loading}
            value={<Num value={data?.receivables.accounts ?? null} />}
            href="/dashboard/accounts?view=buying" />
        </Card>
      </div>

      <Card className="mt-4" title="Every company, every measure">
        <DataTable
          caption="Every company in the division for the month so far"
          columns={columns} rows={rows} rowKey={(r) => r.code}
          loading={loading} error={error}
          empty={{ title: "No companies", description: "Nothing has been set up for this group yet." }}
          pageSize={10}
        />
      </Card>
    </>
  );
}
