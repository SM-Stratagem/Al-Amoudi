"use client";
import * as React from "react";
import { Search, Wallet } from "lucide-react";
import {
  AsOfChip, Badge, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Money, NeedsData, Num, Pct, ProgressBar, RequirePermission, SearchBox, SelectField, Skeleton,
  Stat, SxBarChart, SxDonut, Tabs, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatMoney, formatMonth, formatNumber, formatDateShort } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

/* ------------------------------------------------------------------ types */

interface Figure { value: number | null; reason: string | null }

interface BookRow {
  code: string; name: string; type: string; tier: string | null; region: string | null;
  status: string; terms: string | null; consignment: boolean; ownerName: string | null;
  creditLimit: number | null; creditUsed: number | null; headroom: number | null;
  tradedValue: number | null; onCreditTerms: boolean;
  overBy: number | null; overLimit: boolean | null; usedPct: number | null;
  band: "over" | "tight" | "watch" | "comfortable" | null;
  overdueValue: number | null; overdueShare: number | null;
  limitReason: string | null; balanceReason: string | null; overdueReason: string | null;
  lastOrderOn: string | null; daysSinceLastOrder: number | null;
  link: { href: string };
}

interface GroupRow {
  label: string; accounts: number; overLimit: number;
  /* null where nobody has sent a balance (or an overdue figure) for a single
     account in the group. A bar of zero height would read "this tier owes us
     nothing"; the chart leaves the gap and the table says so in words. */
  exposure: number | null; balanceKnown: number;
  overdue: number | null; overdueKnown: number;
}

interface Overview {
  available: boolean;
  reason: string | null;
  accounts: {
    total: number; withLimit: number; withBalance: number; withoutLimit: number;
    withoutBalance: number; withoutOverdue: number; excludedNote?: string | null;
  };
  exposure?: Figure;
  limitTotal?: Figure;
  limitCounted?: Figure;
  headroom?: Figure;
  usedPct?: Figure;
  pastLimit?: Figure;
  overLimitAccounts?: Figure;
  overdue?: Figure;
  bands?: Array<{ band: string; label: string; accounts: number; exposure: number }>;
  byTier?: GroupRow[];
  byTerms?: GroupRow[];
  byType?: GroupRow[];
  worst?: BookRow[];
  ageing?: { available: boolean; reason: string };
  asOf: string;
}

interface Book {
  rows: BookRow[];
  total: number;
  counts: { withLimit: number; withoutLimit: number; overLimit: number; overdue: number };
  filters: { tiers: string[]; terms: string[]; types: string[]; regions: string[] };
  asOf: string;
}

interface OneAccount {
  account: BookRow;
  months: string[];
  sales: Array<{ month: string; value: number | null; lines: number; unpricedLines: number }>;
  monthsOfTrade: Figure;
  coresOutstanding: { units: number | null; value: number | null; valueReason: string | null };
  ageing: { available: boolean; reason: string };
  asOf: string;
}

const BAND_TONE: Record<string, "bad" | "warn" | "info" | "good"> = {
  over: "bad", tight: "warn", watch: "info", comfortable: "good",
};

/** Green means "we looked and it is fine". A figure nobody has sent is not
 *  fine, so it gets no colour at all. */
function tone(value: number | null | undefined, bad: "bad" | "warn") {
  if (value === null || value === undefined) return undefined;
  return value > 0 ? bad : "good";
}

/** Two different silences on the twelve-month chart. Nothing bought at all is
 *  a real nought and says so; lines with no selling price on them is a figure
 *  we do not hold, and drawing it as nought would say they bought nothing in a
 *  month they traded all the way through. */
function emptySales(sales: OneAccount["sales"]) {
  if (sales.some((s) => s.value !== null && s.value > 0)) return undefined;
  const unpriced = sales.reduce((a, s) => a + s.unpricedLines, 0);
  if (unpriced > 0) {
    return {
      title: "They have bought, but no line carries a price",
      description: `${formatNumber(unpriced)} sale ${unpriced === 1 ? "line is" : "lines are"} on record against this account `
        + "with no selling price on them, so what they bought cannot be valued. A ledger line carrying the "
        + "price it sold at would fill this chart.",
    };
  }
  return {
    title: "Nothing invoiced to this account",
    description: "No sale is on record against them in the twelve months the figures run to.",
  };
}

