"use client";
import {
  ErrorState, AsOfChip, Button, Card, ChartCard, DataTable, Money, Num, Pct, RequirePermission, SelectField, Stat, StatusPill, SxBarChart, Tabs, Units, chartSummary, cx, tableFromSeries, type Column,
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
      title="Returns &amp; cores"
      section="Insights"
      subtitle="Three different things that are never added together."
      explain={
        <>
          A <strong>wrong-part return</strong> is a sellable part coming back. A
          A <strong>core</strong> is the old unit owed against a rebuilt part. They are kept
          apart because they mean entirely different things and are fixed in different ways.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Returns views" tabs={[
        { key: "returns", label: "Returns" },
        { key: "cores", label: "Cores" },
      ]}>
        {(tab) =>
          tab === "cores" ? <Cores by={values.by} onBy={(v) => set({ by: v })} />
          : <Returns />
        }
      </Tabs>
    </PageShell>
  );
}

function Returns() {
  const { data, loading, error, refresh } = useSx<{
    rate: number | null; rateReason: string | null;
    byMonth: Array<{ month: string; returned: number; sold: number; ratePct: number | null }>;
    byCustomer: Array<{ code: string | null; name: string | null; returned: number; sold: number; ratePct: number | null; link: { href: string } | null }>;
    byPart: Array<{ partNo: string; name: string; returned: number; sold: number; ratePct: number | null;
      abnormal: boolean; abnormalWhy: string | null; link: { href: string } }>;
    warnPct: number; asOf: string | null;
  }>("returns/overview");
  /* asOf is null only when no sale or return has ever been loaded */
  const hasData = data ? data.asOf !== null : undefined;

  const abnormal = (data?.byPart ?? []).filter((p) => p.abnormal);
  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;

  return (
    <>
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label="Returns rate" hero
          value={data?.rate === null || data?.rate === undefined ? null : <Pct value={data.rate} alreadyPercent decimals={1} />}
          reason={data?.rateReason ?? undefined}
          status={data?.rate === null || data?.rate === undefined ? undefined : data.rate > (data?.warnPct ?? 25) ? "bad" : "good"}
          asOf={data?.asOf} source="erp" loading={loading}
          help="Units coming back as a share of units sold, over twelve months." />
        <Stat label="Parts with an abnormal rate" value={hasData === false ? null : <Num value={abnormal.length} />} loading={loading}
          reason="No sales have been loaded yet."
          status={hasData === false ? undefined : abnormal.length > 0 ? "warn" : "good"}
          help="A high return rate on one part usually means its fitment data is wrong." />
        <Stat label="Customers returning the most"
          value={hasData === false ? null : <Num value={(data?.byCustomer ?? []).length} />}
          reason="No sales have been loaded yet." loading={loading} />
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
            loading={loading} pageSize={10} hasData={hasData}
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
        loading={loading} pageSize={25} hasData={hasData}
        empty={{ title: "Nothing has come back" }}
      />
    </>
  );
}


function Cores({ by, onBy }: { by: string; onBy: (v: string) => void }) {
  const { currency } = useAccess();
  const active = by || "customer";
  const { data, loading, error, refresh } = useSx<{
    by: string;
    rows: Array<{ key: string; name: string | null; due: number; value: number; oldest: string;
      daysOutstanding: number | null; returnRatePct: number | null; link: { href: string } }>;
    total: number;
    totals: { due: number; value: number; returnRatePct: number | null };
    asOf: string | null;
  }>("returns/cores", { by: active, limit: 50 });
  const hasData = data ? data.asOf !== null : undefined;
  const none = hasData === false ? "No sales have been loaded yet." : undefined;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Cores owed to us" hero value={none ? null : <Units value={data?.totals.due ?? null} />} reason={none} loading={loading}
          asOf={data?.asOf} source="erp"
          help="Old units customers have not returned against a rebuilt part." />
        <Stat label="Money tied up in them" value={none ? null : <Money value={data?.totals.value ?? null} currency={currency} compact />} reason={none} loading={loading} />
        <Stat label="Core return rate"
          value={data?.totals.returnRatePct === null || data?.totals.returnRatePct === undefined ? null
            : <Pct value={data.totals.returnRatePct} alreadyPercent decimals={1} />}
          reason="No reman part has been sold yet."
          status={data?.totals.returnRatePct == null ? undefined : data.totals.returnRatePct < 70 ? "warn" : "good"} loading={loading} />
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
        loading={loading} error={error} onRetry={refresh} total={data?.total} pageSize={25} hasData={hasData}
        empty={{ reason: "clear", title: "No cores outstanding", description: "Every old unit has come back." }}
      />
    </>
  );
}
