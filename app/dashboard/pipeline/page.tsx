"use client";
import {
  AsOfChip, Button, Card, DataTable, Num, RequirePermission, SelectField, Skeleton,
  Stat, StatusPill, Tabs, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatMonth, formatNumber } from "@/lib/sx/format";
import * as React from "react";

/* The words for locations.kind, matching KIND_LABEL in server/measures.ts */
const KIND_WORD: Record<string, string> = { store: "Main store", branch: "Branch", internal: "Store room" };

export default function PipelinePage() {
  return <RequirePermission anyOf={["stock.view", "replenishment.view", "shipments.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "depot"]);
  return (
    <PageShell
      title="Supply pipeline"
      section="Stock"
      subtitle="How long things take, and what to send where."
      explain={
        <>
          Each step on a mode bar says <strong>where its number came from</strong>. A part, its
          group or its supplier can override any of them, and the reorder sheet says which rule
          it used. Sending to a main store by air is advised when the branches it feeds are already
          running dry, or when road would arrive too late.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Pipeline views" tabs={[
        { key: "pipeline", label: "Pipeline" },
        { key: "cdc-depot", label: "Main store top-up" },
        { key: "lead-times", label: "Lead times by group" },
        { key: "buffer", label: "Buffer stock" },
        { key: "locations", label: "Stores" },
      ]}>
        {(tab) =>
          tab === "cdc-depot" ? <CdcDepot depot={values.depot} onPick={(v) => set({ depot: v })} />
          : tab === "lead-times" ? <GroupLeadTimes />
          : tab === "buffer" ? <Buffer />
          : tab === "locations" ? <Locations />
          : <Modes />
        }
      </Tabs>
    </PageShell>
  );
}

function Modes() {
  const { data, loading } = useSx<{
    rows: Array<{ mode: string; totalDays: number; deliveriesMeasured: number;
      steps: Array<{ key: string; label: string; days: number; from: string }> }>;
    note: string; asOf: string;
  }>("pipeline/modes");

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      {loading && <Skeleton className="h-48 rounded-xl" />}
      <div className="flex flex-col gap-4">
        {(data?.rows ?? []).map((m) => (
          <Card key={m.mode} title={m.mode === "air" ? "By air" : "By sea"}
            subtitle={`${m.totalDays} days from placing the order to the shelf in a region`}
            meta={<span className="sx-chip bg-cream text-muted">
              {m.deliveriesMeasured} deliveries measured
            </span>}>
            <ol className="flex flex-col gap-2 md:flex-row">
              {m.steps.map((s, i) => (
                <li key={s.key} className="min-w-0 flex-1">
                  <div className={cx("h-2 rounded-full", i === 0 ? "bg-cream" : "bg-primary")}
                    style={{ opacity: i === 0 ? 1 : 1 - i * 0.18 }} />
                  <p className="mt-1.5 text-[13px] font-semibold">{s.label}</p>
                  <p className="sx-tabular text-[13px]">{s.days === 0 ? "—" : `${s.days} days`}</p>
                  <p className="mt-0.5 text-[11px] text-muted">From: {s.from}</p>
                </li>
              ))}
            </ol>
          </Card>
        ))}
      </div>
    </>
  );
}

