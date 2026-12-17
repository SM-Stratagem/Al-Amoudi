"use client";
import * as React from "react";
import { CircleCheck, Plus, TrendingDown } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, Money, Num,
  RequirePermission, SearchBox, SelectField, Skeleton, Stat, StatusPill, SxBarChart,
  Tabs, Units, chartSummary, cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatMonth, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function LostSalesPage() {
  return <RequirePermission anyOf={["sales.view", "lostsale.capture"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values, set } = useParams(["tab", "branch", "reason", "group", "partNo", "customer"]);
  return (
    <PageShell
      title="Lost sales"
      section="Insights"
      subtitle="What we were asked for and could not sell."
      explain={
        <>
          There are two separate things here, and they are <strong>never added together</strong>.
          <strong> Recorded</strong> is what a salesman logged when they turned somebody
          away: the single most valuable thing anybody records in this product.
          <strong> Estimated</strong> is a statistical guess at what an empty shelf cost us,
          worked out by comparing a store with the others. Where too few stores are
          comparable it reads &ldquo;cannot be measured&rdquo;, never zero.
        </>
      }
      actions={can("lostsale.capture")
        ? <Button size="sm" variant="primary" icon={Plus} href="?tab=capture">Log a lost sale</Button>
        : undefined}
      filters={values.tab}
    >
      <Tabs ariaLabel="Lost sales views" tabs={[
        { key: "capture", label: "Log one", hidden: !can("lostsale.capture") },
        { key: "recorded", label: "Recorded" },
        { key: "estimated", label: "Estimated", hidden: !can("sales.view") },
        { key: "range-gaps", label: "Range gaps", hidden: !can("sales.view") },
      ]}>
        {(tab) =>
          tab === "recorded" ? <Recorded values={values} set={set} />
          : tab === "estimated" ? <Estimated />
          : tab === "range-gaps" ? <RangeGaps />
          : <Capture />
        }
      </Tabs>
    </PageShell>
  );
}

/* ------------------------------------------------------- the capture form */

function Capture() {
  const { me } = useAccess();
  const { data: reasons } = useSx<{ rows: Array<{ value: string; label: string }> }>("lost-sales/reasons");
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const { data: customers } = useSx<{ rows: Array<{ code: string; name: string }> }>("accounts/list", { limit: 300 });
  /* every selling store: a main store turns customers away too */
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");

  const [partNo, setPartNo] = React.useState("");
  const [freeText, setFreeText] = React.useState("");
  const [qty, setQty] = React.useState("1");
  const [reason, setReason] = React.useState("no_stock");
  const [branch, setBranch] = React.useState("");
  const [customer, setCustomer] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);

  React.useEffect(() => {
    const scoped = me?.scope.locations?.[0];
    if (scoped && !branch) setBranch(scoped);
    else if (!branch && branches[0]) setBranch(branches[0].code);
  }, [me, branches, branch]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "lost-sales", {
        partNo: partNo || undefined, freeText: freeText || undefined,
        qty: Number(qty), reason, branch, customerCode: customer || undefined,
      }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("lost-sales");
      setPartNo(""); setFreeText(""); setQty("1");
      setDone(true);
      setTimeout(() => setDone(false), 2500);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-xl">
      <Card title="Log a request you could not fill"
        subtitle="Three fields and a save. It takes a few seconds and it is worth more than any report on this site.">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label>
            <span className="mb-1 block text-[12px] font-semibold">What was asked for?</span>
            <input value={partNo} onChange={(e) => { setPartNo(e.target.value); if (e.target.value) setFreeText(""); }}
              placeholder="Part number, if you know it" autoComplete="off"
              className="sx-focus min-h-[48px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px]" />
            <span className="mt-1 block text-[12px] text-muted">
              Do not know the number? Describe it instead &mdash; that is just as useful.
            </span>
            <input value={freeText} onChange={(e) => { setFreeText(e.target.value); if (e.target.value) setPartNo(""); }}
              placeholder="Water pump for a 2016 Hilux"
              className="sx-focus mt-1 min-h-[48px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px]" />
          </label>

          <label>
            <span className="mb-1 block text-[12px] font-semibold">How many?</span>
            <input type="number" inputMode="numeric" min={1} value={qty} onChange={(e) => setQty(e.target.value)}
              className="sx-focus sx-tabular min-h-[48px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px]" />
          </label>

          <fieldset>
            <legend className="mb-1 text-[12px] font-semibold">Why could you not sell it?</legend>
            <div className="flex flex-col gap-1.5">
              {(reasons?.rows ?? []).map((r) => (
                <label key={r.value}
                  className={cx("flex min-h-[48px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-[14px]",
                    reason === r.value ? "border-primary bg-primary-soft font-semibold" : "border-line hover:bg-cream")}>
                  <input type="radio" name="reason" value={r.value} checked={reason === r.value}
                    onChange={() => setReason(r.value)} className="sx-focus" />
                  {r.label}
                </label>
              ))}
            </div>
          </fieldset>

          <SelectField label="Which store?" value={branch} onChange={(e) => setBranch(e.target.value)}
            options={branches.map((b) => ({ value: b.code, label: `${b.name} · ${b.kind === "store" ? "Main store" : "Branch"}` }))} />

          <SelectField label="Which customer? (optional)" value={customer} onChange={(e) => setCustomer(e.target.value)}
            placeholder="Nobody in particular"
            options={(customers?.rows ?? []).map((c) => ({ value: c.code, label: c.name }))} />

          {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}

          <Button type="submit" variant="primary" size="lg" full loading={busy}
            icon={done ? CircleCheck : TrendingDown}>
            {done ? "Logged — thank you" : "Save it"}
          </Button>
        </form>
      </Card>
    </div>
  );
}

