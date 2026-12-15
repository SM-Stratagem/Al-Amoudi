"use client";
import { CircleAlert, Plane, Search, ShieldCheck } from "lucide-react";
import {
  AsOfChip, Button, DataTable, Num, RequirePermission, Stat, StatusPill,
  Tabs, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useParams } from "@/lib/sx/page";
import { formatDateShort } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

interface Entry {
  partNo: string; name: string; locationCode: string; locationName: string;
  onHand: number | null; coverDays: number | null; leadDays: number | null;
  suggestedQty: number; mode: string | null; modeReason: string | null;
  runsOutOn: string | null; arrivesOn: string | null; reason: string;
  urgency: string; inTime: boolean | null; link: { href: string };
}

export default function ReplenishmentPage() {
  return <RequirePermission perm="replenishment.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values } = useParams(["tab"]);
  const { data, loading, error, refresh } = useSx<{
    atRisk: Entry[]; needsFaster: Entry[]; verify: Entry[]; covered: Entry[];
    counts: { atRisk: number; needsFaster: number; verify: number; covered: number };
    showing: number; asOf: string;
    /* false while the plan is empty: no zero here means "nothing at risk" */
    hasData?: boolean;
  }>("replenishment/review", {}, { poll: 60_000 });
  const empty = data?.hasData === false;
  const count = (n: number | undefined) => (empty || n === undefined ? null : <Num value={n} />);
  const noPlan = empty ? "No stock plan has been loaded yet." : undefined;

  const columns: Array<Column<Entry>> = [
    { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
      render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
        <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
    { key: "locationName", header: "Where", priority: 5, render: (r) => r.locationName },
    { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
      render: (r) => <Units value={r.onHand} /> },
    { key: "coverDays", header: "Days of cover", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.coverDays,
      render: (r) => r.coverDays === null
        ? <span className="text-muted">Needs data</span>
        : <span className={cx(r.leadDays !== null && r.coverDays < r.leadDays && "font-semibold text-bad-ink")}>
            {Math.round(r.coverDays)}
          </span> },
    { key: "runsOutOn", header: "Runs out", priority: 3,
      render: (r) => r.runsOutOn ? formatDateShort(r.runsOutOn) : <span className="text-muted">Cannot be told</span> },
    { key: "arrivesOn", header: "Would arrive", priority: 4,
      render: (r) => r.arrivesOn
        ? <span className={cx(r.inTime === false && "font-semibold text-bad-ink")}>
            {formatDateShort(r.arrivesOn)}{r.inTime === false ? " (too late)" : ""}
          </span>
        : <span className="text-muted">&mdash;</span> },
    { key: "suggestedQty", header: "Order", priority: 6, numeric: true, render: (r) => <Units value={r.suggestedQty} /> },
    { key: "mode", header: "Mode",
      render: (r) => r.mode
        ? <span className={cx("sx-chip", r.mode === "vor" || r.mode === "air" ? "bg-warn-soft text-warn-ink" : "bg-cream text-muted")}
            title={r.modeReason ?? ""}>{r.mode.toUpperCase()}</span>
        : <span className="text-muted">&mdash;</span> },
    { key: "reason", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.reason}</span> },
  ];

  const table = (rows: Entry[] | undefined, total: number, copy: { title: string; description: string; reason?: "clear" }) => (
    <DataTable caption="Replenishment review" columns={columns} rows={rows}
      rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => r.link.href}
      loading={loading} error={error} onRetry={() => void refresh()} pageSize={25} empty={copy}
      hasData={data ? data.hasData !== false : undefined}
      total={total}
      footer={rows && total > rows.length
        ? <>Showing the worst <span className="sx-tabular font-semibold">{rows.length}</span> of{" "}
           <span className="sx-tabular font-semibold">{total}</span>. Use the reorder sheet to work through them all.</>
        : undefined} />
  );

  return (
    <PageShell
      title="Replenishment"
      section="Stock"
      subtitle="What is at risk, what needs air freight, and what cannot be judged."
      explain={
        <>
          A line is <strong>at risk</strong> when stock will run out before a new order can
          arrive. A line <strong>needs a faster mode</strong> when sea would arrive too late,
          or the stores it feeds are already running dry. A line to <strong>verify</strong>
          has no tracked balance, so we will not pretend to know what is on the shelf.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="plan" /> : undefined}
      actions={<Button size="sm" variant="primary" href={sxHref.reorder()}>Open the reorder sheet</Button>}
      filters={values.tab}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="At risk" icon={CircleAlert} value={count(data?.counts.atRisk)} reason={noPlan}
          status={!data || empty ? undefined : data.counts.atRisk > 0 ? "bad" : "good"} loading={loading} />
        <Stat label="Needs a faster mode" icon={Plane} value={count(data?.counts.needsFaster)} reason={noPlan}
          status={!data || empty ? undefined : data.counts.needsFaster > 0 ? "warn" : "good"} loading={loading} />
        <Stat label="Verify the stock" icon={Search} value={count(data?.counts.verify)} reason={noPlan} loading={loading}
          help="These stores do not report a balance, so we cannot say what is on the shelf." />
        <Stat label="Covered" icon={ShieldCheck} value={count(data?.counts.covered)} reason={noPlan} loading={loading} />
      </div>

      <Tabs ariaLabel="Replenishment views" tabs={[
        { key: "at-risk", label: "At risk", count: data?.counts.atRisk },
        { key: "faster", label: "Needs a faster mode", count: data?.counts.needsFaster },
        { key: "verify", label: "Verify stock", count: data?.counts.verify },
        { key: "covered", label: "Covered", count: data?.counts.covered },
      ]}>
        {(tab) =>
          tab === "faster" ? table(data?.needsFaster, data?.counts.needsFaster ?? 0, {
            reason: "clear", title: "Nothing needs air freight",
            description: "Every line can arrive in time by its usual mode." })
          : tab === "verify" ? table(data?.verify, data?.counts.verify ?? 0, {
            reason: "clear", title: "Nothing to verify",
            description: "Every store reports a balance we can use." })
          : tab === "covered" ? table(data?.covered, data?.counts.covered ?? 0, {
            title: "Nothing is covered yet",
            description: "Every line still needs an order." })
          : table(data?.atRisk, data?.counts.atRisk ?? 0, {
            reason: "clear", title: "Nothing is at risk",
            description: "No part will run out before a new order could arrive." })
        }
      </Tabs>
    </PageShell>
  );
}
