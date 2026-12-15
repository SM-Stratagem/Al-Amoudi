"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle, Boxes, Building2, Coins, Gauge, Hourglass, ListChecks, PackageCheck, Settings2,
  ShoppingCart, Ship, Store, TrendingDown, Truck, Undo2, Users,
} from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, ErrorState, Money, Num,
  PageHeader, Pct, ProgressBar, RequirePermission, Section, Segmented, Skeleton, Sparkline, Stat,
  StatusPill, SxAreaChart, SxBarChart, SxDonut, Units, cx, chartSummary, tableFromSeries,
  type Column,
} from "@/components/sx";
import { FreshnessStrip, type Feed } from "@/components/dashboard/FreshnessStrip";
import { InsightStrip } from "@/components/dashboard/InsightStrip";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { sxSend, errorMessage } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort, formatMonth, formatMoney, formatNumber, formatPct } from "@/lib/sx/format";
import { greeting } from "@/lib/sx/greeting";
import { sxHref, safeHref } from "@/lib/sx/links";

interface Figure {
  value: number | null; previous?: number | null; unit?: string;
  asOf?: string; source?: string; reason?: string; detail?: string | null;
  sparkline?: Array<number | null>; month?: number | null; unitsLost?: number | null;
  units?: number | null; notReported?: number;
}
interface Today {
  asOf: string;
  freshness: Feed[];
  figures: Record<string, Figure | undefined>;
  salesByMonth: Array<{ month: string; counter: number | null; trade: number | null }>;
}
interface Panels {
  byRegion?: Array<{ region: string; units: number; value: number }>;
  topCustomers?: Array<{ code: string; name: string; value: number; units: number; link: { href: string } }>;
  depotHealth?: Array<{ code: string; name: string; units: number | null; lines: number; emptyLines: number | null; tracked: boolean; reason: string | null; link: { href: string } }>;
  lostByBranch?: Array<{ code: string; name: string; lines: number; units: number; link: { href: string } }>;
  shipmentsByStage?: Array<{ stage: string; count: number }>;
  receivedVsSold?: Array<{ month: string; received: number; sold: number }>;
  fillRateByBranch?: Array<{ code: string; name: string; rate: number | null; carried: number; reason: string | null; link: { href: string } }>;
  myTasks?: Array<{ id: number; title: string; priority: string; status: string; dueOn: string | null; link: { href: string } | null }>;
}