function CdcDepot({ depot, onPick }: { depot: string; onPick: (v: string) => void }) {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; depotCode: string; depotName: string;
      region: string | null; onHand: number | null; monthlyDemand: number | null; coverDays: number | null;
      branchFillRate: number | null; mode: string | null; unitsToSend: number | null;
      arrivesOn: string | null; reason: string; hubStock: number | null; hubStockReason: string | null;
      link: { href: string } }>;
    total: number; fillRateTarget: number; targetCoverDays: number; asOf: string | null;
  }>("pipeline/cdc-depot", { depot, limit: 50 });
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const depots = (locations?.rows ?? []).filter((l) => l.kind === "store");

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Main store" value={depot} onChange={(e) => onPick(e.target.value)}
          placeholder="Every main store" className="md:w-64"
          options={depots.map((d) => ({ value: d.code, label: d.name }))} />
        {depot && <Button size="sm" variant="ghost" onClick={() => onPick("")}>Every main store</Button>}
      </div>

      <p className="mb-4 text-[13px] text-muted">
        Air is advised when the branches a main store feeds are below {data?.fillRateTarget ?? 85}% fill rate
        for that part, or when road would arrive after the main store runs out. Otherwise road, because it costs less.
      </p>

      <DataTable
        caption="What to send to each main store"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "depotName", header: "Main store", priority: 5, render: (r) => r.depotName },
          { key: "onHand", header: "At the main store", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
            render: (r) => <Units value={r.onHand} /> },
          { key: "monthlyDemand", header: "Out per month", priority: 6, numeric: true,
            render: (r) => <Num value={r.monthlyDemand} decimals={1} /> },
          { key: "coverDays", header: "Days of stock", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.coverDays,
            render: (r) => r.coverDays === null ? <span className="text-muted">Needs data</span> : Math.round(r.coverDays) },
          { key: "branchFillRate", header: "Branch fill rate", priority: 3, numeric: true,
            render: (r) => r.branchFillRate === null
              ? <span className="text-muted">Needs data</span>
              : <span className={cx(r.branchFillRate < (data?.fillRateTarget ?? 85) && "font-semibold text-warn-ink")}>
                  {r.branchFillRate.toFixed(0)}%
                </span> },
          { key: "unitsToSend", header: "Send", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.unitsToSend,
            render: (r) => <Units value={r.unitsToSend} /> },
          { key: "mode", header: "How", priority: 7,
            render: (r) => r.mode
              ? <span className={cx("sx-chip", r.mode === "vor" ? "bg-warn-soft text-warn-ink" : "bg-cream text-muted")}>
                  {r.mode === "vor" ? "VOR / air" : "Road"}
                </span>
              : <span className="text-muted">&mdash;</span> },
          { key: "arrivesOn", header: "Arrives", render: (r) => r.arrivesOn ? formatDateShort(r.arrivesOn) : <span className="text-muted">&mdash;</span> },
          { key: "hubStock", header: "At the hub", numeric: true,
            render: (r) => r.hubStock === null
              ? <span className="text-muted" title={r.hubStockReason ?? ""}>Not known</span>
              : <Units value={r.hubStock} /> },
          { key: "reason", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.reason}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.depotCode}`} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        hasData={data ? data.asOf !== null : undefined} filtered={Boolean(depot)}
        empty={{ title: "No main store stock on record", description: "This fills in once main store balances are loaded." }}
      />
      <AsOfChip asOf={data?.asOf} source="erp" className="mt-3" />
    </>
  );
}

function GroupLeadTimes() {
  const { can } = useAccess();
  const { data, loading } = useSx<{
    rows: Array<{ group: string; productionDays: number; transitDays: number; totalDays: number;
      serviceLevel: number; ageingDays: number; parts: number }>;
    total: number; note: string;
  }>("pipeline/group-lead-times");
  const [edits, setEdits] = React.useState<Record<string, { productionDays?: number | null; transitDays?: number | null }>>({});

  const save = async (group: string) => {
    try {
      const out = await sxSend<{ message: string }>("PUT", "pipeline/group-lead-times", { group, ...edits[group] });
      toast.success(out.message);
      setEdits((s) => { const n = { ...s }; delete n[group]; return n; });
      mutateSx("pipeline");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <DataTable
        caption="Lead times by part group"
        columns={[
          { key: "group", header: "Group", priority: 0, render: (r) => r.group },
          { key: "parts", header: "Parts", priority: 4, numeric: true, render: (r) => <Num value={r.parts} /> },
          { key: "productionDays", header: "Production", priority: 1, numeric: true,
            render: (r) => can("settings.manage") ? (
              <input type="number" defaultValue={r.productionDays} aria-label={`Production days for ${r.group}`}
                onChange={(e) => setEdits((s) => ({ ...s, [r.group]: { ...s[r.group], productionDays: Number(e.target.value) } }))}
                className="sx-focus sx-tabular min-h-[36px] w-20 rounded-lg border border-line-strong bg-surface px-2 text-right text-[13px]" />
            ) : `${r.productionDays} days` },
          { key: "transitDays", header: "Transit", priority: 2, numeric: true,
            render: (r) => can("settings.manage") ? (
              <input type="number" defaultValue={r.transitDays} aria-label={`Transit days for ${r.group}`}
                onChange={(e) => setEdits((s) => ({ ...s, [r.group]: { ...s[r.group], transitDays: Number(e.target.value) } }))}
                className="sx-focus sx-tabular min-h-[36px] w-20 rounded-lg border border-line-strong bg-surface px-2 text-right text-[13px]" />
            ) : `${r.transitDays} days` },
          { key: "totalDays", header: "Total", priority: 3, numeric: true, render: (r) => `${r.totalDays} days` },
          { key: "serviceLevel", header: "Service level", priority: 5, numeric: true, render: (r) => `${r.serviceLevel.toFixed(0)}%` },
          { key: "ageingDays", header: "Ages after", numeric: true, render: (r) => `${r.ageingDays} days` },
          ...(can("settings.manage") ? [{
            key: "actions", header: "",
            render: (r: { group: string }) => edits[r.group]
              ? <Button size="sm" variant="primary" onClick={() => save(r.group)}>Save</Button>
              : null,
          }] : []),
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.group} loading={loading} total={data?.total} pageSize={20}
        empty={{ title: "No part groups" }}
      />
    </>
  );
}

function Buffer() {
  const { data, loading } = useSx<{
    rows: Array<{ partNo: string; name: string; locationCode: string; locationName: string;
      onHand: number | null; safetyUnits: number | null; targetUnits: number | null;
      bufferDays: number | null; serviceLevel: number | null; leadDays: number | null;
      state: string; reason: string | null; link: { href: string } }>;
    total: number; formula: string; asOf: string;
  }>("pipeline/buffer", { limit: 50 });

  const STATE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" }> = {
    below: { label: "Below the buffer", tone: "bad" },
    within: { label: "Within it", tone: "good" },
    above: { label: "Well above it", tone: "warn" },
    unknown: { label: "Not known", tone: "neutral" },
  };

  return (
    <>
      <Card className="mb-4" title="What the buffer is">
        <p className="text-[13px] leading-relaxed">{data?.formula}</p>
      </Card>
      <DataTable
        caption="Buffer stock against what is held"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "locationName", header: "Where", priority: 4, render: (r) => r.locationName },
          { key: "onHand", header: "On hand", priority: 1, numeric: true, render: (r) => <Units value={r.onHand} /> },
          { key: "safetyUnits", header: "Buffer", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.safetyUnits,
            render: (r) => r.safetyUnits === null ? <span className="text-muted">&mdash;</span> : formatNumber(Math.round(r.safetyUnits)) },
          { key: "targetUnits", header: "Aim for", priority: 5, numeric: true,
            render: (r) => r.targetUnits === null ? <span className="text-muted">&mdash;</span> : formatNumber(Math.round(r.targetUnits)) },
          { key: "bufferDays", header: "Days of buffer", priority: 6, numeric: true,
            render: (r) => r.bufferDays === null ? <span className="text-muted">&mdash;</span> : Math.round(r.bufferDays) },
          { key: "serviceLevel", header: "Service level", numeric: true,
            render: (r) => r.serviceLevel === null ? <span className="text-muted">&mdash;</span> : `${r.serviceLevel.toFixed(0)}%` },
          { key: "state", header: "Where it sits", priority: 3,
            render: (r) => <StatusPill tone={STATE[r.state].tone} label={STATE[r.state].label} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`} rowHref={(r) => r.link.href}
        loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "The plan has no lines yet", description: "Run the reorder plan from the reorder sheet." }}
      />
    </>
  );
}

