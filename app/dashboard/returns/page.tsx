"use client";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, Money, Num, Pct, RequirePermission,
  SelectField, Stat, StatusPill, SxBarChart, Tabs, Units, chartSummary, cx,
  tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatMonth } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function ReturnsPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "status", "by", "code", "partNo"]);
  return (
    <PageShell
      title="Returns, warranty &amp; cores"
      section="Insights"
      subtitle="Three different things that are never added together."
      explain={
        <>
          A <strong>wrong-part return</strong> is a sellable part coming back. A
          <strong> warranty claim</strong> is a part that failed, raised on the supplier.
          A <strong>core</strong> is the old unit owed against a rebuilt part. They are kept
          apart because they mean entirely different things and are fixed in different ways.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Returns views" tabs={[
        { key: "returns", label: "Returns" },
        { key: "warranty", label: "Warranty" },
        { key: "cores", label: "Cores" },
      ]}>
        {(tab) =>
          tab === "warranty" ? <Warranty status={values.status} onStatus={(v) => set({ status: v })} />
          : tab === "cores" ? <Cores by={values.by} onBy={(v) => set({ by: v })} />
          : <Returns />
        }
      </Tabs>
    </PageShell>
  );
}

function Returns() {
  const { data, loading } = useSx<{
    rate: number | null; rateReason: string | null;
    byMonth: Array<{ month: string; returned: number; sold: number; ratePct: number | null }>;
    byCustomer: Array<{ code: string | null; name: string | null; returned: number; sold: number; ratePct: number | null; link: { href: string } | null }>;
    byPart: Array<{ partNo: string; name: string; returned: number; sold: number; ratePct: number | null;
      abnormal: boolean; abnormalWhy: string | null; link: { href: string } }>;
    warnPct: number; asOf: string;
  }>("returns/overview");

  const abnormal = (data?.byPart ?? []).filter((p) => p.abnormal);

  return (
    <>
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label="Returns rate" hero
          value={data?.rate === null || data?.rate === undefined ? null : <Pct value={data.rate} alreadyPercent decimals={1} />}
          reason={data?.rateReason ?? undefined}
          status={data?.rate !== null && data?.rate !== undefined && data.rate > (data?.warnPct ?? 25) ? "bad" : "good"}
          asOf={data?.asOf} source="erp" loading={loading}
          help="Units coming back as a share of units sold, over twelve months." />
        <Stat label="Parts with an abnormal rate" value={<Num value={abnormal.length} />} loading={loading}
          status={abnormal.length > 0 ? "warn" : "good"}
          help="A high return rate on one part usually means its fitment data is wrong." />
        <Stat label="Customers returning the most"
          value={<Num value={(data?.byCustomer ?? []).length} />} loading={loading} />
      </div>

      {abnormal.length > 0 && (
        <Card className="mb-4" title="Parts coming back too often"
          subtitle={`More than ${data?.warnPct ?? 25}% of what we sell is returned`}>
          <ul className="flex flex-col gap-2">
            {abnormal.slice(0, 8).map((p) => (
              <li key={p.partNo} className="rounded-lg border border-line p-2.5">
                <p className="text-[13px] font-semibold">{p.partNo} &mdash; {p.name}</p>
                <p className="mt-0.5 text-[12px] text-muted">{p.abnormalWhy}</p>
                <Button size="sm" className="mt-1.5" href={sxHref.fitment({ partNo: p.partNo })}>
                  Check its fitment
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        <ChartCard title="Returns against sales" subtitle="Twelve months"
          asOf={data?.asOf} source="erp" loading={loading}
          legend={[{ key: "returned", label: "Returned" }, { key: "sold", label: "Sold" }]} legendKind="swatch"
          summary={chartSummary(data?.byMonth ?? [], "month",
            [{ key: "returned", label: "Returned" }, { key: "sold", label: "Sold" }], { noun: "Units" })}
          table={tableFromSeries(data?.byMonth ?? [], "month",
            [{ key: "returned", label: "Returned" }, { key: "sold", label: "Sold" }],
            { xHeader: "Month", xFormat: (m) => formatMonth(m) })}>
          <SxBarChart data={(data?.byMonth ?? []) as unknown as Array<Record<string, unknown>>}
            xKey="month" xFormat={(m) => formatMonth(m)}
            series={[{ key: "returned", label: "Returned" }, { key: "sold", label: "Sold" }]} />
        </ChartCard>

        <Card title="By customer" subtitle="Last six months" padding="none">
          <DataTable caption="Returns by customer" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Customer", priority: 0, render: (r) => r.name ?? "—" },
              { key: "returned", header: "Returned", priority: 1, numeric: true, sortable: true,
                sortValue: (r) => r.returned, render: (r) => <Units value={r.returned} /> },
              { key: "ratePct", header: "Rate", priority: 2, numeric: true,
                render: (r) => <Pct value={r.ratePct} alreadyPercent decimals={1} /> },
            ]}
            rows={data?.byCustomer} rowKey={(r) => String(r.code)} rowHref={(r) => r.link?.href}
            loading={loading} pageSize={10}
            empty={{ title: "No customer has returned anything" }} />
        </Card>
      </div>

      <DataTable
        caption="Returns by part"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "returned", header: "Returned", priority: 1, numeric: true, sortable: true,
            sortValue: (r) => r.returned, render: (r) => <Units value={r.returned} /> },
          { key: "sold", header: "Sold", priority: 2, numeric: true, render: (r) => <Units value={r.sold} /> },
          { key: "ratePct", header: "Rate", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.ratePct,
            render: (r) => r.ratePct === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx("sx-tabular", r.abnormal && "font-semibold text-bad-ink")}>{r.ratePct.toFixed(1)}%</span> },
          { key: "abnormalWhy", header: "", render: (r) => r.abnormalWhy
            ? <span className="text-[12px] text-warn-ink">{r.abnormalWhy}</span> : null },
        ] as Array<Column<NonNullable<typeof data>["byPart"][number]>>}
        rows={data?.byPart} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
        loading={loading} pageSize={25}
        empty={{ title: "Nothing has come back" }}
      />
    </>
  );
}

