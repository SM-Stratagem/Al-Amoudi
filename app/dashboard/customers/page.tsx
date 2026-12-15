"use client";
import {
  AsOfChip, DataTable, Money, Num, Pct, RequirePermission, SearchBox, SelectField,
  Sparkline, StatusPill, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { sxHref } from "@/lib/sx/links";

interface Row {
  code: string; name: string; type: string; tier: string | null; region: string | null; status: string;
  invoicedSales: number | null; linesBought: number | null;
  trendPct: number | null; trendReason: string | null;
  lostSales: number; coresOutstanding: number; deductionPct: number | null;
  byMonth: Array<{ month: string; value: number | null }>;
  link: { href: string };
}

export default function CustomersPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["q", "type", "tier", "region"]);
  const { data, loading, error, refresh } = useSx<{ rows: Row[]; total: number; months: string[]; asOf: string }>(
    "customers/scorecard", { limit: 50 });

  const rows = (data?.rows ?? []).filter((r) =>
    (!values.q || r.name.toLowerCase().includes(values.q.toLowerCase())) &&
    (!values.type || r.type === values.type) &&
    (!values.tier || r.tier === values.tier) &&
    (!values.region || r.region === values.region));

  const regions = [...new Set((data?.rows ?? []).map((r) => r.region).filter(Boolean))] as string[];

  return (
    <PageShell
      title="Customers"
      section="Customers"
      subtitle="A scorecard per account: what they buy, what they do not, and what they owe us."
      explain={
        <>
          <strong>Parts peers buy that they do not</strong> compares a customer with other
          accounts of the same type in the same region. It is the most reliable place to find
          an easy extra order. A trend needs six months of history; without it the column
          says so rather than showing a figure.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={values.q}
    >
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search customers" />
        <SelectField label="Type" value={values.type} onChange={(e) => set({ type: e.target.value })}
          placeholder="Every type" className="md:w-40"
          options={[["workshop", "Workshop"], ["garage", "Garage"], ["fleet", "Fleet"], ["dealer", "Dealer"],
            ["retail_chain", "Retail chain"]].map(([v, l]) => ({ value: v, label: l }))} />
        <SelectField label="Tier" value={values.tier} onChange={(e) => set({ tier: e.target.value })}
          placeholder="Every tier" className="md:w-28"
          options={["A", "B", "C"].map((t) => ({ value: t, label: t }))} />
        <SelectField label="Region" value={values.region} onChange={(e) => set({ region: e.target.value })}
          placeholder="Every region" className="md:w-40"
          options={regions.map((r) => ({ value: r, label: r }))} />
      </div>

      <DataTable
        caption="Customer scorecard"
        columns={[
          { key: "name", header: "Customer", priority: 0, sortable: true, sortValue: (r) => r.name,
            render: (r) => <span className="block"><span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.code} · {r.tier ?? "no tier"}</span></span> },
          { key: "status", header: "Status", priority: 6, render: (r) => <StatusPill kind="customer" status={r.status} /> },
          { key: "invoicedSales", header: "Invoiced, 3 months", priority: 1, numeric: true, sortable: true,
            sortValue: (r) => r.invoicedSales,
            render: (r) => <Money value={r.invoicedSales} currency={currency} compact /> },
          { key: "linesBought", header: "Lines bought", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.linesBought, render: (r) => <Num value={r.linesBought} /> },
          { key: "trendPct", header: "Trend", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.trendPct,
            render: (r) => r.trendPct === null
              ? <span className="text-muted" title={r.trendReason ?? ""}>Needs data</span>
              : <span className={cx("sx-tabular font-semibold", r.trendPct > 0 ? "text-good-ink" : r.trendPct < -10 ? "text-bad-ink" : "")}>
                  {r.trendPct > 0 ? "+" : ""}{r.trendPct.toFixed(0)}%
                </span> },
          { key: "spark", header: "12 months",
            render: (r) => <Sparkline points={r.byMonth.map((m) => m.value)} label={`${r.name} sales`} width={110} /> },
          { key: "lostSales", header: "Lost sales", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.lostSales,
            render: (r) => <span className={cx(r.lostSales > 0 && "font-semibold text-warn-ink")}>{r.lostSales}</span> },
          { key: "coresOutstanding", header: "Cores owed", priority: 5, numeric: true, sortable: true,
            sortValue: (r) => r.coresOutstanding,
            render: (r) => <span className={cx(r.coresOutstanding > 0 && "font-semibold text-warn-ink")}>{r.coresOutstanding}</span> },
          { key: "deductionPct", header: "Deductions", numeric: true,
            render: (r) => <Pct value={r.deductionPct} alreadyPercent decimals={1} /> },
        ] as Array<Column<Row>>}
        rows={rows} rowKey={(r) => r.code}
        rowHref={(r) => sxHref.customers({ code: r.code })}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={rows.length} pageSize={25}
        filtered={Boolean(values.q || values.type || values.tier || values.region)}
        empty={{ title: "No customers yet", description: "Customers appear here once the customer list is loaded." }}
      />
      <p className="mt-3 text-[12px] text-muted">
        Open a customer to see their figures, their sites, what peers buy that they do not,
        and to correct a figure.
      </p>

    </PageShell>
  );
}