function Locations() {
  const { data, loading } = useSx<{
    rows: Array<{ code: string; name: string; kind: string; tracked: boolean;
      onHand: number | null; monthlyOut: number; coverDays: number | null; reason: string | null;
      months: Array<{ month: string; units: number | null; receipts: number | null }> }>;
    total: number; months: string[]; asOf: string;
  }>("pipeline/locations");

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Stores" value={<Num value={data?.total ?? null} />} loading={loading} />
        <Stat label="Not tracked"
          value={<Num value={(data?.rows ?? []).filter((r) => !r.tracked).length} />} loading={loading}
          status={(data?.rows ?? []).some((r) => !r.tracked) ? "warn" : "good"} />
        <Stat label="Months of history" value={<Num value={data?.months.length ?? null} />} loading={loading} />
      </div>

      <DataTable
        caption="Each store's stock and what leaves it"
        columns={[
          { key: "name", header: "Store", priority: 0, render: (r) => r.name },
          { key: "kind", header: "Kind", priority: 4, render: (r) => KIND_WORD[r.kind] ?? r.kind },
          { key: "onHand", header: "On hand", priority: 1, numeric: true,
            render: (r) => r.tracked ? <Units value={r.onHand} compact /> : <span className="text-muted" title={r.reason ?? ""}>Not tracked</span> },
          { key: "monthlyOut", header: "Out per month", priority: 2, numeric: true, render: (r) => <Units value={r.monthlyOut} compact /> },
          { key: "coverDays", header: "Days of stock", priority: 3, numeric: true,
            render: (r) => r.coverDays === null ? <span className="text-muted">Needs data</span> : Math.round(r.coverDays) },
          { key: "months", header: "Last 12 months",
            render: (r) => (
              <span className="flex items-end gap-0.5" aria-label="Units out, by month">
                {r.months.map((m) => {
                  const max = Math.max(...r.months.map((x) => x.units ?? 0), 1);
                  const h = m.units === null ? 2 : Math.max(2, Math.round((m.units / max) * 24));
                  return (
                    <span key={m.month} title={`${formatMonth(m.month)}: ${m.units === null ? "no data" : formatNumber(m.units)}`}
                      className={cx("w-1.5 rounded-sm", m.units === null ? "bg-cream" : "bg-primary")}
                      style={{ height: h }} />
                  );
                })}
              </span>
            ) },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.code} loading={loading} pageSize={20}
        empty={{ reason: "nodata", title: "No store has reported yet" }}
      />
    </>
  );
}