/* ----------------------------------------------------------- the recorded */

function Recorded({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency, can } = useAccess();
  const { data: summary, loading: sumLoading } = useSx<{
    month: string; linesLost: number | null; unitsLost: number | null;
    valueAtList: number | null; valueNote: string | null; repeatRequests: number;
    byMonth: Array<{ month: string; lines: number; units: number }>;
    byReason: Array<{ reason: string; label: string; lines: number; units: number }>;
    asOf: string;
  }>("lost-sales/summary", { branch: values.branch });

  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ id: number; date: string; partNo: string | null; partName: string | null; freeText: string | null;
      group: string | null; locationCode: string; locationName: string; qty: number;
      reason: string; reasonLabel: string; customerCode: string | null; customerName: string | null;
      capturedBy: string | null; valueAtList: number | null; repeatCount: number; link: { href: string } | null }>;
    total: number; rollup: Array<{ key: string; times: number; units: number }>; asOf: string;
  }>("lost-sales/recorded", { ...values, limit: 50 });

  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const { data: filters } = useSx<{ groups: Array<{ value: string; label: string }> }>("parts/filters");
  /* every selling store: a main store turns customers away too */
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");

  return (
    <>
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Lines lost this month" icon={TrendingDown} hero
          value={<Num value={summary?.linesLost ?? null} />}
          asOf={summary?.asOf} source="counter" loading={sumLoading}
          help="Each one is a request a salesman could not fill." />
        <Stat label="Units lost" value={<Units value={summary?.unitsLost ?? null} />} loading={sumLoading} />
        {can("sales.view") && (
          <Stat label="Value at list" value={<Money value={summary?.valueAtList ?? null} currency={currency} compact />}
            reason={summary?.valueNote ?? undefined} loading={sumLoading} />
        )}
        <Stat label="Repeat requests for parts we do not range"
          value={<Num value={summary?.repeatRequests ?? null} />} loading={sumLoading}
          status={summary && summary.repeatRequests > 0 ? "warn" : "good"}
          href={sxHref.lostSales({ tab: "range-gaps" })} />
      </div>

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        <ChartCard title="Lines lost by month" asOf={summary?.asOf} source="counter" loading={sumLoading}
          legend={[{ key: "lines", label: "Lines" }, { key: "units", label: "Units" }]} legendKind="swatch"
          summary={chartSummary(summary?.byMonth ?? [], "month",
            [{ key: "lines", label: "Lines" }], { noun: "Lost sales" })}
          table={tableFromSeries(summary?.byMonth ?? [], "month",
            [{ key: "lines", label: "Lines" }, { key: "units", label: "Units" }],
            { xHeader: "Month", xFormat: (m) => formatMonth(m) })}>
          <SxBarChart data={(summary?.byMonth ?? []) as unknown as Array<Record<string, unknown>>}
            xKey="month" xFormat={(m) => formatMonth(m)}
            series={[{ key: "lines", label: "Lines" }, { key: "units", label: "Units" }]} />
        </ChartCard>

        <Card title="Why they were lost" subtitle="Last three months">
          {sumLoading ? <Skeleton className="h-40" /> : (
            <ul className="flex flex-col gap-2.5">
              {(summary?.byReason ?? []).map((r) => {
                const total = (summary?.byReason ?? []).reduce((a, x) => a + x.lines, 0) || 1;
                return (
                  <li key={r.reason}>
                    <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                      <span className="truncate">{r.label}</span>
                      <span className="sx-tabular shrink-0 font-semibold">{formatNumber(r.lines)}</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-cream">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${(r.lines / total) * 100}%` }} />
                    </div>
                  </li>
                );
              })}
              {(summary?.byReason ?? []).length === 0 && (
                <li className="text-[13px] text-muted">Nothing logged in the last three months.</li>
              )}
            </ul>
          )}
        </Card>
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SelectField label="Store" value={values.branch} onChange={(e) => set({ branch: e.target.value })}
          placeholder="Every store" className="md:w-52"
          options={branches.map((b) => ({ value: b.code, label: `${b.name} · ${b.kind === "store" ? "Main store" : "Branch"}` }))} />
        <SelectField label="Why" value={values.reason} onChange={(e) => set({ reason: e.target.value })}
          placeholder="Any reason" className="md:w-56"
          options={(summary?.byReason ?? []).map((r) => ({ value: r.reason, label: r.label }))} />
        <SelectField label="Group" value={values.group} onChange={(e) => set({ group: e.target.value })}
          placeholder="Every group" className="md:w-44" options={filters?.groups ?? []} />
        <SearchBox defaultValue={values.partNo} onSearch={(v) => set({ partNo: v })} placeholder="A part number" />
      </div>

      <DataTable
        caption="Recorded lost sales"
        columns={[
          { key: "date", header: "When", priority: 3, sortable: true, sortValue: (r) => r.date,
            render: (r) => formatDateShort(r.date) },
          { key: "what", header: "Asked for", priority: 0,
            render: (r) => <span className="block">
              <span className="font-medium">{r.partNo ?? r.freeText}</span>
              {r.partName && <span className="block truncate text-[12px] text-muted">{r.partName}</span>}
              {!r.partNo && <span className="block text-[12px] text-muted">Described by the salesman &mdash; we do not range it</span>}
            </span> },
          { key: "locationName", header: "Branch", priority: 2, render: (r) => r.locationName },
          { key: "qty", header: "Units", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.qty,
            render: (r) => <Units value={r.qty} /> },
          { key: "reasonLabel", header: "Why", priority: 4, render: (r) => r.reasonLabel },
          { key: "repeatCount", header: "Asked again", priority: 5, numeric: true, sortable: true,
            sortValue: (r) => r.repeatCount,
            render: (r) => r.repeatCount > 1
              ? <span className="sx-chip bg-warn-soft text-warn-ink">{r.repeatCount} times</span>
              : <span className="text-muted">Once</span> },
          { key: "customerName", header: "Customer", render: (r) => r.customerName ?? <span className="text-muted">Not recorded</span> },
          ...(can("sales.view") ? [{
            key: "valueAtList", header: "Value at list", numeric: true,
            render: (r: { valueAtList: number | null }) => r.valueAtList === null
              ? <span className="text-muted" title="We do not range this part, so there is no price for it.">&mdash;</span>
              : <Money value={r.valueAtList} currency={currency} />,
          }] : []),
          { key: "capturedBy", header: "Logged by", render: (r) => r.capturedBy ?? "—" },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.id}
        rowHref={(r) => r.link?.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "Nothing logged", description: "When a salesman turns somebody away, this is where it lands." }}
      />
    </>
  );
}

