"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { Button, DataTable, Money, Num, RequirePermission, Stat, type Column } from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { sxUrl } from "@/lib/sx/api";
import { formatDate } from "@/lib/sx/format";

interface Row { code: string; name: string; type: string | null; region: string | null; usualGapDays: number; lastOrderOn: string; daysQuiet: number; timesLate: number; orders12m: number; sales12m: number }

export default function LapsedPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { data, loading, refreshing, error, refresh } = useSx<{ asOf: string; rows: Row[]; total: number; atRisk: number; rule: string }>("customers/lapsed");
  const columns: Array<Column<Row>> = [
    { key: "name", header: "Customer", priority: 0, render: (r) => <span className="block">
      <span className="font-medium">{r.name}</span>
      <span className="block text-[12px] text-muted">{[r.type?.replace(/_/g, " "), r.region].filter(Boolean).join(" · ") || r.code}</span></span> },
    { key: "usualGapDays", header: "Usually orders every", priority: 1, numeric: true, render: (r) => `${r.usualGapDays} day${r.usualGapDays === 1 ? "" : "s"}` },
    { key: "lastOrderOn", header: "Last order", priority: 1, render: (r) => formatDate(r.lastOrderOn) },
    { key: "daysQuiet", header: "Quiet for", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.daysQuiet,
      render: (r) => <span className="font-semibold text-warn-ink">{r.daysQuiet} days</span> },
    { key: "orders12m", header: "Orders in 12 months", priority: 3, numeric: true, render: (r) => <Num value={r.orders12m} /> },
    { key: "sales12m", header: "Sales in 12 months", priority: 0, numeric: true, sortable: true, sortValue: (r) => r.sales12m, render: (r) => <Money value={r.sales12m} currency={currency} className="whitespace-nowrap" /> },
  ];
  return (
    <PageShell
      title="Customers gone quiet"
      section="Sales"
      subtitle={data ? `As of ${formatDate(data.asOf)}, the last day sales are held for.` : "Who has stopped ordering, by their own rhythm."}
      explain={
        <>
          {data?.rule ?? "Customers quiet for longer than they usually leave between orders."} Somebody who orders every
          week is late after a fortnight; somebody who orders every quarter is not. The biggest accounts come first.
        </>
      }
      actions={can("export") ? <Button size="sm" icon={Download} href={sxUrl("customers/lapsed", { format: "csv" })}>Download</Button> : undefined}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Stat label="Customers gone quiet" value={<Num value={data?.total ?? null} />} status={data && data.total > 0 ? "warn" : "good"} loading={loading} />
        <Stat label="What they bought in the last 12 months" value={<Money value={data?.atRisk ?? null} currency={currency} compact />} loading={loading} />
      </div>
      <DataTable exportable={false} caption="Customers to call" columns={columns} rows={data?.rows} rowKey={(r) => r.code}
        rowHref={(r) => `/dashboard/customers/${encodeURIComponent(r.code)}`}
        loading={loading} refreshing={refreshing} error={error} onRetry={() => void refresh()} total={data?.total} pageSize={25}
        empty={{ title: "Nobody has gone quiet", description: "Every customer with a rhythm has ordered within it." }} />
    </PageShell>
  );
}
