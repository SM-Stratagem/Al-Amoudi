"use client";
import {
  ErrorState, Card, Button, DataTable, Num, RequirePermission, Stat, Tabs, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function OpportunitiesPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values } = useParams(["tab"]);
  const { data: summary, loading, error: summaryError, refresh: refreshSummary } = useSx<{
    counts: { rangeGaps: number; eo: number; transfers: number; returns: number; depotExcess: number };
    asOf: string;
  }>("opportunities/summary");

  return (
    <PageShell
      title="Opportunities"
      section="Insights"
      subtitle="Money sitting on a shelf, or walking out of the door."
      explain={
        <>
          Every tab here is a list of things worth doing, with the figures behind each one so
          you can judge whether it is worth the trouble. Nothing is a recommendation without
          a reason attached to it.
        </>
      }
      filters={values.tab}
    >
      {summaryError && !summary && (
        <Card className="mb-4"><ErrorState compact message={summaryError} onRetry={refreshSummary} /></Card>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Range gaps" value={<Num value={summary?.counts.rangeGaps ?? null} />} loading={loading}
          href={sxHref.lostSales({ tab: "range-gaps" })} help="Parts customers keep asking for that we do not range." />
        <Stat label="E&O lines" value={<Num value={summary?.counts.eo ?? null} />} loading={loading}
          href={sxHref.ageing({ tab: "eo" })} />
        <Stat label="Transfers in flight" value={<Num value={summary?.counts.transfers ?? null} />} loading={loading}
          href={sxHref.transfers({ tab: "list" })} />
        <Stat label="Returns, 3 months" value={<Num value={summary?.counts.returns ?? null} />} loading={loading}
          href={sxHref.returns()} />
        <Stat label="Main store lines with stock" value={<Num value={summary?.counts.depotExcess ?? null} />} loading={loading} />
      </div>

      <Tabs ariaLabel="Opportunity views" tabs={[
        { key: "move", label: "Move stock" },
        { key: "excess", label: "Main store excess" },
        { key: "returns", label: "Reduce returns" },
      ]}>
        {(tab) =>
          tab === "excess" ? <DepotExcess />
          : tab === "returns" ? <ReturnsReduction />
          : <MoveStock />
        }
      </Tabs>
    </PageShell>
  );
}

function MoveStock() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; toCode: string; toName: string; toLostLines: number; toLostUnits: number;
      fromCode: string; fromName: string; fromOnHand: number; fromMonthlyDemand: number; fromSpare: number;
      suggestedQty: number; distanceKm: number | null; why: string; link: { href: string } }>;
    total: number; empty?: string;
  }>("transfers/suggested", { limit: 50 });

  return (
    <>
      <p className="mb-4 text-[13px] text-muted">
        One store is turning customers away for a part another store is sitting on. Moving it
        costs a delivery run and turns dead stock into a sale.
      </p>
      <DataTable
        caption="Stock worth moving"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
          { key: "fromName", header: "Sitting at", priority: 1, render: (r) => <span className="block">
            <span className="font-medium">{r.fromName}</span>
            <span className="block text-[12px] text-muted">{formatNumber(r.fromSpare)} spare</span></span> },
          { key: "toName", header: "Wanted at", priority: 2, render: (r) => <span className="block">
            <span className="font-medium">{r.toName}</span>
            <span className="block text-[12px] text-muted">{r.toLostLines} turned away</span></span> },
          { key: "suggestedQty", header: "Move", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.suggestedQty, render: (r) => <Units value={r.suggestedQty} /> },
          { key: "distanceKm", header: "Distance", priority: 4, numeric: true,
            render: (r) => r.distanceKm === null ? <span className="text-muted">&mdash;</span> : `${formatNumber(r.distanceKm)} km` },
          { key: "why", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.why}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.fromCode}|${r.toCode}`} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={refresh} total={data?.total} pageSize={25}
        empty={{ title: data?.empty ?? "Nothing to move", description: "No branch is short of something another has spare." }}
      />
      <Button className="mt-3" href={sxHref.transfers()}>Open the stock locator</Button>
    </>
  );
}

function DepotExcess() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; depotCode: string; depotName: string;
      onHand: number; monthlyDemand: number; need: number; excess: number; why: string; link: { href: string } }>;
    total: number; asOf: string | null; hasData: boolean;
  }>("opportunities/depot-excess", { limit: 50 });

  return (
    <DataTable
      caption="Main store stock beyond what it and its branch need"
      columns={[
        { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
          <span className="font-medium">{r.partNo}</span>
          <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
        { key: "depotName", header: "Main store", priority: 3, render: (r) => r.depotName },
        { key: "onHand", header: "On hand", priority: 1, numeric: true, render: (r) => <Units value={r.onHand} /> },
        { key: "need", header: "Three months' need", priority: 2, numeric: true, render: (r) => <Units value={r.need} /> },
        { key: "excess", header: "Excess", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.excess,
          render: (r) => <span className="sx-tabular font-semibold text-warn-ink">{formatNumber(r.excess)}</span> },
        { key: "why", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.why}</span> },
      ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
      rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.depotCode}`} rowHref={(r) => r.link.href}
      loading={loading} error={error} onRetry={refresh} total={data?.total} pageSize={25} hasData={data?.hasData}
      empty={{ reason: "clear", title: "No main store is holding more than it needs" }}
    />
  );
}

function ReturnsReduction() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; returned: number; sold: number;
      ratePct: number | null; fitmentRows: number; likelyCause: string; link: { href: string } }>;
    total: number; asOf: string | null;
  }>("opportunities/returns-reduction", { limit: 50 });

  return (
    <>
      <p className="mb-4 text-[13px] text-muted">
        A part that keeps coming back usually has bad fitment data behind it: somebody matched it
        to the wrong vehicle. Fixing the fitment stops the returns at source.
      </p>
      <DataTable
        caption="Parts worth fixing to stop returns"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "returned", header: "Returned", priority: 1, numeric: true, sortable: true,
            sortValue: (r) => r.returned, render: (r) => <Units value={r.returned} /> },
          { key: "ratePct", header: "Rate", priority: 2, numeric: true,
            render: (r) => r.ratePct === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx("sx-tabular", r.ratePct > 25 && "font-semibold text-bad-ink")}>{r.ratePct.toFixed(1)}%</span> },
          { key: "fitmentRows", header: "Vehicles listed", priority: 3, numeric: true,
            render: (r) => r.fitmentRows === 0
              ? <span className="font-semibold text-bad-ink" title="No fitment at all">0</span>
              : <Num value={r.fitmentRows} /> },
          { key: "likelyCause", header: "Likely cause", render: (r) => <span className="text-[12px] text-muted">{r.likelyCause}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={refresh} total={data?.total} pageSize={25}
        hasData={data ? data.asOf !== null : undefined}
        empty={{ reason: "clear", title: "Nothing is coming back often enough to look into" }}
      />
    </>
  );
}
