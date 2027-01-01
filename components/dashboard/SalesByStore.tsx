"use client";
/**
 * Sales by store: one row per company, the main store beside the branch
 * and the two together, against the period of the same length just before.
 * Reads GET sales/by-store. Shown at the top of Sales and on The group, and
 * free for any home page that wants the same answer.
 */
import { Card, DataTable, Money, Pct, cx, type Column } from "@/components/sx";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import * as React from "react";
import { formatDate } from "@/lib/sx/format";
import { NO_PERIOD, PeriodPicker, periodParams, type Period } from "./PeriodPicker";

interface Cell { sales: number | null; prevSales: number | null; margin: number | null }
interface StoreRow extends Cell { code: string; name: string; kind: "main" | "branch" }
interface CompanyRow { code: string; name: string; stores: StoreRow[]; total: Cell }
export interface SalesByStoreData {
  from: string; to: string; prevFrom: string; prevTo: string;
  hasData: boolean; latestDay: string | null;
  companies: CompanyRow[];
  group: Cell;
}

type Row = { key: string; name: string; href: string | null; main: StoreRow[]; branch: StoreRow[]; total: Cell; isGroup: boolean };

/** Adds the stores of one kind; null when none of them has a figure. */
function sumOf(stores: StoreRow[]): number | null {
  const real = stores.map((s) => s.sales).filter((v): v is number => v !== null);
  return real.length === 0 ? null : real.reduce((a, b) => a + b, 0);
}

function change(c: Cell): number | null {
  return c.sales !== null && c.prevSales !== null && c.prevSales !== 0
    ? (c.sales - c.prevSales) / Math.abs(c.prevSales) : null;
}

function StoreCell({ stores, none }: { stores: StoreRow[]; none: string }) {
  const { currency } = useAccess();
  if (stores.length === 0) return <span className="text-[12px] text-muted">{none}</span>;
  return (
    <span className="block">
      <Money value={sumOf(stores)} currency={currency} compact />
      <span className="block truncate text-[12px] text-muted">
        {stores.map((s) => s.name.replace(/^.*? — /, "")).join(", ")}
      </span>
    </span>
  );
}

export function SalesByStore({ stores, className, pickPeriod }: { stores?: string; className?: string; pickPeriod?: boolean }) {
  const { currency, can } = useAccess();
  const [when, setWhen] = React.useState<Period>(NO_PERIOD);
  const { data, loading, refreshing, error, refresh } = useSx<SalesByStoreData>("sales/by-store", { stores, ...periodParams(when) });
  const canCost = can("cost.view");

  const rows: Row[] = (data?.companies ?? []).map((c) => ({
    /* the company page is the best per-shop view in the app */
    key: c.code, name: c.name, href: `/dashboard/companies/${encodeURIComponent(c.code)}`,
    main: c.stores.filter((s) => s.kind === "main"),
    branch: c.stores.filter((s) => s.kind === "branch"),
    total: c.total, isGroup: false,
  }));
  /* the group line only adds anything when there is more than one company */
  if (data && data.companies.length > 1) {
    rows.push({ key: "__group", name: "All companies", href: null, main: [], branch: [], total: data.group, isGroup: true });
  }

  const columns: Array<Column<Row>> = [
    { key: "name", header: "Company", priority: 0,
      render: (r) => <span className={cx(r.isGroup && "font-semibold")}>{r.name}</span> },
    { key: "main", header: "Main store", priority: 2, numeric: true,
      render: (r) => r.isGroup
        ? <Money value={sumOf(data?.companies.flatMap((c) => c.stores.filter((s) => s.kind === "main")) ?? [])} currency={currency} compact />
        : <StoreCell stores={r.main} none="No main store" /> },
    { key: "branch", header: "Branch", priority: 3, numeric: true,
      render: (r) => r.isGroup
        ? <Money value={sumOf(data?.companies.flatMap((c) => c.stores.filter((s) => s.kind === "branch")) ?? [])} currency={currency} compact />
        : <StoreCell stores={r.branch} none="No branch" /> },
    { key: "total", header: "Total", priority: 1, numeric: true,
      render: (r) => <Money value={r.total.sales} currency={currency} compact className="font-semibold" /> },
    { key: "change", header: "vs last period", priority: 4, numeric: true,
      render: (r) => {
        const pct = change(r.total);
        return (
          <span title={r.total.prevSales === null ? "Nothing on record for the period before" : undefined}>
            <Pct value={pct} signed decimals={1}
              className={cx("font-semibold", pct !== null && (pct >= 0 ? "text-good-ink" : "text-bad-ink"))} />
          </span>
        );
      } },
    ...(canCost ? [{ key: "margin", header: "Margin", priority: 5, numeric: true,
      render: (r: Row) => <Money value={r.total.margin} currency={currency} compact /> } as Column<Row>] : []),
  ];

  const period = data
    ? `${formatDate(data.from)} to ${formatDate(data.to)}, against ${formatDate(data.prevFrom)} to ${formatDate(data.prevTo)}`
    : "This month so far, against the same number of days before it";

  return (
    <Card className={className} title="Sales by store" subtitle={period} padding="none"
      actions={pickPeriod ? <PeriodPicker value={when} onChange={setWhen} /> : undefined}>
      <DataTable caption="Sales by store, main store and branch" className="border-0 shadow-none"
        columns={columns} rows={data && !data.hasData ? [] : rows} rowKey={(r) => r.key}
        rowHref={(r) => r.href ?? undefined}
        loading={loading} refreshing={refreshing} error={error} onRetry={() => void refresh()}
        hasData={data?.hasData} filtered={Boolean(stores)}
        pageSize={10}
        empty={{ title: "No store in view", description: "None of the stores you can see sells to customers." }} />
    </Card>
  );
}
