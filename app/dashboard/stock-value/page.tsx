"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { Button, DataTable, Money, Num, Pct, RequirePermission, SelectField, Stat, type Column } from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { sxUrl } from "@/lib/sx/api";
import { useParams } from "@/lib/sx/page";
import { formatDate } from "@/lib/sx/format";

interface Shop { code: string; name: string; company: string; lines: number; units: number; stockValue?: number }
interface Line { partNo: string; name: string; group: string | null; brand: string | null; locationCode: string; shop: string; onHand: number; cost?: number | null; stockValue?: number; lastSoldOn: string | null; lastReceivedOn: string | null }
interface Data {
  months: number; since: string; canCost: boolean; definition: string; stockValue?: number; lines: number; units: number; uncostedLines: number;
  shops: Shop[]; notSold: { lines: number; units: number; stockValue?: number; share: number | null }; rows: Line[];
}

export default function StockValuePage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["months"]);
  const months = values.months || "6";
  const { data, loading, refreshing, error, refresh } = useSx<Data>("stock/value", { months });

  return (
    <PageShell
      title="Stock value"
      section="Stock"
      subtitle="What the shelf is worth, and how much of it is not selling."
      explain={
        <>
          One figure for the value of stock: {data?.definition ?? "units on the shelf at each part's cost."} The
          list below is the stock with <strong>no sale</strong> in the months chosen, the most valuable first:
          the cash that could be freed by a transfer, a promotion or a return to the supplier.
        </>
      }
      actions={can("export") ? <Button size="sm" icon={Download} href={sxUrl("stock/value", { months, format: "csv" })}>Download the list</Button> : undefined}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Stock at cost" value={data?.canCost ? <Money value={data.stockValue ?? null} currency={currency} compact /> : <Num value={data?.units ?? null} />}
          help={data?.canCost ? (data.uncostedLines ? `${data.uncostedLines} lines have no cost and count as nought` : undefined) : "Units: you do not see costs"} loading={loading} />
        <Stat label={`Not sold in ${months} months`} value={data?.canCost ? <Money value={data.notSold.stockValue ?? null} currency={currency} compact /> : <Num value={data?.notSold.units ?? null} />}
          status={data && data.notSold.lines > 0 ? "warn" : "good"} loading={loading} />
        <Stat label="Share of the stock" value={<Pct value={data?.notSold.share ?? null} decimals={1} />} loading={loading} />
        <Stat label="Lines not selling" value={<Num value={data?.notSold.lines ?? null} />} loading={loading} />
      </div>

      <div className="mb-4">
        <DataTable caption="Stock by shop"
          columns={[
            { key: "name", header: "Shop", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.name}</span><span className="block text-[12px] text-muted">{r.company}</span></span> },
            { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
            { key: "units", header: "Units", priority: 1, numeric: true, render: (r) => <Num value={r.units} /> },
            ...(data?.canCost ? [{ key: "stockValue", header: "Value at cost", priority: 0, numeric: true, render: (r: Shop) => <Money value={r.stockValue ?? null} currency={currency} className="whitespace-nowrap" /> } as Column<Shop>] : []),
          ] as Array<Column<Shop>>}
          rows={data?.shops} rowKey={(r) => r.code} loading={loading} error={error} onRetry={() => void refresh()}
          empty={{ title: "No stock on record", description: "Stock arrives from Wisdom or a stock file in Data Centre." }} />
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Not sold in" value={months} className="md:w-52" onChange={(e) => set({ months: e.target.value })}
          options={[["3", "3 months"], ["6", "6 months"], ["12", "12 months"], ["24", "2 years"]].map(([value, label]) => ({ value, label }))} />
        {data && <p className="text-[12px] text-muted">Counted from {formatDate(`${data.since}-01`)}, where the sales data ends.</p>}
      </div>
      <DataTable exportable={false} caption={`Stock with no sale in ${months} months`}
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span><span className="block text-[12px] text-muted">{r.name}</span></span> },
          { key: "shop", header: "Shop", priority: 1, render: (r) => r.shop },
          { key: "brand", header: "Brand", priority: 4, render: (r) => r.brand ?? "—" },
          { key: "onHand", header: "On hand", priority: 1, numeric: true, render: (r) => <Num value={r.onHand} /> },
          ...(data?.canCost ? [{ key: "stockValue", header: "Value at cost", priority: 0, numeric: true, sortable: true, sortValue: (r: Line) => r.stockValue ?? 0,
            render: (r: Line) => <Money value={r.stockValue ?? null} currency={currency} className="whitespace-nowrap" /> } as Column<Line>] : []),
          { key: "lastSoldOn", header: "Last sold", priority: 2, render: (r) => r.lastSoldOn ? formatDate(r.lastSoldOn) : <span className="text-muted">Never</span> },
          { key: "lastReceivedOn", header: "Last received", priority: 3, render: (r) => r.lastReceivedOn ? formatDate(r.lastReceivedOn) : "—" },
        ] as Array<Column<Line>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => `/dashboard/parts?partNo=${encodeURIComponent(r.partNo)}`}
        loading={loading} refreshing={refreshing} error={error} onRetry={() => void refresh()} total={data?.notSold.lines} pageSize={25}
        empty={{ title: "Everything on the shelf has sold in that time" }} />
    </PageShell>
  );
}
