"use client";
import * as React from "react";
import {
  Button, Card, ChartCard, DataTable, EmptyState, Pct, ProgressBar,
  RequirePermission, SearchBox, Skeleton, Stat, SxLineChart, Tabs, Units, chartSummary,
  cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useParams } from "@/lib/sx/page";
import { formatMonth, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

interface Breakdown { name: string; rate: number | null; carrying: number; lines: number; reason: string | null; notReported: string[] }
type Rate = { rate: number | null; carrying?: number; inStock?: number; notReported?: string[]; negative?: string[]; reason?: string };
interface Overview {
  target: number; definition: string;
  /* every main store and branch together, then each kind on its own
     (server/measures.ts fillRateFor) */
  overall: Rate; main: Rate; branch: Rate;
  byBranch: Breakdown[]; byRegion: Breakdown[]; byGroup: Breakdown[]; byClass: Breakdown[];
  history: Array<{ month: string; rate: number | null }>;
  weakest: Array<{ partNo: string; name: string; group: string | null; rate: number | null; carrying: number; link: { href: string } }>;
  asOf: string;
}

export default function FillRatePage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "partNo", "branch", "group", "class", "region"]);
  return (
    <PageShell
      title="Fill rate"
      section="Stock"
      subtitle="The number a customer feels when they ask for a part."
      explain={
        <>
          A store <strong>carries</strong> a part if it held or sold it in the last six months.
          The fill rate is the share of those stores that have it on the shelf today, counted
          over every main store and branch. A store that did not report is <strong>listed, never counted as empty</strong> &mdash;
          an unknown shelf is not an empty one. A negative balance counts as empty, because you
          cannot sell from it.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Fill rate views" tabs={[
        { key: "overview", label: "Overview" },
        { key: "first-pick", label: "First pick" },
        { key: "new-lines", label: "New lines" },
        { key: "part", label: "One part" },
      ]}>
        {(tab) =>
          tab === "first-pick" ? <FirstPick />
          : tab === "new-lines" ? <NewLines />
          : tab === "part" ? <OnePart partNo={values.partNo} onPick={(v) => set({ partNo: v })} />
          : <OverviewTab values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

function rateTone(rate: number | null, target: number) {
  if (rate === null) return "neutral" as const;
  return rate >= target ? "good" as const : rate >= target - 10 ? "warn" as const : "bad" as const;
}

function BreakdownCard({ title, rows, target }: { title: string; rows: Breakdown[] | undefined; target: number }) {
  return (
    <Card title={title} subtitle="Worst first">
      {!rows ? <Skeleton className="h-40" />
        : rows.length === 0 ? <EmptyState reason="nodata" compact />
        : (
          <ul className="flex flex-col gap-2.5">
            {rows.slice(0, 12).map((r) => (
              <li key={r.name}>
                {r.rate === null ? (
                  <div className="flex items-start justify-between gap-2 text-[13px]">
                    <span className="truncate font-medium">{r.name}</span>
                    <span className="shrink-0 text-right text-[12px] text-muted">Needs data</span>
                  </div>
                ) : (
                  <ProgressBar label={`${r.name} (${formatNumber(r.carrying)} carry it)`}
                    value={r.rate} max={100} valueLabel={`${r.rate.toFixed(0)}%`}
                    tone={rateTone(r.rate, target)} />
                )}
                {r.reason && <p className="mt-0.5 text-[11px] text-muted">{r.reason}</p>}
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}

function OverviewTab({ values }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, refreshing } = useSx<Overview>("fill-rate/overview",
    { region: values.region, group: values.group, class: values.class });

  const notReported = data?.overall.notReported ?? [];
  const negative = data?.overall.negative ?? [];

  return (
    <>
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Fill rate, all stores"
          value={data?.overall.rate === null || data?.overall.rate === undefined ? null
            : <Pct value={data.overall.rate} alreadyPercent decimals={1} />}
          reason={data?.overall.reason}
          status={rateTone(data?.overall.rate ?? null, data?.target ?? 90)}
          help={data ? `${data.definition} The target is ${data.target}%, set under Settings, Stock levels.` : undefined}
          asOf={data?.asOf} source="erp" loading={loading} hero
        />
        <Stat
          label="Main store fill rate"
          value={data?.main.rate === null || data?.main.rate === undefined ? null
            : <Pct value={data.main.rate} alreadyPercent decimals={1} />}
          reason={data?.main.reason}
          status={rateTone(data?.main.rate ?? null, data?.target ?? 90)}
          asOf={data?.asOf} source="erp" loading={loading}
        />
        <Stat
          label="Branch fill rate"
          value={data?.branch.rate === null || data?.branch.rate === undefined ? null
            : <Pct value={data.branch.rate} alreadyPercent decimals={1} />}
          reason={data?.branch.reason}
          status={rateTone(data?.branch.rate ?? null, data?.target ?? 90)}
          asOf={data?.asOf} source="erp" loading={loading}
        />
        <Stat
          label="Stores that did not report"
          value={data?.overall.rate === null ? null : <Units value={notReported.length} />}
          reason={data?.overall.reason}
          status={data?.overall.rate === null ? undefined : notReported.length > 0 ? "warn" : "good"}
          help="These are listed rather than counted as empty, so they do not drag the rate down. They are also a data-quality problem."
          loading={loading}
          href={sxHref.quality()}
        />
      </div>

      {(notReported.length > 0 || negative.length > 0) && (
        <Card className="mb-4" title="What is not counted">
          {notReported.length > 0 && (
            <p className="text-[13px]">
              <span className="font-semibold">{notReported.length} stores did not report:</span>{" "}
              {notReported.join(", ")}. They are left out of the rate rather than counted as empty.
            </p>
          )}
          {negative.length > 0 && (
            <p className={cx("text-[13px]", notReported.length > 0 && "mt-2")}>
              <span className="font-semibold">{negative.length} have a negative balance:</span>{" "}
              {negative.join(", ")}. A negative balance is a counting error, and counts as empty.
            </p>
          )}
        </Card>
      )}

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Fill rate over the year"
          subtitle={`Against a target of ${data?.target ?? 90}%`}
          asOf={data?.asOf} source="erp" loading={loading} refreshing={refreshing}
          summary={chartSummary(data?.history ?? [], "month", [{ key: "rate", label: "Fill rate" }], { noun: "Fill rate" })}
          table={tableFromSeries(data?.history ?? [], "month", [{ key: "rate", label: "Fill rate" }],
            { xHeader: "Month", xFormat: (m) => formatMonth(m), format: (v) => (v === null ? "—" : `${v.toFixed(1)}%`) })}
        >
          <SxLineChart
            data={(data?.history ?? []) as unknown as Array<Record<string, unknown>>}
            xKey="month" xFormat={(m) => formatMonth(m)}
            series={[{ key: "rate", label: "Fill rate" }]}
            format={(v) => (v === null ? "—" : `${v.toFixed(1)}%`)}
          />
        </ChartCard>

        <Card title="Weakest parts" subtitle="Carried in at least three places" padding="none">
          <DataTable
            caption="Weakest parts by fill rate"
            className="border-0 shadow-none"
            columns={[
              { key: "partNo", header: "Part", priority: 0,
                render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
                  <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
              { key: "group", header: "Group", priority: 2, render: (r) => r.group ?? "—" },
              { key: "rate", header: "Fill rate", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.rate,
                render: (r) => <Pct value={r.rate} alreadyPercent decimals={0} /> },
              { key: "carrying", header: "Carried by", priority: 3, numeric: true, render: (r) => <Units value={r.carrying} /> },
            ] as Array<Column<Overview["weakest"][number]>>}
            rows={data?.weakest}
            rowKey={(r) => r.partNo}
            rowHref={(r) => r.link.href}
            loading={loading}
            pageSize={10}
            empty={{ title: "No part is carried widely enough to rank" }}
          />
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <BreakdownCard title="By store" rows={data?.byBranch} target={data?.target ?? 90} />
        <BreakdownCard title="By part group" rows={data?.byGroup} target={data?.target ?? 90} />
        <BreakdownCard title="By movement class" rows={data?.byClass} target={data?.target ?? 90} />
      </div>
    </>
  );
}

function FirstPick() {
  const { data, loading } = useSx<{
    target: number;
    overall: { rate: number | null; reason?: string };
    rows: Array<{ code: string; name: string; rate: number | null; requested: number | null; filled: number | null; reason: string | null; link: { href: string } }>;
    note: string;
    asOf: string;
  }>("fill-rate/first-pick");

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label="First pick" hero
          value={data?.overall.rate === null || data?.overall.rate === undefined ? null
            : <Pct value={data.overall.rate} alreadyPercent decimals={1} />}
          reason={data?.overall.reason}
          status={rateTone(data?.overall.rate ?? null, data?.target ?? 85)}
          asOf={data?.asOf} source="counter" loading={loading}
          help="Lines filled from the shelf at the first ask, divided by lines requested. It needs store staff to log the requests they could not fill." />
        <Stat label="Target" value={data ? <Pct value={data.target} alreadyPercent decimals={0} /> : null} loading={loading} />
        <Stat label="Stores measured"
          value={<Units value={(data?.rows ?? []).filter((r) => r.rate !== null).length} />}
          loading={loading}
          help="A store only appears here once somebody has logged a lost sale there." />
      </div>
      <DataTable
        caption="First pick by store"
        columns={[
          { key: "name", header: "Store", priority: 0, render: (r) => r.name },
          { key: "rate", header: "First pick", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.rate,
            render: (r) => r.rate === null
              ? <span className="text-muted" title={r.reason ?? ""}>Needs data</span>
              : <Pct value={r.rate} alreadyPercent decimals={1} /> },
          { key: "requested", header: "Lines asked for", priority: 2, numeric: true, render: (r) => <Units value={r.requested} /> },
          { key: "filled", header: "Filled", priority: 3, numeric: true, render: (r) => <Units value={r.filled} /> },
          { key: "reason", header: "", render: (r) => r.reason ? <span className="text-[12px] text-muted">{r.reason}</span> : null },
        ]}
        rows={data?.rows}
        rowKey={(r) => r.code}
        rowHref={(r) => r.link.href}
        loading={loading}
        empty={{ reason: "nodata", title: "Nothing to measure yet", description: "First pick needs store staff to log the requests they could not fill, on the Lost sales page." }}
      />
    </>
  );
}

function NewLines() {
  const { data, loading } = useSx<{
    rows: Array<{ partNo: string; launchedOn: string | null; rate: number | null; reason: string | null; carrying: number; link: { href: string } }>;
    total: number; target: number; empty: string | null; asOf: string;
  }>("fill-rate/new-lines");

  if (!loading && data?.empty) {
    return <Card><EmptyState title="No new lines to measure" description={data.empty} /></Card>;
  }
  return (
    <DataTable
      caption="Fill rate of newly ranged parts"
      columns={[
        { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
        { key: "launchedOn", header: "Launched", priority: 2, render: (r) => r.launchedOn ?? "—" },
        { key: "rate", header: "Fill rate", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.rate,
          render: (r) => r.rate === null
            ? <span className="text-muted" title={r.reason ?? ""}>Needs data</span>
            : <Pct value={r.rate} alreadyPercent decimals={0} /> },
        { key: "carrying", header: "Carried by", priority: 3, numeric: true, render: (r) => <Units value={r.carrying} /> },
      ]}
      rows={data?.rows} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
      loading={loading} total={data?.total}
      empty={{ title: "No new lines", description: "Nothing has been launched inside the window." }}
    />
  );
}

function OnePart({ partNo, onPick }: { partNo: string; onPick: (v: string) => void }) {
  const [typed, setTyped] = React.useState(partNo);
  React.useEffect(() => setTyped(partNo), [partNo]);
  const { data, loading, error } = useSx<{
    partNo: string; target: number;
    overall: { rate: number | null; carrying?: number; inStock?: number; notReported?: string[]; reason?: string };
    byBranch: Array<{ code: string; name: string; kindLabel?: string; region: string | null; onHand: number | null; inStock: boolean; reported: boolean; reason: string | null }>;
    history: Array<{ month: string; rate: number | null }>;
    chain: { parts: string[]; note: string } | null;
    asOf: string;
  }>(partNo ? "fill-rate/part" : null, { partNo });

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onPick(typed.trim()); }}>
          <SearchBox defaultValue={partNo} onSearch={(v) => { setTyped(v); onPick(v); }}
            placeholder="Type a part number" label="Part number" />
          <Button type="submit" variant="primary">Show it</Button>
        </form>
      </div>

      {!partNo && <Card><EmptyState title="Choose a part"
        description="You will see how often it is on the shelf, store by store, over the year." /></Card>}
      {partNo && error && <Card><EmptyState title="We could not find that part" description={error.message} /></Card>}

      {data && (
        <>
          {data.chain && (
            <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
              {data.chain.note} Its chain: {data.chain.parts.join(" → ")}.
            </p>
          )}
          <div className="mb-4 grid gap-4 sm:grid-cols-3">
            <Stat label="Fill rate" hero
              value={data.overall.rate === null ? null : <Pct value={data.overall.rate} alreadyPercent decimals={1} />}
              reason={data.overall.reason}
              status={rateTone(data.overall.rate, data.target)}
              asOf={data.asOf} source="erp" loading={loading} />
            <Stat label="Stores that carry it" value={<Units value={data.overall.carrying ?? null} />} loading={loading} />
            <Stat label="Of those, with stock" value={<Units value={data.overall.inStock ?? null} />} loading={loading} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <ChartCard title="Over the year" asOf={data.asOf} source="erp" loading={loading}
              summary={chartSummary(data.history, "month", [{ key: "rate", label: "Fill rate" }], { noun: "Fill rate" })}
              table={tableFromSeries(data.history, "month", [{ key: "rate", label: "Fill rate" }],
                { xHeader: "Month", xFormat: (m) => formatMonth(m) })}>
              <SxLineChart data={data.history as unknown as Array<Record<string, unknown>>}
                xKey="month" xFormat={(m) => formatMonth(m)}
                series={[{ key: "rate", label: "Fill rate" }]}
                format={(v) => (v === null ? "—" : `${v.toFixed(1)}%`)} />
            </ChartCard>

            <Card title="Store by store" padding="none">
              <DataTable caption="This part, store by store" className="border-0 shadow-none"
                columns={[
                  { key: "name", header: "Store", priority: 0, render: (r) => r.kindLabel ? `${r.name} · ${r.kindLabel}` : r.name },
                  { key: "onHand", header: "On hand", priority: 1, numeric: true,
                    render: (r) => r.reported ? <Units value={r.onHand} /> : <span className="text-muted">Did not report</span> },
                  { key: "inStock", header: "On the shelf", priority: 2,
                    render: (r) => !r.reported ? <span className="text-muted">Not counted</span>
                      : r.inStock ? <span className="text-good-ink">Yes</span> : <span className="text-bad-ink">No</span> },
                  { key: "reason", header: "", render: (r) => r.reason ? <span className="text-[12px] text-muted">{r.reason}</span> : null },
                ]}
                rows={data.byBranch} rowKey={(r) => r.code} pageSize={20}
                empty={{ title: "No store carries this part" }} />
            </Card>
          </div>
        </>
      )}
      {partNo && loading && <Skeleton className="h-64 rounded-xl" />}
    </>
  );
}