/** What the headline figures are actually counted over, said plainly. */
function countedOver(a: Overview["accounts"]): string {
  const base = `Counted over the ${formatNumber(a.withBalance)} ${a.withBalance === 1 ? "account that carries" : "accounts that carry"} both a credit limit and a balance.`;
  const short = a.withLimit - a.withBalance;
  return short === 0
    ? base
    : `${base} ${formatNumber(short)} more ${short === 1 ? "has a limit" : "have a limit"} but no balance on record, and ${short === 1 ? "is" : "are"} left out rather than counted as nought.`;
}

/* ------------------------------------------------------------------- page */

export default function CreditPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "show", "band", "tier", "terms", "over", "overdue", "code"]);
  return (
    <PageShell
      title="The credit book"
      section="Customers"
      subtitle="Who is over, by how much, and where the money sits."
      explain={
        <>
          Every account the ERP has sent a <strong>credit limit</strong> for, with the balance
          against it. An account with <strong>no limit on record is not an account with a
          limit of zero</strong> — it is left out of every total here and counted aloud
          instead. The same goes for an overdue value: where nobody has told us, you will see
          the reason rather than a nil balance.
        </>
      }
      filters={`${values.tab}|${values.q}|${values.show}|${values.band}`}
    >
      <Tabs
        ariaLabel="Credit views"
        tabs={[
          { key: "overview", label: "Overview" },
          { key: "book", label: "The book" },
          { key: "account", label: "One account" },
        ]}
      >
        {(tab) =>
          tab === "book" ? <TheBook values={values} set={set} />
          : tab === "account" ? <OneAccountTab code={values.code} onPick={(v) => set({ code: v })} />
          : <OverviewTab />
        }
      </Tabs>
    </PageShell>
  );
}

/* --------------------------------------------------------------- overview */