function Warranty({ status, onStatus }: { status: string; onStatus: (v: string) => void }) {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    rows: Array<{ ref: string; partNo: string; partName: string; supplierCode: string | null; supplierName: string | null;
      customerCode: string | null; locationCode: string; raisedOn: string; closedOn: string | null;
      status: string; qty: number; daysOpen: number | null; creditExpected: number | null;
      creditReceived: number | null; link: { href: string } }>;
    total: number; counts: Record<string, number>;
    creditExpected: number; creditReceived: number;
    bySupplier: Array<{ code: string | null; name: string | null; open: number }>;
    asOf: string;
  }>("returns/warranty", { status, limit: 50 });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Open" value={<Num value={(data?.counts?.open ?? 0) + (data?.counts?.submitted ?? 0)} />} loading={loading}
          status={(data?.counts?.open ?? 0) > 0 ? "warn" : "good"} />
        <Stat label="Approved" value={<Num value={data?.counts?.approved ?? 0} />} loading={loading} />
        {can("cost.view") && (
          <>
            <Stat label="Credit expected" value={<Money value={data?.creditExpected ?? null} currency={currency} compact />} loading={loading} />
            <Stat label="Credit received" value={<Money value={data?.creditReceived ?? null} currency={currency} compact />} loading={loading} />
          </>
        )}
      </div>

      <div className="sx-card mb-4 p-3">
        <SelectField label="Status" value={status} onChange={(e) => onStatus(e.target.value)}
          placeholder="Any status" className="md:w-48"
          options={["open", "submitted", "approved", "rejected", "credited"].map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))} />
      </div>

      <DataTable
        caption="Warranty claims"
        columns={[
          { key: "ref", header: "Claim", priority: 0, render: (r) => r.ref },
          { key: "partNo", header: "Part", priority: 1, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.partName}</span></span> },
          { key: "supplierName", header: "Supplier", priority: 3, render: (r) => r.supplierName ?? "—" },
          { key: "status", header: "Status", priority: 2, render: (r) => <StatusPill kind="claim" status={r.status} /> },
          { key: "raisedOn", header: "Raised", priority: 5, render: (r) => formatDateShort(r.raisedOn) },
          { key: "daysOpen", header: "Days open", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.daysOpen,
            render: (r) => r.daysOpen === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx(r.daysOpen > 45 && !r.closedOn && "font-semibold text-bad-ink")}>{r.daysOpen}</span> },
          ...(can("cost.view") ? [
            { key: "creditExpected", header: "Expected", numeric: true,
              render: (r: { creditExpected: number | null }) => <Money value={r.creditExpected} currency={currency} /> },
            { key: "creditReceived", header: "Received", numeric: true,
              render: (r: { creditReceived: number | null }) => <Money value={r.creditReceived} currency={currency} /> },
          ] : []),
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.ref} rowHref={(r) => r.link.href}
        loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "No warranty claim", description: "Nothing has been raised on a supplier." }}
      />
      <AsOfChip asOf={data?.asOf} source="erp" className="mt-3" />
    </>
  );
}

