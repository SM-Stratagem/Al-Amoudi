"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { Button, DataTable, Money, Num, Pct, RequirePermission, Segmented, Stat, type Column } from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { sxUrl } from "@/lib/sx/api";
import { useParams } from "@/lib/sx/page";
import { formatDate } from "@/lib/sx/format";

interface CustomerGap { customerCode: string; customer: string; type: string; group: string; buyersShare: number; buyers: number; alike: number; typicalSpend: number; theirSpend: number }
interface ShopGap { partNo: string; name: string; group: string | null; brand: string | null; locationCode: string; shop: string; sellingShops: number; unitsElsewhere: number; monthlyValue: number }
interface Pair { partNo: string; name: string; withPartNo: string; withName: string; together: number; soldAlone: number; confidence: number; lift: number }
interface Data<T> { kind: string; asOf: string; rows: T[]; total: number; worth?: number; invoices?: number; rule: string }

const KINDS = [
  { value: "customers", label: "Customers" },
  { value: "shops", label: "Shops" },
  { value: "together", label: "Bought together" },
];

export default function GapsPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["kind"]);
  const kind = KINDS.some((k) => k.value === values.kind) ? values.kind : "customers";
  const { data, loading, refreshing, error, refresh } = useSx<Data<CustomerGap & ShopGap & Pair>>("sales/gaps", { kind });
  const shared = { loading, refreshing, error, onRetry: () => void refresh(), total: data?.total, pageSize: 25, exportable: false };

  return (
    <PageShell
      title="Sales gaps"
      section="Sales"
      subtitle={data ? `As of ${formatDate(data.asOf)}. ${data.total.toLocaleString("en-GB")} found.` : "Sales that are probably being missed."}
      explain={<>{data?.rule ?? "Sales that are probably being missed, worked out from the invoice lines."} These are leads to look at, not certainties: the figures say what similar customers or shops do.</>}
      actions={can("export") ? <Button size="sm" icon={Download} href={sxUrl("sales/gaps", { kind, format: "csv" })}>Download</Button> : undefined}
    >
      <div className="sx-card mb-4 p-3">
        <Segmented ariaLabel="Kind of gap" value={kind} onChange={(v) => set({ kind: v })} options={KINDS} />
      </div>

      {kind !== "together" && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <Stat label={kind === "customers" ? "Gaps found" : "Part and shop gaps found"} value={<Num value={data?.total ?? null} />} loading={loading} />
          <Stat label={kind === "customers" ? "What buyers of those groups typically spend in a year" : "What those parts make a month at a selling shop"}
            value={<Money value={data?.worth ?? null} currency={currency} compact />} loading={loading} help="An upper guide, not a forecast" />
        </div>
      )}

      {kind === "customers" && (
        <DataTable<CustomerGap> caption="Part groups a customer does not buy and similar customers do" {...shared}
          columns={[
            { key: "customer", header: "Customer", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.customer}</span>
              <span className="block text-[12px] capitalize text-muted">{r.type.replace(/_/g, " ")}</span></span> },
            { key: "group", header: "Does not buy", priority: 0, render: (r) => r.group },
            { key: "buyersShare", header: "Similar customers who do", priority: 1, numeric: true,
              render: (r) => <span title={`${r.buyers} of ${r.alike}`}><Pct value={r.buyersShare} decimals={0} /></span> },
            { key: "typicalSpend", header: "A buyer spends a year", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.typicalSpend,
              render: (r) => <Money value={r.typicalSpend} currency={currency} className="whitespace-nowrap" /> },
            { key: "theirSpend", header: "They spend with us a year", priority: 3, numeric: true, render: (r) => <Money value={r.theirSpend} currency={currency} className="whitespace-nowrap" /> },
          ] as Array<Column<CustomerGap>>}
          rows={data?.rows} rowKey={(r) => `${r.customerCode}|${r.group}`} rowHref={(r) => `/dashboard/customers/${encodeURIComponent(r.customerCode)}`}
          empty={{ title: "No gaps found", description: "It needs at least five customers of a kind, with a year of sales, to say what is usual." }} />
      )}

      {kind === "shops" && (
        <DataTable<ShopGap> caption="Parts that sell elsewhere and are missing at a shop" {...shared}
          columns={[
            { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
              <span className="block text-[12px] text-muted">{r.name}</span></span> },
            { key: "shop", header: "Missing at", priority: 0, render: (r) => r.shop },
            { key: "sellingShops", header: "Shops selling it", priority: 2, numeric: true, render: (r) => <Num value={r.sellingShops} /> },
            { key: "unitsElsewhere", header: "Units a month there", priority: 1, numeric: true, render: (r) => <Num value={r.unitsElsewhere} decimals={1} /> },
            { key: "monthlyValue", header: "Sales a month it could add", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.monthlyValue,
              render: (r) => <Money value={r.monthlyValue} currency={currency} className="whitespace-nowrap" /> },
          ] as Array<Column<ShopGap>>}
          rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => `/dashboard/parts?partNo=${encodeURIComponent(r.partNo)}`}
          empty={{ title: "No gaps found", description: "Every part selling at two or more shops is sold or on the shelf at the others." }} />
      )}

      {kind === "together" && (
        <DataTable<Pair> caption="Parts usually on the same invoice" {...shared}
          columns={[
            { key: "partNo", header: "When this is sold", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
              <span className="block text-[12px] text-muted">{r.name}</span></span> },
            { key: "withPartNo", header: "Offer this with it", priority: 0, render: (r) => <span className="block"><span className="font-medium">{r.withPartNo}</span>
              <span className="block text-[12px] text-muted">{r.withName}</span></span> },
            { key: "confidence", header: "How often together", priority: 1, numeric: true, render: (r) => <Pct value={r.confidence} decimals={0} /> },
            { key: "together", header: "Sold together", priority: 2, numeric: true, render: (r) => <Num value={r.together} /> },
            { key: "soldAlone", header: "Sold without it", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.soldAlone,
              render: (r) => <span className="font-semibold text-warn-ink">{r.soldAlone.toLocaleString("en-GB")}</span> },
            { key: "lift", header: "Times likelier than chance", priority: 3, numeric: true, render: (r) => <Num value={r.lift} decimals={1} /> },
          ] as Array<Column<Pair>>}
          rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.withPartNo}`} rowHref={(r) => `/dashboard/parts?partNo=${encodeURIComponent(r.withPartNo)}`}
          empty={{ title: "No pairs found", description: "It needs invoices with more than one part on them. The ledger's lines carry no invoice to group by; Wisdom's do." }} />
      )}
    </PageShell>
  );
}