function OverviewTab() {
  const { currency } = useAccess();
  const { data, loading, error, refresh } = useSx<Overview>("credit/overview");

  if (loading && !data) return <Skeleton className="h-96 rounded-xl" />;
  if (error) {
    return <Card><EmptyState title="We could not open the credit book" description={error.message} /></Card>;
  }
  if (!data) return null;

  if (!data.available) {
    return (
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" meta={<AsOfChip asOf={data.asOf} source="erp" />}>
          <NeedsData
            reason={data.reason ?? "No credit limit is on record for anybody in view."}
            action={<Button href={sxHref.data({ tab: "feeds" })}>See what the ERP sends</Button>}
          />
        </Card>
        <WhatIsLeftOut accounts={data.accounts} />
      </div>
    );
  }

  const bands = data.bands ?? [];
  const byTier = (data.byTier ?? []).slice(0, 8);
  const money = (v: number | null) => formatMoney(v, currency, { compact: true });

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="grid gap-3 sm:grid-cols-2 xl:col-span-2 xl:grid-cols-4">
        <Stat
          label="Exposure on the book" hero
          value={data.exposure?.value == null ? null : <Money value={data.exposure.value} currency={currency} compact />}
          reason={data.exposure?.reason ?? undefined}
          help={countedOver(data.accounts)}
          asOf={data.asOf} source="erp"
        />
        <Stat
          label="Past the limit"
          value={data.pastLimit?.value == null ? null : <Money value={data.pastLimit.value} currency={currency} compact />}
          reason={data.pastLimit?.reason ?? undefined}
          status={tone(data.pastLimit?.value, "bad")}
          help={`What the accounts over their limit are over by, added up. An account inside its limit adds nothing. ${countedOver(data.accounts)}`}
        />
        <Stat
          label="Accounts over their limit"
          value={data.overLimitAccounts?.value == null ? null : <Num value={data.overLimitAccounts.value} />}
          reason={data.overLimitAccounts?.reason ?? undefined}
          status={tone(data.overLimitAccounts?.value, "warn")}
          help={countedOver(data.accounts)}
          href={sxHref.credit({ tab: "book", over: "1" })}
        />
        <Stat
          label="Overdue"
          value={data.overdue?.value == null ? null : <Money value={data.overdue.value} currency={currency} compact />}
          reason={data.overdue?.reason ?? undefined}
          status={tone(data.overdue?.value, "warn")}
          help={data.overdue?.reason ?? "Money the ERP marks as past its terms."}
        />
      </div>

      <Card title="The book against its limits" subtitle="Everything with a limit on record"
        meta={<AsOfChip asOf={data.asOf} source="erp" />}>
        <ProgressBar
          label="Exposure against the limits on those same accounts"
          value={data.exposure?.value ?? null}
          max={data.limitCounted?.value || 1}
          valueLabel={`${money(data.exposure?.value ?? null)} of ${money(data.limitCounted?.value ?? null)}`}
          tone={data.usedPct?.value == null ? "info"
            : data.usedPct.value > 100 ? "bad" : data.usedPct.value > 90 ? "warn" : "good"}
        />
        <KeyValueList className="mt-3">
          <KeyValueRow label="Limits granted" mono><Money value={data.limitTotal?.value ?? null} currency={currency} /></KeyValueRow>
          <KeyValueRow label="Headroom left" mono>
            {data.headroom?.value === null
              ? <span className="text-muted">{data.headroom.reason}</span>
              : <Money value={data.headroom?.value ?? null} currency={currency} />}
          </KeyValueRow>
          <KeyValueRow label="Share of the limits used" mono>
            {data.usedPct?.value === null
              ? <span className="text-muted">{data.usedPct.reason}</span>
              : <Pct value={data.usedPct?.value ?? null} alreadyPercent decimals={1} />}
          </KeyValueRow>
          <KeyValueRow label="Accounts counted" mono
            help="Accounts carrying both a credit limit and a balance to set against it. Either one missing and the account is left out rather than counted as nought.">
            <Num value={data.accounts.withBalance} />
            <span className="ml-2 text-[12px] text-muted">
              of {formatNumber(data.accounts.total)} in view
            </span>
          </KeyValueRow>
        </KeyValueList>
      </Card>

      <ChartCard
        title="Where the exposure sits" subtitle="By how much of the limit is used"
        asOf={data.asOf} source="erp" height={240} legendKind="swatch"
        legend={bands.map((b, i) => ({ key: b.band, label: b.label, slot: i }))}
        summary={`Exposure by how close each account is to its limit. ${bands.map((b) => `${b.label}: ${formatNumber(b.accounts)} accounts, ${money(b.exposure)}`).join(". ")}.`}
        table={{
          caption: "Exposure by band",
          columns: [
            { key: "label", header: "Band", priority: 0, render: (r) => String(r.label) },
            { key: "accounts", header: "Accounts", priority: 1, numeric: true, render: (r) => formatNumber(Number(r.accounts)) },
            { key: "exposure", header: "Exposure", priority: 2, numeric: true, render: (r) => money(Number(r.exposure)) },
          ],
          rows: bands as unknown as Array<Record<string, unknown>>,
        }}
      >
        <SxDonut
          data={bands.map((b, i) => ({ name: b.label, value: b.exposure, slot: i }))}
          height={240}
          format={(v) => money(v)}
        />
      </ChartCard>

      <ChartCard
        title="Exposure by tier" subtitle="Accounts with a limit on record"
        asOf={data.asOf} source="erp" className="xl:col-span-2" height={260} legendKind="swatch"
        legend={[{ key: "exposure", label: "Exposure" }, { key: "overdue", label: "Overdue" }]}
        empty={byTier.length === 0
          ? { title: "No tier is set on any account", description: "Set a tier on the customer record and this fills in." }
          : byTier.every((t) => t.exposure === null)
            ? { title: "No balance on record in any tier",
                description: "The tiers are set, but nobody has sent a balance for a single account in them, so there is nothing to size the bars by." }
            : undefined}
        summary={`Exposure by tier. ${byTier.map((t) => `${t.label}: ${t.exposure === null ? "no balance on record" : money(t.exposure)} over ${formatNumber(t.accounts)} accounts`).join(". ")}.`}
        table={{
          caption: "Exposure by tier",
          columns: [
            { key: "label", header: "Tier", priority: 0, render: (r) => String(r.label) },
            { key: "accounts", header: "Accounts", priority: 1, numeric: true,
              render: (r) => Number(r.balanceKnown) === Number(r.accounts)
                ? formatNumber(Number(r.accounts))
                : <>{formatNumber(Number(r.balanceKnown))}
                    <span className="ml-1 text-[12px] text-muted">of {formatNumber(Number(r.accounts))} priced</span></> },
            { key: "exposure", header: "Exposure", priority: 2, numeric: true,
              render: (r) => r.exposure === null
                ? <span className="text-muted">Nobody has sent a balance</span>
                : money(Number(r.exposure)) },
            { key: "overdue", header: "Overdue", priority: 4, numeric: true,
              render: (r) => r.overdue === null
                ? <span className="text-muted">Not told</span>
                : money(Number(r.overdue)) },
            { key: "overLimit", header: "Over the limit", priority: 3, numeric: true, render: (r) => formatNumber(Number(r.overLimit)) },
          ],
          rows: byTier as unknown as Array<Record<string, unknown>>,
        }}
      >
        <SxBarChart
          data={byTier as unknown as Array<Record<string, unknown>>}
          xKey="label"
          series={[{ key: "exposure", label: "Exposure" }, { key: "overdue", label: "Overdue" }]}
          format={(v) => money(v)}
          height={260}
        />
      </ChartCard>

      <Card title="Ring these first" subtitle="Furthest past the limit" padding="none" className="xl:col-span-2">
        <DataTable
          caption="Accounts furthest past their credit limit"
          className="border-0 shadow-none"
          columns={worstColumns(currency)}
          rows={data.worst ?? []}
          rowKey={(r) => r.code}
          rowHref={(r) => r.link.href}
          pageSize={10}
          loading={loading}
          onRetry={() => void refresh()}
          hasData
          empty={{ reason: "clear", title: "Nobody is over their limit", description: "Every account with a limit on record is inside it." }}
        />
      </Card>

      <WhatIsLeftOut accounts={data.accounts} />

      <Card title="How old the money is">
        <NeedsData reason={data.ageing?.reason ?? ""} />
      </Card>
    </div>
  );
}