/* which figures each role sees, mirroring Settings -> Dashboard */
const FIGURE_META: Record<string, { label: string; icon: React.ElementType; href: string; help: string; deltaGood?: "up" | "down"; hero?: boolean }> = {
  fill_rate: { label: "Fill rate", icon: Gauge, href: sxHref.fillRate(), deltaGood: "up",
    help: "Of the branches that carry a part, the share that have it on the shelf today. It is the number a customer feels at the counter." },
  counter_sales: { label: "Counter sales this month", icon: ShoppingCart, href: sxHref.sales(), deltaGood: "up", hero: true,
    help: "What actually left the shelf at a branch this month." },
  trade_sales: { label: "Sales to trade accounts", icon: Building2, href: sxHref.customers(), deltaGood: "up",
    help: "What we invoiced to workshops, garages, fleets and dealers." },
  lines_lost: { label: "Lines lost today", icon: TrendingDown, href: sxHref.lostSales(), deltaGood: "down",
    help: "Requests the counter could not fill today, as logged by the person who turned them away." },
  parts_below_min: { label: "Parts below minimum shelf stock", icon: Boxes, href: sxHref.msl({ tab: "below" }), deltaGood: "down",
    help: "Where a shelf holds less than the minimum set for it." },
  reorder_now: { label: "Reorder now", icon: PackageCheck, href: sxHref.reorder(), deltaGood: "down",
    help: "Lines the plan says to order today." },
  parts_at_risk: { label: "Parts at risk", icon: AlertTriangle, href: sxHref.priority({ list: "reorder_now" }), deltaGood: "down",
    help: "Parts that will run out before a new order can arrive." },
  orders_vor: { label: "Orders needing VOR", icon: Truck, href: sxHref.replenishment(), deltaGood: "down",
    help: "Lines where sea would arrive too late, so air is advised." },
  late_shipments: { label: "Late shipments", icon: Ship, href: sxHref.shipments({ stage: "late" }), deltaGood: "down",
    help: "Orders past the date we work out for them and not marked received." },
  arriving_week: { label: "Arriving this week", icon: Ship, href: sxHref.shipments(), deltaGood: "up",
    help: "Orders due in the next seven days." },
  units_to_receive: { label: "Units to receive", icon: PackageCheck, href: sxHref.shipments(), deltaGood: "up",
    help: "What is still outstanding on open orders." },
  customers_no_order: { label: "Customers with no order this month", icon: Users, href: sxHref.accounts(), deltaGood: "down",
    help: "Accounts that have not bought anything this month." },
  customers_attention: { label: "Customers needing attention", icon: Users, href: sxHref.accounts(), deltaGood: "down",
    help: "Accounts ordering less than they used to, or dormant." },
  over_credit: { label: "Customers over credit limit", icon: Coins, href: sxHref.credit({ over: "1" }), deltaGood: "down",
    help: "Accounts whose exposure is past the limit on their record." },
  cores_outstanding: { label: "Cores outstanding", icon: Undo2, href: sxHref.returns({ tab: "cores" }), deltaGood: "down",
    help: "Old units customers still owe us against a rebuilt part." },
  returns_rate: { label: "Returns rate", icon: Undo2, href: sxHref.returns(), deltaGood: "down",
    help: "What comes back as a share of what we sell." },
  stock_value: { label: "Stock value", icon: Coins, href: sxHref.stock({ tab: "overview" }), deltaGood: "up",
    help: "What the stock on hand cost us. Parts with no cost on record are left out and said so." },
  my_open_tasks: { label: "My open tasks", icon: Settings2, href: sxHref.tasks(), deltaGood: "down",
    help: "Work assigned to you that is not finished." },
  my_overdue_tasks: { label: "My overdue tasks", icon: Hourglass, href: sxHref.tasks({ tab: "mine" }), deltaGood: "down",
    help: "Work past its due date." },
  tasks_due_today: { label: "Due today", icon: Hourglass, href: sxHref.tasks(), deltaGood: "down",
    help: "Work due before the end of today." },
};

/* What each role's home holds. Keyed by the role on the sign-in, which is
   the one place this product does that: a home is a choice of what to put
   first, not a permission, and every figure is still permission-checked on
   the server. The keys used to be an older set (depot, branch, finance...)
   that matched nobody, so accounts and the super owner got three figures. */
interface Home {
  figures: string[];
  /** Sales by store, main store against branch, per company. */
  byStore?: boolean;
  /** The top of the priority lists. */
  actions?: boolean;
}
const OWNER_HOME: Home = {
  figures: ["fill_rate", "counter_sales", "stock_value", "lines_lost", "reorder_now", "over_credit"],
  byStore: true, actions: true,
};
const HOMES: Record<string, Home> = {
  owner: OWNER_HOME,
  super_owner: OWNER_HOME,
  developer: OWNER_HOME,
  /* The money: what the stock is worth, what was sold and on what terms,
     who owes us and what came back. */
  accounts: { figures: ["stock_value", "trade_sales", "counter_sales", "over_credit", "returns_rate", "cores_outstanding"] },
  /* What to order, what is late, what was lost. */
  ops: { figures: ["reorder_now", "parts_at_risk", "late_shipments", "lines_lost", "units_to_receive", "fill_rate"], actions: true },
};
const DEFAULT_HOME: Home = { figures: ["fill_rate", "counter_sales", "trade_sales"] };

/* Main store / Branch / All, sent as `?location=main|branch`: the scope
   key the server reads on every page that splits by store (audit E6), so
   Home and Sales filter the same way. */
const STORE_KINDS = [
  { value: "", label: "All stores" },
  { value: "main", label: "Main stores" },
  { value: "branch", label: "Branches" },
];

