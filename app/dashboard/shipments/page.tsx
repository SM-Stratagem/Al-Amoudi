"use client";
import * as React from "react";
import { ArrowRight, PackageCheck, TriangleAlert, Undo2 } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, KeyValueList,
  KeyValueRow, Money, Num, ProgressBar, RequirePermission, SelectField, Skeleton, Stat,
  StatusPill, Tabs, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatNumber } from "@/lib/sx/format";

interface Shipment {
  id: number; ref: string; supplierCode: string | null; supplierName: string | null;
  mode: string; stage: string; destination: string | null;
  orderedOn: string | null; shipOn: string | null; eta: string | null; receivedOn: string | null;
  container: string | null; carrier: string | null; tracking: string | null;
  freightCost: number | null; notes: string | null;
  lineCount: number; units: number | null; receivedUnits: number; daysLate: number | null;
  link: { href: string };
}

export default function ShipmentsPage() {
  return <RequirePermission perm="shipments.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "ref", "mode", "supplier", "stage", "late"]);
  return (
    <PageShell
      title="Shipments"
      section="Stock"
      subtitle="What is on order, where it has got to, and what is late."
      explain={
        <>
          The <strong>order tracker</strong> works out where an order should be from the days
          since it was placed, and compares that with the stage somebody set by hand. When the
          two disagree it says so, in plain words. Any stage worked out from days is labelled
          &ldquo;estimated, not confirmed&rdquo;.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Shipment views" tabs={[
        { key: "board", label: "Board" },
        { key: "list", label: "List" },
        { key: "tracker", label: "Order tracker" },
        { key: "lead-times", label: "Lead times" },
      ]}>
        {(tab) =>
          tab === "list" ? <ShipmentList values={values} set={set} />
          : tab === "tracker" ? <Tracker values={values} set={set} />
          : tab === "lead-times" ? <LeadTimes />
          : <Board onOpen={(ref) => set({ ref })} />
        }
      </Tabs>
      <ShipmentDrawer refId={values.ref} onClose={() => set({ ref: "" })} />
    </PageShell>
  );
}

const STAGES = ["ordered", "production", "transit", "customs", "arriving", "received"];

/* ponytail: inline until lib/sx/links.ts gains sxHref.shipment(ref), which is
   the orchestrator's to add along with the linkHref switch in server/util.ts. */
const shipmentHref = (ref: string) => `/dashboard/shipments/${encodeURIComponent(ref)}`;