function WhatIsLeftOut({ accounts }: { accounts: Overview["accounts"] }) {
  return (
    <Card title="What is left out, and why"
      subtitle="A missing figure is not a zero">
      <KeyValueList>
        <KeyValueRow label="Accounts in view" mono><Num value={accounts.total} /></KeyValueRow>
        <KeyValueRow label="Carry a credit limit" mono><Num value={accounts.withLimit} /></KeyValueRow>
        <KeyValueRow label="No limit on record" mono
          help="They are left out of every total on this page. A limit nobody has sent is not a limit of zero.">
          <Num value={accounts.withoutLimit} />
        </KeyValueRow>
        <KeyValueRow label="No balance on record" mono><Num value={accounts.withoutBalance} /></KeyValueRow>
        <KeyValueRow label="No overdue figure on record" mono><Num value={accounts.withoutOverdue} /></KeyValueRow>
      </KeyValueList>
      {accounts.excludedNote && <p className="mt-3 text-[12px] text-muted">{accounts.excludedNote}</p>}
    </Card>
  );
}

function worstColumns(currency: string): Array<Column<BookRow>> {
  return [
    { key: "name", header: "Customer", priority: 0, render: (r) => (
        <span className="block"><span className="font-medium">{r.name}</span>
          <span className="block truncate text-[12px] text-muted">{r.code}</span></span>
      ) },
    { key: "creditLimit", header: "Limit", priority: 3, numeric: true, render: (r) => <Money value={r.creditLimit} currency={currency} compact /> },
    { key: "creditUsed", header: "Exposure", priority: 2, numeric: true, render: (r) => <Money value={r.creditUsed} currency={currency} compact /> },
    { key: "overBy", header: "Over by", priority: 1, numeric: true,
      render: (r) => <span className={cx((r.overBy ?? 0) > 0 && "font-semibold text-bad-ink")}>
        <Money value={r.overBy} currency={currency} compact /></span> },
    { key: "overdueValue", header: "Overdue", priority: 4, numeric: true,
      render: (r) => r.overdueValue === null
        ? <span className="text-muted" title={r.overdueReason ?? undefined}>Not told</span>
        : <Money value={r.overdueValue} currency={currency} compact /> },
    { key: "terms", header: "Terms", render: (r) => r.terms ?? <span className="text-muted">Not on record</span> },
    { key: "ownerName", header: "Owner", render: (r) => r.ownerName ?? <span className="text-muted">Nobody</span> },
  ];
}