/* ---------------------------------------------------------- the estimated */

function Estimated() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string | null; locationCode: string; region: string | null;
      expected: number; actual: number; lost: number; comparables: number; link: { href: string } }>;
    total: number; totalLostUnits: number | null; averagePerMonth: number | null;
    measurable: number; unmeasurable: number;
    method: string; cannotMeasureNote: string | null; asOf: string;
  }>("lost-sales/estimated", { limit: 50 });

  return (
    <>
      <Card className="mb-4" title="How this is worked out">
        <p className="text-[13px] leading-relaxed">{data?.method}</p>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Units we think we lost" value={<Units value={data?.totalLostUnits ?? null} compact />}
          reason="Nothing could be measured." loading={loading} asOf={data?.asOf} source="computed" />
        <Stat label="Average per month" value={<Num value={data?.averagePerMonth ?? null} decimals={0} />} loading={loading} />
        <Stat label="Lines we could measure" value={<Num value={data?.measurable ?? null} />} loading={loading} />
        <Stat label="Lines we could not" value={<Num value={data?.unmeasurable ?? null} />} loading={loading}
          help="Usually because too few branches in the region stock the same part to compare against." />
      </div>

      {data?.cannotMeasureNote && (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">{data.cannotMeasureNote}</p>
      )}

      <DataTable
        caption="Estimated lost sales"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "locationCode", header: "Branch", priority: 2, render: (r) => r.locationCode },
          { key: "expected", header: "We expected", priority: 3, numeric: true, render: (r) => <Num value={r.expected} decimals={1} /> },
          { key: "actual", header: "Actually sold", priority: 4, numeric: true, render: (r) => <Num value={r.actual} decimals={0} /> },
          { key: "lost", header: "Lost", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.lost,
            render: (r) => <span className="sx-tabular font-semibold text-bad-ink">{r.lost.toFixed(1)}</span> },
          { key: "comparables", header: "Branches compared", priority: 5, numeric: true, render: (r) => <Num value={r.comparables} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "Nothing could be estimated",
          description: "Either no shelf was empty, or too few branches are comparable to measure against." }}
      />
    </>
  );
}

