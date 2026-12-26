"use client";
/* Daily sales by salesman.
 *
 * The sheet a store manager wants at the end of the day: who sold what,
 * against yesterday, against target — and who sold nothing, which is the row
 * that actually needs a conversation. */
import * as React from "react";
import { Info } from "lucide-react";
import {
  AsOfChip, Card, DataTable, EmptyState, Money, Num, Pct, RequirePermission,
  Stat, StoreKindFilter, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { todayIso } from "@/lib/sx/format";

interface Row {
  code: string | null; name: string; companyCode: string | null; locationCode: string | null;
  locationName: string | null; homeLocationCode: string | null; homeLocationName: string | null; status: string | null; lines: number; units: number | null; value: number | null;
  costValue: number | null; marginPct: number | null; tickets: number | null;
  valueYesterday: number | null; monthlyTarget: number | null;
}
interface Quiet { code: string; name: string; locationCode: string | null; locationName: string | null }

export default function SalesmenPage() {
  return <RequirePermission anyOf={["sales.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["date", "tab", "stores"]);
  const date = values.date || "";
  const { data, loading, error } = useSx<{
    date: string; previousDate: string; rows: Row[]; quiet: Quiet[];
    /* Set when this company's ERP never names a salesman on a line. */
    attribution: string | null;
    totals: { lines: number; value: number | null; units: number | null; people: number };
    /* With no date asked for, the server picks the last day with sales. */
    latestDay: string | null; hasData: boolean; dayPosted: boolean;
  }>("salesmen/daily", { date: date || undefined, stores: values.stores });
  /* "today" only when the day shown is today; otherwise the day is named */
  const isToday = !data || data.date === todayIso();
  const dayWord = isToday ? "today" : "that day";

  const rows = data?.rows ?? [];
  const showCost = can("cost.view");

  const columns: Column<Row>[] = [
    { key: "name", header: "Salesman", priority: 1,
      render: (r) => (
        <span>
          <span className="block font-semibold">{r.name}</span>
          <span className="block text-[11px] text-muted">
            {r.locationName ?? "—"}
            {r.homeLocationCode && r.locationCode !== r.homeLocationCode ? ` · usually at ${r.homeLocationName}` : ""}
          </span>
        </span>
      ) },
    { key: "value", header: isToday ? "Sold today" : "Sold", priority: 1, numeric: true,
      render: (r) => <Money value={r.value} currency={currency} /> },
    { key: "vsYesterday", header: "vs day before", priority: 3, numeric: true,
      render: (r) => {
        if (r.value === null || r.valueYesterday === null || r.valueYesterday === 0) return <Pct value={null} />;
        const c = ((r.value - r.valueYesterday) / r.valueYesterday) * 100;
        return <span className={cx("sx-tabular", c < 0 ? "text-bad-ink" : "text-good-ink")}>
          {c > 0 ? "+" : ""}{c.toFixed(0)}%
        </span>;
      } },
    { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
    { key: "units", header: "Units", priority: 4, numeric: true, render: (r) => <Num value={r.units} /> },
    ...(showCost ? [{
      key: "marginPct", header: "Margin", priority: 3, numeric: true,
      render: (r: Row) => <Pct value={r.marginPct} alreadyPercent decimals={1} />,
    } as Column<Row>] : []),
    { key: "monthlyTarget", header: "Monthly target", priority: 5, numeric: true,
      render: (r) => <Money value={r.monthlyTarget} currency={currency} compact /> },
  ];

  return (
    <PageShell
      title="Daily sales by salesman"
      subtitle="Who sold what on the day, and who did not."
      breadcrumbs={[{ label: "Sales" }, { label: "By salesman" }]}
      explain={
        <>
          <p>
            Read straight off the day&rsquo;s movements. A sale counts on the day it was
            invoiced; a credit note is netted off the person who made the sale, so a
            return does not quietly land on somebody else.
          </p>
          <p className="mt-2">
            A salesman is an employee, not a login — most of the sales staff never sign in
            here, and attributing sales to accounts would have missed them.
          </p>
        </>
      }
      actions={data?.date ? <AsOfChip asOf={data.date} source="erp" /> : null}
    >
      {data?.attribution && (
        <p className="sx-card mb-3 flex items-start gap-2 border border-warn/50 p-3 text-[13px] leading-relaxed">
          <Info size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-warn-ink" aria-hidden="true" />
          <span>{data.attribution}</span>
        </p>
      )}

      <Card className="mb-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[12px] font-medium text-muted md:w-56">
            Day
            {/* the latest day with sales is the furthest it goes: a later day
                has nothing posted yet */}
            <input type="date" value={data?.date ?? ""} max={data?.latestDay ?? data?.date}
                   onChange={(e) => set({ date: e.target.value })}
                   className="sx-focus min-h-[44px] rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink" />
          </label>
          <StoreKindFilter value={values.stores} onChange={(v) => set({ stores: v })} />
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card><Stat label={isToday ? "Sold today" : "Sold that day"}
          value={data && !data.dayPosted ? null : <Money value={data?.totals.value ?? null} currency={currency} compact />}
          reason={data && !data.hasData ? "No sales have been loaded yet." : "That day has not been posted yet."}
          loading={loading} /></Card>
        <Card><Stat label="Lines" value={<Num value={data?.totals.lines ?? null} />} loading={loading} /></Card>
        <Card><Stat label="Units" value={<Num value={data?.totals.units ?? null} />} loading={loading} /></Card>
        <Card><Stat label="Salesmen who sold" value={<Num value={data?.totals.people ?? null} />} loading={loading} /></Card>
      </div>

      <Card className="mt-3" title="The day">
        <DataTable
          caption="Sales by salesman for the chosen day"
          columns={columns}
          rows={rows}
          rowKey={(r) => `${r.code ?? r.name}|${r.locationCode ?? ""}`}
          loading={loading}
          error={error}
          hasData={data?.hasData}
          empty={data?.attribution
            ? { title: "Not split by salesman", description: data.attribution }
            : data && !data.dayPosted
              ? { title: "That day is not posted yet", description: "The ERP has sent sales up to the day before. Pick an earlier day." }
              : { title: "Nothing sold that day", description: "No sale has been recorded for this day." }}
          pageSize={25}
        />
      </Card>

      <Card className="mt-3" title={`Sold nothing ${dayWord}`}
            subtitle="On duty, with no sale recorded. Worth a word rather than a report.">
        {(data?.quiet ?? []).length === 0
          ? data && !data.hasData
            ? <EmptyState reason="nodata" compact />
            : data && (!data.dayPosted || data.attribution)
              ? <EmptyState title="Nothing to read for that day"
                  description={data.attribution ?? "That day has not been posted yet, so nobody can be said to have sold nothing."} compact />
              : <EmptyState reason={data ? "clear" : undefined} title="Everybody sold something"
                  description={`Every salesman on duty has at least one sale ${dayWord}.`} compact />
          : (
            <ul className="flex flex-wrap gap-2">
              {(data?.quiet ?? []).map((q) => (
                <li key={q.code} className="sx-chip bg-warn-soft text-warn-ink">
                  {q.name}
                  <span className="text-[11px] opacity-80">{q.locationName ?? ""}</span>
                </li>
              ))}
            </ul>
          )}
      </Card>
    </PageShell>
  );
}