export default function TodayPage() {
  const { can, loading } = useAccess();
  const router = useRouter();
  /* Today is the business's morning. Somebody whose work is the people
     starts on People; somebody whose sign-in is only their own day starts
     on their own workplace. */
  const elsewhere = loading || can("dashboard.view") ? null
    : can("hr.view") ? "/dashboard/hr"
    : can("self.service") ? "/dashboard/me"
    : null;
  React.useEffect(() => { if (elsewhere) router.replace(elsewhere); }, [elsewhere, router]);
  if (elsewhere) return null;
  return <RequirePermission perm="dashboard.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { me, scoped, scopeLabel, currency, can, canAny } = useAccess();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const region = sp.get("region") ?? "";
  const branch = sp.get("branch") ?? "";
  const location = sp.get("location") ?? "";
  const home = HOMES[me?.role ?? ""] ?? DEFAULT_HOME;

  const { data, error, loading, refreshing, refresh } =
    useSx<Today>("today", { region, branch, location }, { poll: 30_000 });
  const { data: panels } = useSx<Panels>("today/panels", { region, branch, location }, { poll: 60_000 });
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>("stock/locations");
  const { data: prefs } = useSx<{ hidden: string[] }>("today/prefs");

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(sp.toString());
    if (v) next.set(k, v); else next.delete(k);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const hidden = new Set(prefs?.hidden ?? []);
  /* A panel is as fresh as the feed under it. Dating them all "today" put
     "up to date" on a chart drawn from stock last reported six weeks ago,
     two inches below a strip saying that feed was behind. And a feed that
     has never arrived has no date at all: falling back to today's put a
     green "as of today" on panels with nothing in them. */
  const feedAsOf = (source: string) =>
    data?.freshness?.find((f) => f.source === source)?.asOf ?? null;
  const togglePanel = async (panel: string) => {
    await sxSend("PUT", "today/prefs", { panel, hidden: !hidden.has(panel) });
    mutateSx("today/prefs");
  };

  const figures = home.figures
    .filter((k) => k !== "stock_value" || can("cost.view"))
    .map((k) => ({ key: k, meta: FIGURE_META[k], f: data?.figures?.[k] }))
    .filter((x) => x.meta)
    /* The big figure leads: on a phone it takes a row of its own, and in
       second place it left the first card alone on its row. */
    .sort((a, b) => Number(Boolean(b.meta.hero)) - Number(Boolean(a.meta.hero)));

  /* Nothing has been loaded at all: no sales in any month and no ERP feed.
     Only judged on the unfiltered view — a filter can empty it honestly. */
  const filtered = Boolean(region || branch || location);
  const noData = !filtered && data !== undefined
    && !data.freshness?.find((f) => f.source === "erp")?.asOf
    && !(data.salesByMonth ?? []).some((m) => (m.counter ?? 0) !== 0 || (m.trade ?? 0) !== 0);

  if (error && !data) {
    return (
      <>
        <PageHeader title="Today" />
        <div className="sx-card"><ErrorState message={error} onRetry={() => void refresh()} /></div>
      </>
    );
  }

  /* Main stores ('store') and branches, never the internal store rooms. */
  const stores = (locations?.rows ?? []).filter((l) =>
    location === "main" ? l.kind === "store" : location === "branch" ? l.kind === "branch" : l.kind === "store" || l.kind === "branch");
  const regions = [...new Set((locations?.rows ?? []).map((l) => l.region).filter(Boolean))] as string[];

  return (
    <>
      <PageHeader
        title={greeting(me?.name, new Date().getHours())}
        subtitle={
          <>
            {me?.roleLabel}
            {scoped ? <> · Showing: <span className="font-medium text-ink">{scopeLabel}</span></> : null}
          </>
        }
        meta={data ? <FreshnessStrip rows={data.freshness} /> : <Skeleton className="h-6 w-64" />}
        actions={
          <>
            {can("lostsale.capture") && (
              <Button variant="primary" size="sm" icon={TrendingDown} href={sxHref.lostSales({ tab: "capture" })}>
                Log a lost sale
              </Button>
            )}
            <Button size="sm" href={sxHref.priority()}>Priority lists</Button>
          </>
        }
      />

      {noData && (
        <p role="status" className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
          {canAny(["data.upload", "data.manage"]) ? (
            <>
              No data yet. <Link href="/dashboard/data" className="sx-focus rounded font-semibold underline">Upload an ERP export in the Data Centre</Link>, or connect Wisdom.
            </>
          ) : "No data has been loaded yet."}
        </p>
      )}

      <InsightStrip page="/dashboard" filters={`${region}|${branch}|${location}`} />

      {/* ---------------- filters ---------------- */}
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <div className="min-w-0">
          <span className="mb-1 block text-[12px] font-semibold">Stores</span>
          <Segmented ariaLabel="Which stores" options={STORE_KINDS} value={location}
            onChange={(v) => {
              const next = new URLSearchParams(sp.toString());
              if (v) next.set("location", v); else next.delete("location");
              next.delete("branch");
              const qs = next.toString();
              router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
            }} />
        </div>
        {/* One region is not a choice, so the filter waits for a second. */}
        {regions.length > 1 && (
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[12px] font-semibold">Region</span>
            <select value={region} onChange={(e) => setParam("region", e.target.value)}
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
              <option value="">Every region</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        )}
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-[12px] font-semibold">Store</span>
          <select value={branch} onChange={(e) => setParam("branch", e.target.value)}
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
            <option value="">Every store</option>
            {stores.map((b) => (
              <option key={b.code} value={b.code}>{b.name}{b.kind === "store" ? " (main store)" : " (branch)"}</option>
            ))}
          </select>
        </label>
        {filtered && (
          <Button size="sm" variant="ghost" onClick={() => router.replace(pathname, { scroll: false })}>
            Clear filters
          </Button>
        )}
      </div>

      {home.byStore && can("sales.view") && <SalesByStore currency={currency} />}

      {/* ---------------- key figures ---------------- */}
      {/* Two to a row on a phone: one a row was a thousand pixels for six
          numbers. The big one keeps a row of its own. */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        {figures.map(({ key, meta, f }) => {
          /* A figure is no newer than the feed it is drawn from. When that
             feed has never arrived, a 0 is not "none lost" or "nobody over
             their limit" — it is nothing known yet, and says so. */
          const feed = data?.freshness?.find((x) => x.source === f?.source);
          const unfed = feed !== undefined && !feed.asOf;
          const value = unfed ? null : f?.value ?? null;
          const prev = unfed ? null : f?.previous ?? null;
          const delta = value !== null && prev !== null && prev !== 0
            ? { pct: (value - prev) / prev, vs: "vs last month" }
            : undefined;
          const unit = f?.unit;
          const rendered = value === null ? null
            : unit === "money" ? <Money value={value} currency={currency} compact />
            : unit === "%" ? <Pct value={value} alreadyPercent decimals={1} />
            : <Units value={value} />;
          return (
            <Stat
              key={key}
              label={meta.label}
              icon={meta.icon}
              value={rendered}
              reason={unfed ? "Nothing has been loaded for this yet."
                : f?.reason ?? (value === null ? "Nothing has been loaded for this yet." : undefined)}
              delta={delta}
              deltaGood={meta.deltaGood}
              help={<>{meta.help}{f?.detail ? <><br /><br />{f.detail}</> : null}</>}
              href={meta.href}
              /* Dated by its own feed, and only when it has a figure: a card
                 with nothing on it is not "as of" any day. */
              asOf={value === null ? undefined : f?.asOf}
              source={value === null ? undefined : f?.source}
              loading={loading || data === undefined}
              hero={meta.hero}
              /* Half a phone is narrow: the date chip wraps rather than
                 running out of the card. */
              className={cx("[&_.sx-chip]:whitespace-normal", meta.hero && "col-span-2 sm:col-span-1")}
              sparkline={
                f?.sparkline && value !== null
                  ? <Sparkline points={f.sparkline} label={meta.label} tone="info" width={120} />
                  : undefined
              }
            />
          );
        })}
      </div>

      {home.actions && <NeedsAction noData={noData} />}

      {/* ---------------- panels ---------------- */}
      <Section
        title="What is going on"
        description="Turn any of these off for yourself with the button on its corner."
        className="mb-4"
      />

      <div className="grid gap-4 xl:grid-cols-2">
        {!hidden.has("sales") && (
          <ChartCard
            title="Counter and trade sales"
            subtitle="Thirteen months"
            asOf={feedAsOf("erp")}
            source="erp"
            loading={loading}
            refreshing={refreshing}
            legend={[{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }]}
            summary={chartSummary(data?.salesByMonth ?? [], "month", [
              { key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }],
              { noun: "Sales", format: (v) => formatMoney(v, currency, { compact: true }) })}
            table={tableFromSeries(data?.salesByMonth ?? [], "month",
              [{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }],
              { xHeader: "Month", xFormat: (m) => formatMonth(m), format: (v) => formatMoney(v, currency) })}
            actions={<PanelToggle panel="sales" hidden={false} onToggle={togglePanel} />}
            empty={!loading && (data?.salesByMonth ?? []).length === 0 ? { title: "No sales on record yet" } : undefined}
          >
            <SxAreaChart
              data={(data?.salesByMonth ?? []) as unknown as Array<Record<string, unknown>>}
              xKey="month"
              xFormat={(m) => formatMonth(m)}
              series={[{ key: "counter", label: "Counter sales" }, { key: "trade", label: "Sales to trade accounts" }]}
              format={(v) => formatMoney(v, currency, { compact: true })}
            />
          </ChartCard>
        )}

        {!hidden.has("fillrate") && (
          <Card title="Fill rate by branch" subtitle="Worst first"
            meta={<AsOfChip asOf={feedAsOf("erp")} source="erp" />}
            actions={<PanelToggle panel="fillrate" hidden={false} onToggle={togglePanel} />}
            refreshing={refreshing}>
            {!panels?.fillRateByBranch ? <Skeleton className="h-40" />
              : panels.fillRateByBranch.length === 0
                ? <EmptyState title="No branch carries a part yet" description="Fill rate needs stock history to measure." compact />
                : (
                  <ul className="flex flex-col gap-2.5">
                    {[...panels.fillRateByBranch]
                      .sort((a, b) => (a.rate ?? 999) - (b.rate ?? 999))
                      .slice(0, 8)
                      .map((b) => (
                        <li key={b.code}>
                          {b.rate === null ? (
                            <div className="flex items-start justify-between gap-2 text-[13px]">
                              <Link href={safeHref(b.link) ?? "#"} className="sx-focus truncate rounded font-medium hover:text-brand-deep hover:underline">{b.name}</Link>
                              <span className="shrink-0 text-right text-[12px] text-muted">{b.reason ?? "Needs data"}</span>
                            </div>
                          ) : (
                            <ProgressBar
                              label={b.name}
                              value={b.rate}
                              max={100}
                              valueLabel={`${b.rate.toFixed(0)}%`}
                              tone={b.rate >= 90 ? "good" : b.rate >= 80 ? "warn" : "bad"}
                            />
                          )}
                        </li>
                      ))}
                  </ul>
                )}
          </Card>
        )}

        {!hidden.has("depots") && (
          <Card title="Stock health by main store" padding="none"
            meta={<AsOfChip asOf={feedAsOf("erp")} source="erp" />}
            actions={<PanelToggle panel="depots" hidden={false} onToggle={togglePanel} />}>
            <DataTable
              caption="Stock health by main store"
              className="border-0 shadow-none"
              columns={[
                { key: "name", header: "Main store", priority: 0, render: (r) => r.name },
                { key: "units", header: "Units", priority: 1, numeric: true, sortable: true,
                  sortValue: (r) => r.units,
                  render: (r) => r.tracked ? <Units value={r.units} compact /> :
                    <span className="text-muted" title={r.reason ?? ""}>Not tracked</span> },
                { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
                { key: "empty", header: "Empty", priority: 3, numeric: true,
                  render: (r) => r.emptyLines === null ? <span className="text-muted">—</span> : <Num value={r.emptyLines} /> },
              ] as Array<Column<NonNullable<Panels["depotHealth"]>[number]>>}
              rows={panels?.depotHealth}
              rowKey={(r) => r.code}
              rowHref={(r) => safeHref(r.link)}
              loading={!panels}
              pageSize={6}
              empty={{ title: "No main store has stock on record" }}
            />
          </Card>
        )}

        {!hidden.has("lost") && (
          <Card title="Lost sales this week" subtitle="Requests the counter could not fill"
            meta={<AsOfChip asOf={feedAsOf("counter")} source="counter" />}
            actions={<PanelToggle panel="lost" hidden={false} onToggle={togglePanel} />}
            padding="none">
            <DataTable
              caption="Lost sales by branch this week"
              className="border-0 shadow-none"
              columns={[
                { key: "name", header: "Branch", priority: 0, render: (r) => r.name },
                { key: "lines", header: "Lines", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.lines, render: (r) => <Num value={r.lines} /> },
                { key: "units", header: "Units", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
              ] as Array<Column<NonNullable<Panels["lostByBranch"]>[number]>>}
              rows={panels?.lostByBranch}
              rowKey={(r) => r.code}
              rowHref={(r) => safeHref(r.link)}
              loading={!panels}
              pageSize={6}
              empty={{ title: "Nothing was turned away this week", description: "Either every request was filled, or nobody logged one." }}
            />
          </Card>
        )}

        {can("sales.view") && !hidden.has("customers") && (
          <Card title="Top customers" subtitle="Last three months" padding="none"
            meta={<AsOfChip asOf={feedAsOf("erp")} source="erp" />}
            actions={<PanelToggle panel="customers" hidden={false} onToggle={togglePanel} />}>
            <DataTable
              caption="Top customers"
              className="border-0 shadow-none"
              columns={[
                { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
                { key: "value", header: "Sales", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.value,
                  render: (r) => <Money value={r.value} currency={currency} compact /> },
                { key: "units", header: "Units", priority: 2, numeric: true, render: (r) => <Units value={r.units} compact /> },
              ] as Array<Column<NonNullable<Panels["topCustomers"]>[number]>>}
              rows={panels?.topCustomers}
              rowKey={(r) => r.code}
              rowHref={(r) => safeHref(r.link)}
              loading={!panels}
              pageSize={6}
              empty={{ title: "No customer has bought anything yet" }}
            />
          </Card>
        )}

        {!hidden.has("received") && (
          <ChartCard
            title="Received against sold"
            subtitle="Is stock building or draining?"
            asOf={feedAsOf("erp")}
            source="erp"
            loading={!panels}
            legend={[{ key: "received", label: "Received" }, { key: "sold", label: "Sold" }]}
            legendKind="swatch"
            summary={chartSummary(panels?.receivedVsSold ?? [], "month",
              [{ key: "received", label: "Received" }, { key: "sold", label: "Sold" }], { noun: "Units" })}
            table={tableFromSeries(panels?.receivedVsSold ?? [], "month",
              [{ key: "received", label: "Received" }, { key: "sold", label: "Sold" }],
              { xHeader: "Month", xFormat: (m) => formatMonth(m) })}
            actions={<PanelToggle panel="received" hidden={false} onToggle={togglePanel} />}
          >
            <SxBarChart
              data={(panels?.receivedVsSold ?? []) as unknown as Array<Record<string, unknown>>}
              xKey="month"
              xFormat={(m) => formatMonth(m)}
              series={[{ key: "received", label: "Received" }, { key: "sold", label: "Sold" }]}
            />
          </ChartCard>
        )}

        {!hidden.has("region") && (
          <ChartCard
            title="Where the demand is"
            subtitle="Last three months, by region"
            asOf={feedAsOf("erp")}
            source="erp"
            loading={!panels}
            height={240}
            legendKind="swatch"
            legend={(panels?.byRegion ?? []).map((r, i) => ({ key: r.region, label: r.region, slot: i }))}
            summary={`Units by region over the last three months. ${(panels?.byRegion ?? []).map((r) => `${r.region}: ${formatNumber(r.units)}`).join(", ")}.`}
            table={{
              caption: "Units by region",
              columns: [
                { key: "region", header: "Region", priority: 0, render: (r) => String(r.region) },
                { key: "units", header: "Units", priority: 1, numeric: true, render: (r) => formatNumber(Number(r.units)) },
              ],
              rows: (panels?.byRegion ?? []) as unknown as Array<Record<string, unknown>>,
            }}
            actions={<PanelToggle panel="region" hidden={false} onToggle={togglePanel} />}
            empty={(panels?.byRegion ?? []).length === 0 && panels ? { title: "No demand on record" } : undefined}
          >
            <SxDonut
              data={(panels?.byRegion ?? []).map((r, i) => ({ name: r.region, value: r.units, slot: i }))}
              height={240}
            />
          </ChartCard>
        )}

        {!hidden.has("tasks") && (
          <Card title="My tasks" subtitle="What is on your plate" padding="none"
            actions={
              <>
                <Button size="sm" variant="ghost" href={sxHref.tasks()}>See all</Button>
                <PanelToggle panel="tasks" hidden={false} onToggle={togglePanel} />
              </>
            }>
            {!panels ? <div className="p-4"><Skeleton className="h-28" /></div>
              : (panels.myTasks ?? []).length === 0
                ? <EmptyState title="Nothing assigned to you" description="When somebody gives you a task it will appear here." compact />
                : (
                  <ul className="divide-y divide-line">
                    {(panels.myTasks ?? []).map((t) => (
                      <li key={t.id} className="flex items-center gap-2 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <Link href={sxHref.tasks({ id: t.id })} className="sx-focus block truncate rounded text-[13px] font-medium hover:text-brand-deep hover:underline">
                            {t.title}
                          </Link>
                          <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted">
                            <StatusPill kind="priority" status={t.priority} />
                            {t.dueOn && <span>due {formatDateShort(t.dueOn)}</span>}
                          </p>
                        </div>
                        <Button size="sm" onClick={async () => {
                          try {
                            await sxSend("PUT", "tasks", { id: t.id, action: "complete" });
                            toast.success("Task completed");
                            mutateSx("today/panels");
                            mutateSx("tasks");
                          } catch (e) { toast.error(errorMessage(e)); }
                        }}>Done</Button>
                      </li>
                    ))}
                  </ul>
                )}
          </Card>
        )}
      </div>
    </>
  );
}

function PanelToggle({ panel, hidden, onToggle }:
  { panel: string; hidden: boolean; onToggle: (p: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onToggle(panel)}
      className={cx("sx-focus sx-tap rounded px-1.5 py-1 text-[11px] text-muted hover:bg-cream hover:text-ink")}
      title="Hide this panel for yourself"
    >
      {hidden ? "Show" : "Hide"}
    </button>
  );
}

/* ------------------------------------------------------ sales by store */

interface StoreSales { sales: number | null; prevSales: number | null; margin: number | null }
interface BySalesStore {
  from: string; to: string; prevFrom: string; prevTo: string;
  hasData: boolean; latestDay: string | null;
  companies: Array<{
    code: string; name: string;
    stores: Array<StoreSales & { code: string; name: string; kind: "main" | "branch" }>;
    total: StoreSales;
  }>;
  group: StoreSales;
}

/** "+12%" against the same days last period, or nothing when there is nothing to set it against. */
function Change({ now, prev }: { now: number | null; prev: number | null }) {
  if (now === null || prev === null || prev === 0) return null;
  const pct = (now - prev) / prev;
  return (
    <span className={cx("sx-tabular text-[12px] font-semibold", pct > 0 ? "text-good-ink" : pct < 0 ? "text-bad-ink" : "text-muted")}>
      {formatPct(pct, { signed: true })}
    </span>
  );
}

/**
 * The owner's daily sheet in one card: each company's main store against
 * its branch, this month to the latest day with sales, against the same
 * days of last month. Main store and branch are named as such, so nobody has
 * to know which shop name is which. The full sheet is The group.
 */
function SalesByStore({ currency }: { currency: string }) {
  const { data, error, refresh } = useSx<BySalesStore>("sales/by-store");
  const waiting = (
    <EmptyState icon={Store} title="Sales by store appears once sales data arrives" compact />
  );
  return (
    <Card
      title="Sales by store"
      subtitle={data?.hasData
        ? `${formatDateShort(data.from)} to ${formatDateShort(data.to)}, against ${formatDateShort(data.prevFrom)} to ${formatDateShort(data.prevTo)}`
        : "Main store and branch, per company"}
      meta={data?.hasData ? <AsOfChip asOf={data.latestDay} source="erp" /> : undefined}
      actions={<Button size="sm" variant="ghost" href="/dashboard/group">Group daily sheet</Button>}
      className="mb-4"
    >
      {/* Not "loading" but "nothing yet": before the first request is even
          sent there is no answer, and that must not read as an empty one. */}
      {!data && !error ? <Skeleton className="h-32" />
        /* Not found means the server has no such read yet; any other failure
           can be tried again. Either way the rest of the morning still loads. */
        : error && !data ? (error.status === 404 ? waiting : <ErrorState message={error} onRetry={() => void refresh()} compact />)
        : !data?.hasData ? waiting
        : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {data.companies.map((c) => (
              <section key={c.code} aria-label={c.name} className="min-w-0">
                <h3 className="mb-1.5 truncate text-[14px] font-semibold">
                  <Link href={`/dashboard/companies/${encodeURIComponent(c.code)}`} className="sx-focus rounded hover:text-brand-deep hover:underline">
                    {c.name}
                  </Link>
                </h3>
                <ul className="divide-y divide-line text-[13px]">
                  {c.stores.map((st) => (
                    <li key={st.code} className="flex items-center justify-between gap-2 py-1.5">
                      <span className="min-w-0">
                        <span className="block font-medium">{st.kind === "main" ? "Main store" : "Branch"}</span>
                        <span className="block truncate text-[12px] text-muted">{st.name}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        {st.sales === null
                          ? <span className="text-muted">No data yet</span>
                          : <span className="sx-tabular block font-semibold"><Money value={st.sales} currency={currency} compact /></span>}
                        <Change now={st.sales} prev={st.prevSales} />
                      </span>
                    </li>
                  ))}
                  {c.stores.length > 1 && (
                    <li className="flex items-center justify-between gap-2 py-1.5">
                      <span className="font-semibold">Total</span>
                      <span className="shrink-0 text-right">
                        {c.total.sales === null
                          ? <span className="text-muted">No data yet</span>
                          : <span className="sx-tabular block font-bold"><Money value={c.total.sales} currency={currency} compact /></span>}
                        <Change now={c.total.sales} prev={c.total.prevSales} />
                      </span>
                    </li>
                  )}
                </ul>
              </section>
            ))}
          </div>
        )}
    </Card>
  );
}

/* --------------------------------------------------------- needs action */

interface PriorityList { key: string; label: string; help: string; total: number; critical: number; high: number }

/** The top of the priority lists: the five with the most that is urgent. */
function NeedsAction({ noData }: { noData: boolean }) {
  const { data, error, refresh } = useSx<{ rows: PriorityList[] }>("priority/lists");
  const top = (data?.rows ?? [])
    .filter((r) => r.total > 0)
    .sort((a, b) => b.critical - a.critical || b.high - a.high || b.total - a.total)
    .slice(0, 5);
  return (
    <Card title="Needs action" subtitle="The longest of the priority lists" padding="none" className="mb-4"
      actions={<Button size="sm" variant="ghost" href={sxHref.priority()}>All lists</Button>}>
      {!data && !error ? <div className="p-4"><Skeleton className="h-24" /></div>
        : error && !data ? <ErrorState message={error} onRetry={() => void refresh()} compact />
        : top.length === 0 ? (
          /* "Nothing to do" is only true once there is something to judge. */
          noData
            ? <EmptyState icon={ListChecks} title="Nothing to act on until data arrives" compact />
            : <EmptyState icon={ListChecks} title="Nothing needs action" description="Every priority list is empty." compact />
        ) : (
          <ul className="divide-y divide-line">
            {top.map((r) => (
              <li key={r.key}>
                <Link href={sxHref.priority({ list: r.key })}
                  className="sx-focus flex min-h-[44px] items-center justify-between gap-3 px-4 py-2.5 hover:bg-cream">
                  <span className="min-w-0 truncate text-[13px] font-medium">{r.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {r.critical > 0 && <StatusPill kind="severity" status="critical" />}
                    <span className="sx-tabular text-[13px] font-semibold"><Num value={r.total} /></span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}