/* ---------------------------------------------------------- range gaps */

function RangeGaps() {
  const { currency } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ key: string; partNo: string | null; name: string | null; group: string | null;
      description: string | null; requests: number; units: number; branches: number;
      valueAtList: number | null; vehicles: string[]; parcBehind: number | null; link: { href: string } | null }>;
    total: number; note: string; asOf: string;
  }>("lost-sales/range-gaps", { limit: 50 });

  return (
    <>
      <Card className="mb-4" title="This is the page that makes money"
        subtitle="Every row is something customers keep asking for that we do not sell them.">
        <p className="text-[13px] leading-relaxed">{data?.note}</p>
      </Card>

      <DataTable
        caption="Range gaps"
        columns={[
          { key: "what", header: "Asked for", priority: 0,
            render: (r) => <span className="block">
              <span className="font-medium">{r.partNo ?? r.description ?? r.key}</span>
              {r.name && <span className="block truncate text-[12px] text-muted">{r.name}</span>}
              {!r.partNo && <span className="block text-[12px] text-muted">Not in the catalogue at all</span>}
            </span> },
          { key: "requests", header: "Times asked", priority: 1, numeric: true, sortable: true,
            sortValue: (r) => r.requests,
            render: (r) => <span className="sx-tabular font-semibold">{formatNumber(r.requests)}</span> },
          { key: "units", header: "Units", priority: 2, numeric: true, render: (r) => <Units value={r.units} /> },
          { key: "branches", header: "Branches", priority: 3, numeric: true, render: (r) => <Num value={r.branches} /> },
          { key: "vehicles", header: "Fits", priority: 4,
            render: (r) => r.vehicles.length === 0
              ? <span className="text-muted">Not known</span>
              : <span className="text-[12px]">{r.vehicles.slice(0, 3).join(", ")}{r.vehicles.length > 3 ? ` +${r.vehicles.length - 3}` : ""}</span> },
          { key: "parcBehind", header: "Vehicles on the road", priority: 5, numeric: true, sortable: true,
            sortValue: (r) => r.parcBehind,
            render: (r) => r.parcBehind === null
              ? <span className="text-muted" title="No fitment on record for this, so we cannot size the opportunity.">Not known</span>
              : <Units value={r.parcBehind} compact /> },
          { key: "valueAtList", header: "Value at list", numeric: true,
            render: (r) => r.valueAtList === null
              ? <span className="text-muted">No price</span>
              : <Money value={r.valueAtList} currency={currency} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.key} rowHref={(r) => r.link?.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "No range gaps", description: "Nothing has been asked for repeatedly that we do not range." }}
      />
      <AsOfChip asOf={data?.asOf} source="counter" className="mt-3" />
      <p className="mt-2 text-[12px] text-muted">
        <StatusPill tone="info" label="What to do" /> Pick the rows with the most requests and the
        biggest parc behind them, and ask a supplier to quote.
      </p>
    </>
  );
}
