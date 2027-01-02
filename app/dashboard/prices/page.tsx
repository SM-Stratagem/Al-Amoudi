"use client";
import * as React from "react";
import {
  AsOfChip, Card, DataTable, EmptyState, Money, Pct, RequirePermission, SearchBox,
  SelectField, Tabs, cx, type Column, TableDownload,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";

export default function PricesPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "group", "customer", "partNo"]);
  return (
    <PageShell
      title="Prices"
      section="Customers"
      subtitle="List, trade, what a customer actually pays, and what is left after it."
      explain={
        <>
          <strong>Net after deductions</strong> takes the customer&apos;s rebate, settlement
          discount and commission off the trade price. <strong>Margin</strong> needs access to
          costs; the server removes it from the answer entirely for anyone without that access,
          so it is never merely hidden on screen.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Price views" tabs={[
        { key: "list", label: "Prices" },
        { key: "matrix", label: "Price matrix" },
        { key: "deductions", label: "Customer deductions" },
        { key: "history", label: "Price history" },
      ]}>
        {(tab) =>
          tab === "matrix" ? <Matrix />
          : tab === "deductions" ? <Deductions />
          : tab === "history" ? <History partNo={values.partNo} onPick={(v) => set({ partNo: v })} />
          : <PriceList values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

function PriceList({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; unit: string;
      listPrice: number | null; tradePrice: number | null; netAfterDeductions: number | null;
      customerPrice: number | null; gapVsListPct: number | null; coreCharge: number | null;
      marginPct: number | null; marginReason: string | null; link: { href: string } }>;
    total: number; customer: { code: string; name: string; deductionPct: number } | null; asOf: string;
  }>("prices/list", { q: values.q, group: values.group, customer: values.customer, limit: 50 });
  const { data: filters } = useSx<{ groups: Array<{ value: string; label: string }> }>("parts/filters");
  const { data: customers } = useSx<{ rows: Array<{ code: string; name: string }> }>("accounts/list", { limit: 300 });

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search parts" />
        <SelectField label="Group" value={values.group} onChange={(e) => set({ group: e.target.value })}
          placeholder="Every group" className="md:w-48" options={filters?.groups ?? []} />
        <SelectField label="Price for" value={values.customer} onChange={(e) => set({ customer: e.target.value })}
          placeholder="List and trade only" className="md:w-56"
          options={(customers?.rows ?? []).map((c) => ({ value: c.code, label: c.name }))} />
      </div>

      {data?.customer && (
        <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
          Showing what <span className="font-semibold">{data.customer.name}</span> pays, after
          deductions of {data.customer.deductionPct.toFixed(1)}%.
        </p>
      )}

      <DataTable
        caption="Prices"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "listPrice", header: "List", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.listPrice,
            render: (r) => <Money value={r.listPrice} currency={currency} /> },
          { key: "tradePrice", header: "Trade", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.tradePrice,
            render: (r) => <Money value={r.tradePrice} currency={currency} /> },
          { key: "netAfterDeductions", header: "Net", priority: 3, numeric: true,
            render: (r) => <Money value={r.netAfterDeductions} currency={currency} /> },
          { key: "gapVsListPct", header: "Gap vs list", priority: 5, numeric: true,
            render: (r) => <Pct value={r.gapVsListPct} alreadyPercent decimals={1} /> },
          { key: "coreCharge", header: "Core charge", priority: 6, numeric: true,
            render: (r) => r.coreCharge === null ? <span className="text-muted">&mdash;</span>
              : <Money value={r.coreCharge} currency={currency} /> },
          ...(can("cost.view") ? [{
            key: "marginPct", header: "Margin", priority: 4, numeric: true, sortable: true,
            sortValue: (r: { marginPct: number | null }) => r.marginPct,
            render: (r: { marginPct: number | null; marginReason: string | null }) =>
              r.marginPct === null
                ? <span className="text-muted" title={r.marginReason ?? ""}>No cost</span>
                : <span className={cx("sx-tabular", r.marginPct < 10 && "font-semibold text-bad-ink")}>
                    {r.marginPct.toFixed(1)}%
                  </span>,
          }] : []),
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        filtered={Boolean(values.q || values.group)}
        empty={{ title: "No prices yet", description: "Prices fill in once the parts list is loaded." }}
      />
      <AsOfChip asOf={data?.asOf} source="erp" className="mt-3" />
    </>
  );
}