function Cores({ by, onBy }: { by: string; onBy: (v: string) => void }) {
  const { currency } = useAccess();
  const active = by || "customer";
  const { data, loading } = useSx<{
    by: string;
    rows: Array<{ key: string; name: string | null; due: number; value: number; oldest: string;
      daysOutstanding: number | null; returnRatePct: number | null; link: { href: string } }>;
    total: number;
    totals: { due: number; value: number; returnRatePct: number | null };
    asOf: string;
  }>("returns/cores", { by: active, limit: 50 });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Cores owed to us" hero value={<Units value={data?.totals.due ?? null} />} loading={loading}
          asOf={data?.asOf} source="erp"
          help="Old units customers have not returned against a rebuilt part." />
        <Stat label="Money tied up in them" value={<Money value={data?.totals.value ?? null} currency={currency} compact />} loading={loading} />
        <Stat label="Core return rate"
          value={data?.totals.returnRatePct === null || data?.totals.returnRatePct === undefined ? null
            : <Pct value={data.totals.returnRatePct} alreadyPercent decimals={1} />}
          reason="No reman part has been sold yet."
          status={(data?.totals.returnRatePct ?? 100) < 70 ? "warn" : "good"} loading={loading} />
      </div>

      <div className="sx-card mb-4 p-3">
        <SelectField label="Group by" value={active} onChange={(e) => onBy(e.target.value)} className="md:w-48"
          options={[{ value: "customer", label: "Customer" }, { value: "part", label: "Part" }]} />
      </div>

      <DataTable
        caption="Cores outstanding"
        columns={[
          { key: "name", header: active === "part" ? "Part" : "Customer", priority: 0,
            render: (r) => <span className="block"><span className="font-medium">{r.name ?? r.key}</span>
              <span className="block text-[12px] text-muted">{r.key}</span></span> },
          { key: "due", header: "Cores due", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.due,
            render: (r) => <Units value={r.due} /> },
          { key: "daysOutstanding", header: "Oldest, days", priority: 2, numeric: true, sortable: true,
            sortValue: (r) => r.daysOutstanding,
            render: (r) => r.daysOutstanding === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx(r.daysOutstanding > 60 && "font-semibold text-bad-ink")}>{r.daysOutstanding}</span> },
          { key: "value", header: "Value", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.value,
            render: (r) => <Money value={r.value} currency={currency} /> },
          { key: "returnRatePct", header: "Return rate", priority: 4, numeric: true,
            render: (r) => <Pct value={r.returnRatePct} alreadyPercent decimals={0} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.key} rowHref={(r) => r.link.href}
        loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "No cores outstanding", description: "Every old unit has come back." }}
      />
    </>
  );
}