function Board({ onOpen }: { onOpen: (ref: string) => void }) {
  const { data, loading } = useSx<{ rows: Shipment[]; counts: Record<string, number>; asOf: string }>(
    "shipments/list", { limit: 300 }, { poll: 60_000 });

  if (loading) return <Skeleton className="h-96 rounded-xl" />;

  return (
    <div className="sx-scroll-x -mx-1 px-1 pb-2">
      <div className="flex w-max gap-3">
        {STAGES.map((stage) => {
          const rows = (data?.rows ?? []).filter((r) => r.stage === stage);
          return (
            <section key={stage} className="w-[17rem] shrink-0">
              <h3 className="mb-2 flex items-center justify-between gap-2 px-1 text-[13px] font-semibold">
                <StatusPill kind="shipment" status={stage} />
                <span className="sx-tabular text-muted">{rows.length}</span>
              </h3>
              <ul className="flex flex-col gap-2">
                {rows.length === 0 && (
                  <li className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12px] text-muted">
                    Nothing here
                  </li>
                )}
                {rows.slice(0, 30).map((r) => (
                  <li key={r.ref}>
                    <button type="button" onClick={() => onOpen(r.ref)}
                      className="sx-focus sx-card w-full p-3 text-left transition-shadow hover:shadow-pop">
                      <span className="flex items-start justify-between gap-2">
                        <span className="text-[13px] font-semibold">{r.ref}</span>
                        <span className="sx-chip bg-cream text-muted">{r.mode}</span>
                      </span>
                      <span className="mt-1 block truncate text-[12px] text-muted">{r.supplierName ?? "No supplier"}</span>
                      <span className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
                        <span>{r.eta ? `Due ${formatDateShort(r.eta)}` : "No date"}</span>
                        {r.daysLate !== null && r.daysLate > 0 && (
                          <span className="sx-chip bg-bad-soft text-bad-ink">{r.daysLate}d late</span>
                        )}
                      </span>
                      <span className="mt-2 block">
                        <ProgressBar label={`${formatNumber(r.receivedUnits)} of ${formatNumber(r.units ?? 0)} received`}
                          value={r.units ? r.receivedUnits : null} max={r.units ?? 1}
                          valueLabel={`${formatNumber(r.lineCount)} lines`} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ShipmentList({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<{ rows: Shipment[]; total: number; counts: Record<string, number>; asOf: string }>(
    "shipments/list", { mode: values.mode, supplier: values.supplier, stage: values.stage, late: values.late, limit: 50 });
  const { data: suppliers } = useSx<{ rows: Array<{ code: string; name: string }> }>("suppliers/list", { limit: 200 });

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SelectField label="Mode" value={values.mode} onChange={(e) => set({ mode: e.target.value })}
          placeholder="Every mode" className="md:w-36"
          options={[{ value: "sea", label: "Sea" }, { value: "air", label: "Air" }, { value: "road", label: "Road" }]} />
        <SelectField label="Supplier" value={values.supplier} onChange={(e) => set({ supplier: e.target.value })}
          placeholder="Every supplier" className="md:w-52"
          options={(suppliers?.rows ?? []).map((s) => ({ value: s.code, label: s.name }))} />
        <SelectField label="Stage" value={values.stage} onChange={(e) => set({ stage: e.target.value })}
          placeholder="Every stage" className="md:w-40"
          options={STAGES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))} />
        <label className="flex min-h-[44px] items-center gap-2 text-[13px] md:min-h-0">
          <input type="checkbox" checked={values.late === "1"} className="sx-focus"
            onChange={(e) => set({ late: e.target.checked ? "1" : "" })} />
          Late only
        </label>
        {(values.mode || values.supplier || values.stage || values.late) && (
          <Button size="sm" variant="ghost" onClick={() => set({ mode: "", supplier: "", stage: "", late: "" })}>
            Clear filters
          </Button>
        )}
      </div>

      <DataTable
        caption="Shipments"
        columns={[
          { key: "ref", header: "Order", priority: 0, sortable: true, sortValue: (r) => r.ref, render: (r) => r.ref },
          { key: "supplierName", header: "Supplier", priority: 2, render: (r) => r.supplierName ?? "—" },
          { key: "mode", header: "Mode", priority: 5, render: (r) => r.mode },
          { key: "stage", header: "Stage", priority: 1, render: (r) => <StatusPill kind="shipment" status={r.stage} /> },
          { key: "eta", header: "Due", priority: 3, sortable: true, sortValue: (r) => r.eta,
            render: (r) => r.eta
              ? <span className={cx(r.daysLate && r.daysLate > 0 && "font-semibold text-bad-ink")}>
                  {formatDateShort(r.eta)}{r.daysLate && r.daysLate > 0 ? ` (${r.daysLate}d late)` : ""}
                </span>
              : <span className="text-muted" title="No date on this order, so the tracker cannot say where it should be.">Cannot be told</span> },
          { key: "units", header: "Units", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.units,
            render: (r) => <Units value={r.units} /> },
          { key: "receivedUnits", header: "Received", numeric: true, render: (r) => <Units value={r.receivedUnits} /> },
          ...(can("cost.view") ? [{
            key: "freightCost", header: "Freight", numeric: true,
            render: (r: Shipment) => <Money value={r.freightCost} currency={currency} compact />,
          }] : []),
        ] as Array<Column<Shipment>>}
        rows={data?.rows} rowKey={(r) => r.ref}
        rowHref={(r) => `?tab=list&ref=${encodeURIComponent(r.ref)}`}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "No shipment matches", description: "Try clearing the filters." }}
      />
    </>
  );
}

function Tracker({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading } = useSx<{
    rows: Array<{
      ref: string; supplierCode: string | null; supplierName: string | null; mode: string;
      destination: string | null; setStage: string; eta: string | null;
      derivedStage: string | null; derivedLabel?: string; dayX: number | null; totalDays: number | null;
      pctThrough: number | null; expectedArrival: string | null; daysLate: number | null;
      disagreement: { kind: string; message: string } | null;
      cannotTell: string | null; estimated: boolean; estimatedNote?: string;
      lineCount?: number;
      steps: Array<{ key: string; label: string; fromDay: number; toDay: number; fromDate: string; toDate: string; done: boolean; current: boolean }>;
      link: { href: string };
    }>;
    total: number; tiles: { production: number; transit: number; arrivingSoon: number; late: number; cannotTell: number };
    flow: ReadonlyArray<{ key: string; label: string }>; note: string; asOf: string;
  }>("tracker/orders", { supplier: values.supplier, stage: values.stage, problems: values.late }, { poll: 60_000 });

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <div className="mb-4 grid gap-3 sm:grid-cols-5">
        <Stat label="In production" value={<Num value={data?.tiles.production ?? null} />} loading={loading} />
        <Stat label="In transit" value={<Num value={data?.tiles.transit ?? null} />} loading={loading} />
        <Stat label="Arriving in 7 days" value={<Num value={data?.tiles.arrivingSoon ?? null} />} loading={loading} />
        <Stat label="Late" value={<Num value={data?.tiles.late ?? null} />} loading={loading}
          status={data && data.tiles.late > 0 ? "bad" : "good"} />
        <Stat label="Cannot be told" value={<Num value={data?.tiles.cannotTell ?? null} />} loading={loading}
          help="Orders with no order date, or a mode with no transit time set." />
      </div>

      <label className="mb-3 flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={values.late === "1"} className="sx-focus"
          onChange={(e) => set({ late: e.target.checked ? "1" : "" })} />
        Only orders that are late or disagree
      </label>

      {loading && <Skeleton className="h-96 rounded-xl" />}

      <div className="flex flex-col gap-3">
        {(data?.rows ?? []).slice(0, 40).map((r) => (
          <Card key={r.ref} title={r.ref} subtitle={`${r.supplierName ?? "No supplier"} · ${r.mode} → ${r.destination ?? "—"}`}
            meta={r.estimated
              ? <span className="sx-chip bg-cream text-muted">{r.estimatedNote}</span>
              : <span className="sx-chip bg-warn-soft text-warn-ink">Cannot be told</span>}>
            {r.cannotTell ? (
              <p className="text-[13px] text-muted">{r.cannotTell}</p>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
                  <span>Day <span className="sx-tabular font-semibold">{r.dayX}</span> of {r.totalDays}</span>
                  <span className="text-muted">·</span>
                  <span>{r.pctThrough}% through</span>
                  <span className="text-muted">·</span>
                  <span>Expected {r.expectedArrival ? formatDateShort(r.expectedArrival) : "—"}</span>
                  {r.daysLate !== null && r.daysLate > 0 && (
                    <span className="sx-chip bg-bad-soft text-bad-ink">{r.daysLate} days late</span>
                  )}
                </div>

                <ol className="mb-3 flex gap-1">
                  {r.steps.map((s) => (
                    <li key={s.key} className="min-w-0 flex-1">
                      <span className={cx("block h-2 rounded-full",
                        s.done ? "bg-primary" : s.current ? "bg-gold-light" : "bg-cream")} />
                      <span className={cx("mt-1 block truncate text-[11px]", s.current ? "font-semibold" : "text-muted")}>
                        {s.label}
                      </span>
                      <span className="block truncate text-[10px] text-muted">{formatDateShort(s.fromDate)}</span>
                    </li>
                  ))}
                </ol>

                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span className="text-muted">The days say:</span>
                  <StatusPill kind="shipment" status={r.derivedStage ?? "ordered"} />
                  <span className="text-muted">Somebody set:</span>
                  <StatusPill kind="shipment" status={r.setStage} />
                </div>

                {r.disagreement && (
                  <p className="mt-2 flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
                    <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0" />
                    {r.disagreement.message}
                  </p>
                )}
              </>
            )}
            <div className="mt-3">
              <Button size="sm" href={`?tab=list&ref=${encodeURIComponent(r.ref)}`}>Open the order</Button>
            </div>
          </Card>
        ))}
        {!loading && (data?.rows ?? []).length === 0 && (
          <Card><EmptyState title="No open orders" description="Everything has been received." /></Card>
        )}
      </div>
    </>
  );
}

function LeadTimes() {
  const { data, loading } = useSx<{
    rows: Array<{ supplierCode: string | null; supplierName: string | null; mode: string;
      deliveries: number; promisedDays: number | null; actualDays: number | null;
      difference: number | null; reason: string | null }>;
    total: number; asOf: string;
  }>("tracker/lead-times");

  return (
    <DataTable
      caption="Promised against actual lead times"
      columns={[
        { key: "supplierName", header: "Supplier", priority: 0, render: (r) => r.supplierName ?? "—" },
        { key: "mode", header: "Mode", priority: 1, render: (r) => r.mode },
        { key: "deliveries", header: "Deliveries measured", priority: 4, numeric: true, render: (r) => <Num value={r.deliveries} /> },
        { key: "promisedDays", header: "Promised", priority: 2, numeric: true,
          render: (r) => r.promisedDays === null ? <span className="text-muted">Not set</span> : `${r.promisedDays} days` },
        { key: "actualDays", header: "Actually took", priority: 3, numeric: true, sortable: true,
          sortValue: (r) => r.actualDays,
          render: (r) => r.actualDays === null
            ? <span className="text-muted" title={r.reason ?? ""}>Nothing to measure</span>
            : `${Math.round(r.actualDays)} days` },
        { key: "difference", header: "Difference", numeric: true, sortable: true, sortValue: (r) => r.difference,
          render: (r) => r.difference === null ? <span className="text-muted">&mdash;</span>
            : <span className={cx("font-semibold", r.difference > 5 ? "text-bad-ink" : r.difference < -5 ? "text-good-ink" : "")}>
                {r.difference > 0 ? "+" : ""}{Math.round(r.difference)} days
              </span> },
      ]}
      rows={data?.rows} rowKey={(r) => `${r.supplierCode}|${r.mode}`} loading={loading} total={data?.total}
      empty={{ title: "Nothing measured yet", description: "A lead time can only be measured once an order has been received." }}
    />
  );
}

function ShipmentDrawer({ refId, onClose }: { refId: string; onClose: () => void }) {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    shipment: Shipment & { stageSetAt: number | null };
    lines: Array<{ partNo: string; name: string; group: string; qty: number; receivedQty: number;
      outstanding: number; unitCost: number | null; productionDays: number | null; weightKg: number | null; link: { href: string } }>;
    totals: { units: number | null; received: number | null; weightKg: number | null; cost: number | null };
    asOf: string;
  }>(refId ? "shipments/one" : null, { ref: refId });
  const [receiving, setReceiving] = React.useState(false);
  const [undoing, setUndoing] = React.useState(false);

  const s = data?.shipment;
  return (
    <>
      <Drawer open={Boolean(refId)} onClose={onClose} wide title={refId}
        description={s ? `${s.supplierName ?? "No supplier"} · ${s.mode}` : undefined}
        footer={can("shipments.edit") && s ? (
          <>
            {s.stage === "received"
              ? <Button icon={Undo2} onClick={() => setUndoing(true)}>Undo the receipt</Button>
              : <Button variant="primary" icon={PackageCheck} onClick={() => setReceiving(true)}>Receive everything</Button>}
          </>
        ) : undefined}>
        {loading && <Skeleton className="h-80" />}
        {data && s && (
          <div className="flex flex-col gap-4">
            {/* The drawer is the quick look from the list; the page is the whole
                record, and it can be linked, bookmarked and opened in a tab. */}
            <Button size="sm" href={shipmentHref(s.ref)} iconRight={ArrowRight} className="self-start">
              See the full page
            </Button>

            <div className="flex flex-wrap gap-2">
              <StatusPill kind="shipment" status={s.stage} />
              {s.daysLate !== null && s.daysLate > 0 && (
                <span className="sx-chip bg-bad-soft text-bad-ink">{s.daysLate} days late</span>
              )}
            </div>
            <Card title="Dates and details">
              <KeyValueList>
                <KeyValueRow label="Ordered">{s.orderedOn ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                <KeyValueRow label="Shipped">{s.shipOn ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                <KeyValueRow label="Expected">{s.eta ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                <KeyValueRow label="Received">{s.receivedOn ?? <span className="text-muted">Not yet</span>}</KeyValueRow>
                <KeyValueRow label="Destination">{s.destination ?? "—"}</KeyValueRow>
                <KeyValueRow label="Carrier">{s.carrier ?? "—"}</KeyValueRow>
                <KeyValueRow label="Container" mono>{s.container ?? "—"}</KeyValueRow>
                <KeyValueRow label="Tracking" mono>{s.tracking ?? "—"}</KeyValueRow>
                {can("cost.view") && (
                  <KeyValueRow label="Freight" mono><Money value={s.freightCost} currency={currency} /></KeyValueRow>
                )}
              </KeyValueList>
            </Card>

            <Card title="Totals">
              <KeyValueList>
                <KeyValueRow label="Units" mono><Units value={data.totals.units} /></KeyValueRow>
                <KeyValueRow label="Received" mono><Units value={data.totals.received} /></KeyValueRow>
                <KeyValueRow label="Weight" mono>
                  {data.totals.weightKg === null
                    ? <span className="text-muted" title="Some parts have no weight on record.">Cannot be totalled</span>
                    : `${formatNumber(Math.round(data.totals.weightKg))} kg`}
                </KeyValueRow>
                {can("cost.view") && (
                  <KeyValueRow label="Value" mono>
                    {data.totals.cost === null
                      ? <span className="text-muted" title="Some lines have no unit cost on record.">Cannot be totalled</span>
                      : <Money value={data.totals.cost} currency={currency} />}
                  </KeyValueRow>
                )}
              </KeyValueList>
            </Card>

            <Card title="Lines" padding="none">
              <DataTable caption="Lines on this shipment" className="border-0 shadow-none"
                columns={[
                  { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                  { key: "name", header: "Name", priority: 4, render: (r) => r.name },
                  { key: "qty", header: "Ordered", priority: 1, numeric: true, render: (r) => <Units value={r.qty} /> },
                  { key: "receivedQty", header: "Received", priority: 2, numeric: true, render: (r) => <Units value={r.receivedQty} /> },
                  { key: "outstanding", header: "Outstanding", priority: 3, numeric: true,
                    render: (r) => <span className={cx(r.outstanding > 0 && "font-semibold")}>{formatNumber(r.outstanding)}</span> },
                ]}
                rows={data.lines} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={20}
                empty={{ title: "This order has no lines", description: "It counts as incoming stock that will never arrive. Add the lines or cancel it." }} />
            </Card>
          </div>
        )}
      </Drawer>

      <ConfirmDialog open={receiving} onClose={() => setReceiving(false)}
        title="Receive everything on this order"
        confirmLabel="Receive it"
        message="Every outstanding line will be marked as received, and the order will move to Received. You can undo this afterwards."
        onConfirm={async () => {
          const lines = (data?.lines ?? []).filter((l) => l.outstanding > 0).map((l) => ({ partNo: l.partNo, qty: l.outstanding }));
          const out = await sxSend<{ message: string }>("PUT", "shipments", { ref: refId, action: "receive", lines });
          toast.success(out.message);
          mutateSx("shipments");
        }} />

      <ConfirmDialog open={undoing} onClose={() => setUndoing(false)}
        title="Undo the receipt" tone="danger" confirmLabel="Undo it"
        message="Every line goes back to nothing received, and the order returns to In transit."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("PUT", "shipments", { ref: refId, action: "undo-receipt" });
          toast.success(out.message);
          mutateSx("shipments");
        }} />
    </>
  );
}