function Matrix() {
  const gridRef = React.useRef<HTMLTableElement>(null);
  const { data, loading } = useSx<{
    grid: Array<{ tier: string; cells: Array<{ group: string; discountPct: number | null }> }>;
    groups: string[];
    overrides: Array<{ id: number; scope: string; customerCode: string | null; partNo: string | null;
      group: string | null; discountPct: number | null; price: number | null; precedence: number }>;
    precedence: Array<{ scope: string; precedence: number; label: string }>;
    note: string;
  }>("prices/matrix");

  return (
    <>
      <Card className="mb-4" title="Which rule wins" subtitle={data?.note}>
        <ol className="flex flex-col gap-1.5">
          {(data?.precedence ?? []).map((p, i) => (
            <li key={p.scope} className="flex items-center gap-2 text-[13px]">
              <span className="sx-tabular flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cream text-[11px] font-bold">{i + 1}</span>
              {p.label}
            </li>
          ))}
        </ol>
      </Card>

      <Card className="mb-4" title="Tier against part group" subtitle="Discount off the list price" padding="none"
        actions={<TableDownload table={gridRef} name="Discount by tier and part group" />}>
        <div className="sx-scroll-x">
          <table ref={gridRef} className="w-full border-collapse text-[13px]">
            <caption className="sx-sr">Discount by tier and part group</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="bg-surface px-3 py-2.5 text-left text-[12px] font-semibold">Tier</th>
                {(data?.groups ?? []).map((g) => (
                  <th key={g} scope="col" className="whitespace-nowrap bg-surface px-3 py-2.5 text-right text-[12px] font-semibold">{g}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(data?.grid ?? []).map((row) => (
                <tr key={row.tier} className="border-b border-line last:border-0">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">{row.tier}</th>
                  {row.cells.map((c) => (
                    <td key={c.group} className="sx-tabular px-3 py-2 text-right">
                      {c.discountPct === null ? <span className="text-muted">&mdash;</span> : `${c.discountPct}%`}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loading && <p className="p-4 text-[13px] text-muted">Loading…</p>}
      </Card>

      <DataTable
        caption="Overrides"
        columns={[
          { key: "scope", header: "Applies to", priority: 0, render: (r) => r.scope },
          { key: "what", header: "Which one", priority: 1,
            render: (r) => r.customerCode ?? r.partNo ?? r.group ?? "—" },
          { key: "discountPct", header: "Discount", priority: 2, numeric: true,
            render: (r) => r.discountPct === null ? <span className="text-muted">&mdash;</span> : `${r.discountPct}%` },
          { key: "precedence", header: "Wins over", priority: 3, numeric: true, render: (r) => r.precedence },
        ]}
        rows={data?.overrides} rowKey={(r) => r.id} loading={loading} pageSize={25}
        empty={{ title: "No overrides", description: "Only the tier grid is in use." }}
      />
    </>
  );
}

function Deductions() {
  const { data, loading } = useSx<{
    rows: Array<{ code: string; name: string; tier: string | null; rebatePct: number | null;
      settlementPct: number | null; commissionPct: number | null; totalPct: number | null; link: { href: string } }>;
    total: number;
  }>("prices/deductions", { limit: 100 });

  return (
    <DataTable
      caption="Customer deductions"
      columns={[
        { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
        { key: "tier", header: "Tier", priority: 4, render: (r) => r.tier ?? "—" },
        { key: "rebatePct", header: "Rebate", priority: 1, numeric: true, render: (r) => <Pct value={r.rebatePct} alreadyPercent decimals={1} /> },
        { key: "settlementPct", header: "Settlement", priority: 2, numeric: true, render: (r) => <Pct value={r.settlementPct} alreadyPercent decimals={1} /> },
        { key: "commissionPct", header: "Commission", priority: 3, numeric: true, render: (r) => <Pct value={r.commissionPct} alreadyPercent decimals={1} /> },
        { key: "totalPct", header: "Total off", numeric: true, sortable: true, sortValue: (r) => r.totalPct,
          render: (r) => r.totalPct === null ? <span className="text-muted">None</span>
            : <span className="sx-tabular font-semibold">{r.totalPct.toFixed(1)}%</span> },
      ]}
      rows={data?.rows} rowKey={(r) => r.code} rowHref={(r) => r.link.href}
      loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "No customer has a deduction set" }}
    />
  );
}

function History({ partNo, onPick }: { partNo: string; onPick: (v: string) => void }) {
  const { currency } = useAccess();
  const { data, loading } = useSx<{
    rows: Array<{ id: number; at: number; field: string; oldValue: number | null; newValue: number | null; byName: string | null }>;
    total: number; empty: string | null;
  }>(partNo ? "prices/history" : null, { partNo });

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={partNo} onSearch={onPick} placeholder="Type a part number" label="Part number" />
      </div>
      {!partNo && <Card><EmptyState title="Choose a part" description="You will see every price change recorded against it." /></Card>}
      {partNo && data?.empty && <Card><EmptyState title="No price change recorded" description={data.empty} /></Card>}
      {partNo && !data?.empty && (
        <DataTable
          caption="Price history"
          columns={[
            { key: "at", header: "When", priority: 0, render: (r) => new Date(r.at).toLocaleDateString("en-GB") },
            { key: "field", header: "Which price", priority: 1, render: (r) => r.field },
            { key: "oldValue", header: "Was", priority: 2, numeric: true, render: (r) => <Money value={r.oldValue} currency={currency} /> },
            { key: "newValue", header: "Became", priority: 3, numeric: true, render: (r) => <Money value={r.newValue} currency={currency} /> },
            { key: "byName", header: "By", render: (r) => r.byName ?? "—" },
          ]}
          rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
          empty={{ title: "No price change recorded" }}
        />
      )}
    </>
  );
}