/* ------------------------------------------------------------- the book */

function TheBook({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency } = useAccess();
  const show = values.show || "with-limit";
  const { data, loading, refreshing, error, refresh } = useSx<Book>("credit/list", {
    q: values.q, show, band: values.band, tier: values.tier, terms: values.terms,
    over: values.over, overdue: values.overdue, limit: 500,
  });

  const customer: Column<BookRow> = {
    key: "name", header: "Customer", priority: 0, sortable: true, sortValue: (r) => r.name,
    render: (r) => (
      <span className="block">
        <span className="font-medium">{r.name}</span>
        <span className="block truncate text-[12px] text-muted">{r.code} · {r.type.replace(/_/g, " ")}</span>
      </span>
    ),
  };

  /* Off the credit book there is no limit, so no headroom and nothing to be
     over. Two different kinds of account land here: one that owes a balance
     on terms nobody has capped, and one no receivables feed has ever reached,
     where the only figure on file is what they have BOUGHT. Each gets its own
     column, because printing trade under a heading that says debt is the
     worst lie this page could tell. */
  const offBookColumns: Array<Column<BookRow>> = [
    customer,
    { key: "creditUsed", header: "Balance owed", priority: 1, numeric: true, sortable: true,
      sortValue: (r) => r.creditUsed,
      render: (r) => r.creditUsed === null
        ? <span className="text-muted" title={r.balanceReason ?? undefined}>Not told</span>
        : <Money value={r.creditUsed} currency={currency} compact /> },
    { key: "tradedValue", header: "Value they have bought", priority: 2, numeric: true, sortable: true,
      sortValue: (r) => r.tradedValue,
      render: (r) => r.tradedValue === null
        ? <span className="text-muted" title="This account is on terms, so what it owes is the figure to read, not what it has bought.">&mdash;</span>
        : <Money value={r.tradedValue} currency={currency} compact /> },
    { key: "terms", header: "Terms", priority: 3, render: (r) => r.terms ?? <span className="text-muted">None agreed</span> },
    { key: "tier", header: "Tier", priority: 5, render: (r) => r.tier ?? <span className="text-muted">Not set</span> },
    { key: "region", header: "Region", priority: 6, render: (r) => r.region ?? <span className="text-muted">Not set</span> },
    { key: "daysSinceLastOrder", header: "Days since last order", priority: 4, numeric: true, sortable: true,
      sortValue: (r) => r.daysSinceLastOrder,
      render: (r) => r.daysSinceLastOrder === null
        ? <span className="text-muted">Never ordered</span>
        : formatNumber(r.daysSinceLastOrder) },
  ];

  const columns: Array<Column<BookRow>> = [
    customer,
    { key: "band", header: "Against the limit", priority: 1, sortable: true, sortValue: (r) => r.usedPct,
      render: (r) => r.band === null
        ? <span className="text-muted" title={r.limitReason ?? r.balanceReason ?? undefined}>Cannot be told</span>
        : <Badge tone={BAND_TONE[r.band]}>{formatNumber(r.usedPct ?? 0)}%</Badge> },
    { key: "creditUsed", header: "Exposure", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.creditUsed,
      render: (r) => r.creditUsed === null
        ? <span className="text-muted" title={r.balanceReason ?? undefined}>Not told</span>
        : <Money value={r.creditUsed} currency={currency} compact /> },
    { key: "creditLimit", header: "Limit", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.creditLimit,
      render: (r) => r.creditLimit === null
        ? <span className="text-muted" title={r.limitReason ?? undefined}>None on record</span>
        : <Money value={r.creditLimit} currency={currency} compact /> },
    { key: "headroom", header: "Headroom", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.headroom,
      render: (r) => r.headroom === null
        ? <span className="text-muted">&mdash;</span>
        : <span className={cx(r.headroom < 0 && "font-semibold text-bad-ink")}>
            <Money value={r.headroom} currency={currency} compact /></span> },
    { key: "overdueValue", header: "Overdue", priority: 5, numeric: true, sortable: true, sortValue: (r) => r.overdueValue,
      render: (r) => r.overdueValue === null
        ? <span className="text-muted" title={r.overdueReason ?? undefined}>Not told</span>
        : <span className={cx(r.overdueValue > 0 && "font-semibold text-warn-ink")}>
            <Money value={r.overdueValue} currency={currency} compact /></span> },
    { key: "terms", header: "Terms", priority: 6, sortable: true, sortValue: (r) => r.terms ?? "",
      render: (r) => r.terms ?? <span className="text-muted">Not on record</span> },
    { key: "daysSinceLastOrder", header: "Days since last order", numeric: true, sortable: true,
      sortValue: (r) => r.daysSinceLastOrder,
      render: (r) => r.daysSinceLastOrder === null
        ? <span className="text-muted" title="No order date on record for this account.">Never ordered</span>
        : <span className={cx(r.daysSinceLastOrder > 90 && "font-semibold text-warn-ink")}>
            {formatNumber(r.daysSinceLastOrder)}</span> },
  ];

  const anyFilter = values.q || values.band || values.tier || values.terms || values.over || values.overdue || values.show;

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
          className="md:min-w-56" placeholder="Search by customer name or code" />
        <SelectField label="Which accounts" value={show} onChange={(e) => set({ show: e.target.value })}
          className="md:w-52"
          options={[
            { value: "with-limit", label: `With a limit (${formatNumber(data?.counts.withLimit ?? 0)})` },
            { value: "no-limit", label: `No limit on record (${formatNumber(data?.counts.withoutLimit ?? 0)})` },
            { value: "all", label: "Every account" },
          ]} />
        <SelectField label="Against the limit" value={values.band} onChange={(e) => set({ band: e.target.value })}
          placeholder="Any" className="md:w-48"
          options={[
            { value: "over", label: "Past the limit" },
            { value: "tight", label: "Within a tenth of it" },
            { value: "watch", label: "Two-thirds used" },
            { value: "comfortable", label: "Well inside" },
          ]} />
        <SelectField label="Tier" value={values.tier} onChange={(e) => set({ tier: e.target.value })}
          placeholder="Every tier" className="md:w-36"
          options={(data?.filters.tiers ?? []).map((t) => ({ value: t, label: t }))} />
        <SelectField label="Terms" value={values.terms} onChange={(e) => set({ terms: e.target.value })}
          placeholder="Any terms" className="md:w-40"
          options={(data?.filters.terms ?? []).map((t) => ({ value: t, label: t }))} />
        <Button size="sm" variant={values.over === "1" ? "primary" : "secondary"}
          onClick={() => set({ over: values.over === "1" ? "" : "1" })}>
          Over the limit ({formatNumber(data?.counts.overLimit ?? 0)})
        </Button>
        <Button size="sm" variant={values.overdue === "1" ? "primary" : "secondary"}
          onClick={() => set({ overdue: values.overdue === "1" ? "" : "1" })}>
          Has overdue money ({formatNumber(data?.counts.overdue ?? 0)})
        </Button>
        {anyFilter && (
          <Button size="sm" variant="ghost"
            onClick={() => set({ q: "", show: "", band: "", tier: "", terms: "", over: "", overdue: "" })}>
            Clear filters
          </Button>
        )}
      </div>

      {show === "no-limit" && (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
          None of these accounts has a credit limit on record, so none of them can be over one
          and none is counted in any total on the Overview &mdash; a limit nobody has sent is
          not a limit of zero. Some still carry a balance on terms nobody has capped. The rest
          have never been reached by a receivables feed at all, and the only figure we hold for
          them is the value of what they have bought, which is trade and not debt. The two are
          different numbers and they are in different columns.
        </p>
      )}
      {show === "all" && (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
          This view mixes accounts on the credit book with accounts that are not on it. Where a
          customer has no limit, no terms and no overdue figure, the exposure column reads
          &ldquo;Not told&rdquo; rather than borrowing the value of what they have bought.
        </p>
      )}

      <DataTable
        caption="Every account and what it owes against its limit"
        columns={show === "no-limit" ? offBookColumns : columns}
        rows={data?.rows}
        rowKey={(r) => r.code}
        rowHref={(r) => r.link.href}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        pageSize={25}
        filtered={Boolean(anyFilter)}
        empty={{ title: "No account on the credit book", description: "Accounts appear here once the receivables export is loaded." }}
        footer={data ? <>Worst first · {formatNumber(data.total)} accounts · as of {formatDateShort(data.asOf)}</> : undefined}
      />
    </>
  );
}

/* ----------------------------------------------------------- one account */

function OneAccountTab({ code, onPick }: { code: string; onPick: (v: string) => void }) {
  const { currency } = useAccess();
  const [typed, setTyped] = React.useState(code);
  React.useEffect(() => setTyped(code), [code]);

  const { data: book } = useSx<Book>("credit/list", { show: "all", limit: 500 });
  const { data, loading, error } = useSx<OneAccount>(code ? "credit/customer" : null, { code });

  const money = (v: number | null) => formatMoney(v, currency, { compact: true });

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Account" value={code} onChange={(e) => onPick(e.target.value)}
          placeholder="Choose an account" className="md:w-80"
          options={(book?.rows ?? []).map((r) => ({ value: r.code, label: `${r.name} (${r.code})` }))} />
        <form className="flex min-w-0 flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); onPick(typed.trim()); }}>
          <div className="relative min-w-0 flex-1">
            <Search size={15} strokeWidth={1.9} aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)}
              placeholder="Or type a customer code" aria-label="Customer code"
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface pl-9 pr-3 text-[13px] md:min-h-[40px]" />
          </div>
          <Button type="submit" variant="primary">Open it</Button>
        </form>
      </div>

      {!code && (
        <Card><EmptyState icon={Wallet} title="Choose an account"
          description="You will see its limit, what it owes against it, what is overdue, and what it has actually bought over the twelve months the figures run to." /></Card>
      )}

      {code && error && <Card><EmptyState title="We could not open that account" description={error.message} /></Card>}
      {code && loading && !data && <Skeleton className="h-80 rounded-xl" />}

      {data && (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card title={data.account.name} subtitle={`${data.account.code} · ${data.account.type.replace(/_/g, " ")}`}
            meta={<AsOfChip asOf={data.asOf} source="erp" />}
            actions={<Button size="sm" href={data.account.link.href}>Open the customer</Button>}>
            {data.account.creditLimit === null ? (
              <NeedsData
                reason={[data.account.limitReason, data.account.balanceReason].filter(Boolean).join(" ")
                  || "No credit limit on record."}
                compact
              />
            ) : (
              <ProgressBar
                label="Exposure against the limit"
                value={data.account.creditUsed}
                max={data.account.creditLimit || 1}
                valueLabel={`${money(data.account.creditUsed)} of ${money(data.account.creditLimit)}`}
                tone={data.account.creditUsed === null ? "info"
                  : data.account.overLimit ? "bad" : (data.account.usedPct ?? 0) > 90 ? "warn" : "good"}
              />
            )}
            <KeyValueList className="mt-3">
              <KeyValueRow label="Headroom" mono>
                {data.account.headroom === null
                  ? <span className="text-muted">Cannot be told</span>
                  : <Money value={data.account.headroom} currency={currency} />}
              </KeyValueRow>
              <KeyValueRow label="Over by" mono>
                {data.account.overBy === null
                  ? <span className="text-muted">Cannot be told</span>
                  : <Money value={data.account.overBy} currency={currency} />}
              </KeyValueRow>
              <KeyValueRow label="Overdue" mono>
                {data.account.overdueValue === null
                  ? <span className="text-muted">{data.account.overdueReason}</span>
                  : <Money value={data.account.overdueValue} currency={currency} />}
              </KeyValueRow>
              {data.account.tradedValue !== null && (
                <KeyValueRow label="Value they have bought" mono
                  help="Worked out from the stock ledger over the period we hold. It is trade, not debt — no receivables feed reaches this account.">
                  <Money value={data.account.tradedValue} currency={currency} />
                </KeyValueRow>
              )}
              <KeyValueRow label="Terms">{data.account.terms ?? <span className="text-muted">Not on record</span>}</KeyValueRow>
              <KeyValueRow label="Tier">{data.account.tier ?? <span className="text-muted">Not set</span>}</KeyValueRow>
              <KeyValueRow label="Owner">{data.account.ownerName ?? <span className="text-muted">Nobody</span>}</KeyValueRow>
              <KeyValueRow label="Last order">
                {data.account.lastOrderOn
                  ? <>{formatDateShort(data.account.lastOrderOn)}
                      {data.account.daysSinceLastOrder !== null && (
                        <span className="ml-2 text-[12px] text-muted">
                          {formatNumber(data.account.daysSinceLastOrder)} days before the last day of figures
                        </span>
                      )}</>
                  : <span className="text-muted">Never</span>}
              </KeyValueRow>
            </KeyValueList>
          </Card>

          <Card title="What the balance means" subtitle="Measured against what they buy">
            <KeyValueList>
              <KeyValueRow label="Months of trade on the book" mono
                help="The balance divided by what they invoice in an average trading month. Four means they owe four months of their own buying.">
                {data.monthsOfTrade.value === null
                  ? <span className="text-muted">{data.monthsOfTrade.reason}</span>
                  : <Num value={data.monthsOfTrade.value} decimals={1} />}
              </KeyValueRow>
              <KeyValueRow label="Share of the balance overdue" mono>
                {data.account.overdueShare === null
                  ? <span className="text-muted">Needs both a balance and an overdue figure.</span>
                  : <Pct value={data.account.overdueShare} alreadyPercent decimals={1} />}
              </KeyValueRow>
              <KeyValueRow label="Cores they still owe us" mono
                help="Old units due back against a reman part. Not money on the credit book, but money all the same.">
                <Num value={data.coresOutstanding.units} />
                {data.coresOutstanding.value !== null && data.coresOutstanding.value > 0 && (
                  <span className="ml-2 text-[12px] text-muted">{money(data.coresOutstanding.value)}</span>
                )}
                {data.coresOutstanding.valueReason && (
                  <span className="ml-2 text-[12px] text-muted">{data.coresOutstanding.valueReason}</span>
                )}
              </KeyValueRow>
              <KeyValueRow label="Consignment">
                {data.account.consignment ? "Yes — we hold stock at their site" : "No"}
              </KeyValueRow>
            </KeyValueList>
            <div className="mt-3">
              <NeedsData reason={data.ageing.reason} compact />
            </div>
          </Card>

          <ChartCard title="What they have bought"
            subtitle={`Invoiced value over the twelve months to ${formatDateShort(data.asOf)}`}
            asOf={data.asOf} source="erp" height={240}
            empty={emptySales(data.sales)}
            legend={[{ key: "value", label: "Invoiced value" }]}
            summary={`Invoiced value over the twelve months to ${formatDateShort(data.asOf)} for ${data.account.name}.`}
            table={{
              caption: "Invoiced value by month",
              columns: [
                { key: "month", header: "Month", priority: 0, render: (r) => formatMonth(String(r.month)) },
                { key: "value", header: "Invoiced", priority: 1, numeric: true,
                  render: (r) => typeof r.value === "number"
                    ? money(r.value)
                    : <span className="text-muted">
                        {formatNumber(Number(r.lines))} {Number(r.lines) === 1 ? "line" : "lines"}, none with a price
                      </span> },
              ],
              rows: data.sales as unknown as Array<Record<string, unknown>>,
            }}
          >
            <SxBarChart
              data={data.sales as unknown as Array<Record<string, unknown>>}
              xKey="month" xFormat={(m) => formatMonth(m)}
              series={[{ key: "value", label: "Invoiced value" }]}
              format={(v) => money(v)}
              height={240}
            />
          </ChartCard>
        </div>
      )}
    </>
  );
}
