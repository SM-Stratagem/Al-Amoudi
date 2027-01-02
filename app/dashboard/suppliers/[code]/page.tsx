"use client";
/* One supplier, in full — the screen a buyer opens before they raise an order.
 *
 * Al Amoudi buy from 37 suppliers read out of their own in-out ledger, which
 * names who a purchase line came from and nothing else about them. So the most
 * useful thing on this page is not a lead time: it is WHERE each lead time
 * came from, and a plain sentence where there is none at all. */
import * as React from "react";
import { use } from "react";
import Link from "next/link";
import { Boxes, Clock, Pencil, ShoppingCart, TriangleAlert } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Modal, Money, NeedsData, Num, RequirePermission, Skeleton, Stat, StatusPill, SxBarChart,
  Tabs, TextField, Units, chartSummary, cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort, formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";
import { SHIP_MODES } from "@/lib/sx/constants";

/* ------------------------------------------------------------- the shape */

interface LeadTime {
  mode: string; productionDays: number | null; transitDays: number | null; totalDays: number | null;
  source: string; sourceLabel: string; freightPerKg: number | null;
  observedDays: number | null; observedCount: number;
  observedLow: number | null; observedHigh: number | null; observedNote: string | null;
}

interface Delivery {
  ref: string; mode: string; destination: string | null; destinationName: string | null;
  orderedOn: string; eta: string | null; receivedOn: string;
  qty: number | null; tookDays: number; lateDays: number | null;
}

interface RiskLine {
  partNo: string; partName: string; locationCode: string; locationName: string;
  urgency: string; onHand: number | null; onOrder: number; suggestedQty: number;
  coverDays: number | null; leadDays: number | null; leadSource: string | null;
  runsOutOn: string | null; reason: string; link: { href: string };
}

interface SupplierDetail {
  supplier: {
    code: string; name: string; country: string | null; usualMode: string;
    terms: string | null; minOrderValue: number | null; currency: string | null;
    contactName: string | null; contactEmail: string | null; active: boolean;
  };
  record: { missing: string[]; note: string | null; fromLedgerOnly: boolean; countryNote: string | null };
  leadTimes: LeadTime[];
  leadNote: string | null;
  planLead: { rows: Array<{ source: string | null; sourceLabel: string; lines: number; avgDays: number | null }>; note: string | null };
  deliveries: {
    rows: Delivery[]; received: number; measuredDays: number | null;
    lowDays: number | null; highDays: number | null;
    late: number | null; worstLateDays: number | null; datedCount: number; note: string | null;
  };
  openOrders: Array<{
    ref: string; mode: string; stage: string; destination: string | null; destinationName: string | null;
    orderedOn: string | null; eta: string | null; qty: number | null; outstanding: number | null;
    link: { href: string };
  }>;
  purchases: {
    months: Array<{ month: string; reported: boolean; lines: number | null; units: number | null; costValue?: number | null }>;
    attribution: string; note: string | null;
  };
  parts: Array<{ partNo: string; name: string; group: string; status: string; productionDays: number | null; link: { href: string } }>;
  partsTotal: number;
  risk: { rows: RiskLine[]; lines: number; critical: number; units: number; note: string | null };
  scopedTo: number | null;
  asOf: string;
}

/* --------------------------------------------------------------- helpers */

const modeLabel = (m: string) => SHIP_MODES[m]?.label ?? m.toUpperCase();
const monthTick = (m: string) => formatMonth(m);

/** A supplier code can hold anything the ledger spelled it with. */
function decodeCode(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function days(v: number | null): React.ReactNode {
  return v === null ? <span className="text-muted">Not known</span> : `${formatNumber(v)} days`;
}

/* ============================================================== the page */

export default function SupplierDetailPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return (
    <RequirePermission anyOf={["shipments.view", "settings.manage"]}>
      <Inner code={decodeCode(code)} />
    </RequirePermission>
  );
}

function Inner({ code }: { code: string }) {
  const { currency, can } = useAccess();
  const { data, loading, error } = useSx<SupplierDetail>("suppliers/one", { code });
  const canCost = can("cost.view");

  if (error) {
    return (
      <PageShell title={code} section="Suppliers" explain="One supplier, in full.">
        <Card><EmptyState title="We could not open that supplier" description={error.message} /></Card>
      </PageShell>
    );
  }

  const s = data?.supplier;
  /* Receipts are booked by the company that took them in, and every company
     in the group books in AED. The supplier's own currency belongs to what we
     promise THEM — their minimum order — and nowhere near the ledger. Dressing
     an AED cost as USD because the supplier bills in USD multiplies it by the
     rate and calls the answer a figure. */
  const bought = (data?.purchases.months ?? [])
    .map((m) => m.costValue)
    .filter((v): v is number => typeof v === "number");
  const boughtTotal = bought.length === 0 ? null : bought.reduce((a, b) => a + b, 0);
  const unitsBought = (data?.purchases.months ?? [])
    .map((m) => m.units).filter((v): v is number => typeof v === "number");
  const unitsTotal = unitsBought.length === 0 ? null : unitsBought.reduce((a, b) => a + b, 0);

  return (
    <PageShell
      title={s?.name ?? code}
      breadcrumbs={[{ label: "Suppliers", href: sxHref.suppliers() }, { label: s?.name ?? code }]}
      subtitle={s
        ? [s.code, s.country, `usually by ${modeLabel(s.usualMode).toLowerCase()}`].filter(Boolean).join(" · ")
        : undefined}
      explain={
        <>
          <p>
            Everything on record for one supplier: who they are, how long they take,
            whether they keep to it, what we buy from them, and which of their parts
            the reorder plan is short of.
          </p>
          <p className="mt-2">
            Every lead time says <strong>where its number came from</strong> — measured
            from real deliveries, set by hand, taken from the part, or taken from its
            group. A supplier nobody has delivered to us says so, rather than showing a
            confident figure nothing stands behind.
          </p>
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      actions={data
        ? <Button href={sxHref.reorder({ supplier: code })}>Open their reorder sheet</Button>
        : undefined}
      filters={code}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {data && s && !s.active && (
        <Card className="mb-4 border-warn-line bg-warn-soft">
          <p className="text-[13px] text-warn-ink">
            <strong>{s.name} is marked as no longer used.</strong> Their parts and their
            history are kept, but they will not appear in the supplier list.
          </p>
        </Card>
      )}

      {data && s && data.record.note && (
        <p className="sx-card mb-4 flex items-start gap-2 p-3 text-[13px] leading-relaxed">
          <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0 text-warn-ink" />
          <span>
            {data.record.note}
            {data.record.countryNote && <> {data.record.countryNote}</>}
          </span>
        </p>
      )}

      {data && s && (
        <Tabs ariaLabel="Supplier views" tabs={[
          { key: "figures", label: "Figures" },
          { key: "risk", label: "What is short", count: data.risk.lines || undefined },
          { key: "supplier", label: "The supplier" },
        ]}>
          {(tab) =>
            tab === "risk" ? <RiskTab d={data} />
            : tab === "supplier" ? <SupplierTab d={data} currency={currency} />
            : (
              <div className="grid gap-4 xl:grid-cols-2">
                <div className="grid gap-3 sm:grid-cols-2 xl:col-span-2 xl:grid-cols-4">
                  <Stat label="Parts we buy from them" hero icon={Boxes}
                    value={data.partsTotal === 0 ? null : <Num value={data.partsTotal} />}
                    reason={data.partsTotal === 0
                      ? "No part in the catalogue names this supplier, so nothing can be ordered from them."
                      : undefined}
                    help="Counted over the whole catalogue, which the group shares. A part is filed to whoever last supplied it." />
                  <Stat label="Deliveries received" icon={Clock}
                    value={data.deliveries.received === 0 ? null : <Num value={data.deliveries.received} />}
                    reason={data.deliveries.received === 0
                      ? "Nothing from this supplier has been booked in at a location you may see."
                      : undefined}
                    asOf={data.asOf} source="erp"
                    help="Orders with both a date raised and a date received, so the time between them can be measured." />
                  <Stat label="How long they actually take"
                    value={data.deliveries.measuredDays === null ? null : <>{formatNumber(data.deliveries.measuredDays)}</>}
                    unit={data.deliveries.measuredDays === null ? undefined : "days"}
                    reason={data.deliveries.measuredDays === null
                      ? "No measured delivery, so this supplier has no observed lead time. The plan orders against the part or its group instead."
                      : undefined}
                    help={data.deliveries.lowDays !== null
                      ? `The average from order to arrival. The spread runs ${formatNumber(data.deliveries.lowDays)} to ${formatNumber(data.deliveries.highDays)} days.`
                      : undefined} />
                  <Stat label={canCost ? "Bought from them, 24 months" : "Units bought, 24 months"}
                    icon={ShoppingCart}
                    value={canCost
                      ? (boughtTotal === null ? null : <Money value={boughtTotal} currency={currency} compact />)
                      : (unitsTotal === null ? null : <Units value={unitsTotal} compact />)}
                    reason={(canCost ? boughtTotal : unitsTotal) === null
                      ? "Nothing has been booked in against their parts at a location you may see."
                      : undefined}
                    asOf={data.asOf} source="erp"
                    help={data.purchases.attribution} />
                </div>

                <Card title="Lead time by mode" className="xl:col-span-2"
                  subtitle="What we promise ourselves, what we have measured, and where each figure comes from"
                  padding="none">
                  {data.leadTimes.length === 0 ? (
                    <div className="p-4"><NeedsData reason={data.leadNote ?? "No lead time is set."} /></div>
                  ) : (
                    <DataTable caption="Lead times by mode" className="border-0 shadow-none"
                      columns={[
                        { key: "mode", header: "Mode", priority: 0, render: (r) => modeLabel(r.mode) },
                        { key: "totalDays", header: "The promise", priority: 1, numeric: true,
                          /* A promise is making plus transit. Half of one is not
                             "not set" — somebody typed that six, and a buyer who
                             reads "Not set" goes and types it again. */
                          render: (r) => r.totalDays !== null
                            ? <span title={`${r.productionDays} days making, ${r.transitDays} in transit`}>
                                {formatNumber(r.totalDays)} d
                              </span>
                            : r.transitDays !== null
                              ? <span className="text-muted" title="Nobody has said how long they take to make it, so the two legs cannot be added up.">
                                  {formatNumber(r.transitDays)} d transit only
                                </span>
                              : r.productionDays !== null
                                ? <span className="text-muted" title="Nobody has said how long it is in transit, so the two legs cannot be added up.">
                                    {formatNumber(r.productionDays)} d making only
                                  </span>
                                : <span className="text-muted">Not set</span> },
                        { key: "observedDays", header: "What it took", priority: 2, numeric: true,
                          render: (r) => r.observedDays === null
                            ? <span className="text-muted" title={r.observedNote ?? ""}>Nothing measured</span>
                            : `${formatNumber(Math.round(r.observedDays))} d` },
                        { key: "spread", header: "Spread", priority: 4, numeric: true,
                          render: (r) => r.observedCount === 0
                            ? <span className="text-muted">—</span>
                            : r.observedCount === 1
                              ? <span className="text-muted">One delivery only</span>
                              : `${formatNumber(r.observedLow)}–${formatNumber(r.observedHigh)} d` },
                        { key: "against", header: "Against the promise", priority: 3, numeric: true,
                          render: (r) => r.observedDays === null || r.totalDays === null
                            ? <span className="text-muted" title="It needs both a promise and a measured delivery.">Cannot be told</span>
                            : (() => {
                                const gap = Math.round(r.observedDays) - r.totalDays;
                                return gap === 0 ? "On the promise"
                                  : <span className={cx(gap > 0 && "font-semibold text-bad-ink")}>
                                      {gap > 0 ? `${formatNumber(gap)} d late` : `${formatNumber(-gap)} d early`}
                                    </span>;
                              })() },
                        { key: "source", header: "Where it came from", priority: 5,
                          render: (r) => <span className="text-[12px] text-muted">{r.sourceLabel}</span> },
                        { key: "count", header: "Measured on", numeric: true,
                          render: (r) => r.observedCount === 0
                            ? <span className="text-muted">None</span>
                            : `${formatNumber(r.observedCount)}` },
                      ] as Array<Column<LeadTime>>}
                      rows={data.leadTimes} rowKey={(r) => r.mode} pageSize={6} />
                  )}
                </Card>

                <Card title="What the reorder plan actually ordered against"
                  subtitle="A supplier's own days are only one of the places a lead time can come from">
                  {data.planLead.note ? (
                    <NeedsData reason={data.planLead.note} compact />
                  ) : (
                    <>
                      <KeyValueList>
                        {data.planLead.rows.map((r) => (
                          <KeyValueRow key={String(r.source)} label={r.sourceLabel}
                            help={<span className="text-[11px] font-normal">
                              {formatNumber(r.lines)} of their lines in the plan.
                            </span>}>
                            {days(r.avgDays)}
                          </KeyValueRow>
                        ))}
                      </KeyValueList>
                      {data.leadTimes.length === 0 && (
                        <p className="mt-3 text-[12px] text-muted">
                          None of this came from the supplier, because they carry no lead time at all.
                          Set one under Settings, Shipping and lead times, and the plan will order
                          against it instead.
                        </p>
                      )}
                    </>
                  )}
                </Card>

                <Card title="What is on order now" padding="none">
                  <DataTable caption="Open orders with this supplier" className="border-0 shadow-none"
                    columns={[
                      { key: "ref", header: "Order", priority: 0, render: (r) => r.ref },
                      { key: "stage", header: "Stage", priority: 1, render: (r) => <StatusPill kind="shipment" status={r.stage} /> },
                      { key: "destinationName", header: "Bound for", priority: 3,
                        render: (r) => r.destinationName ?? r.destination ?? <span className="text-muted">Not stated</span> },
                      { key: "eta", header: "Due", priority: 2,
                        render: (r) => r.eta ? formatDateShort(r.eta) : <span className="text-muted">No date given</span> },
                      { key: "outstanding", header: "Outstanding", priority: 4, numeric: true,
                        render: (r) => r.outstanding === null
                          ? <span className="text-muted" title="This order carries no lines.">Not known</span>
                          : <Units value={r.outstanding} /> },
                    ] as Array<Column<SupplierDetail["openOrders"][number]>>}
                    rows={data.openOrders} rowKey={(r) => r.ref} rowHref={(r) => r.link.href} pageSize={8}
                    empty={{
                      title: "Nothing is on order",
                      description: "No purchase order to a location you may see is open with this supplier.",
                    }} />
                </Card>

                <ChartCard title={canCost ? "What we have bought from them" : "Units bought from them"}
                  className="xl:col-span-2" height={240}
                  subtitle="Twenty-four months. A month inside the feed with no receipt is nothing bought; a month the feed never sent is a gap."
                  asOf={data.asOf} source="erp"
                  legend={canCost
                    ? [{ key: "costValue", label: "Goods received, at cost" }]
                    : [{ key: "units", label: "Units received" }]}
                  legendKind="swatch"
                  summary={chartSummary(data.purchases.months as unknown as Array<Record<string, unknown>>, "month",
                    canCost ? [{ key: "costValue", label: "Goods received, at cost" }] : [{ key: "units", label: "Units received" }],
                    { noun: "Buying", format: (v) => (v === null ? "no data" : canCost ? formatMoney(v, currency, { compact: true }) : formatNumber(v)) })}
                  table={tableFromSeries(data.purchases.months as unknown as Array<Record<string, unknown>>, "month",
                    [{ key: "units", label: "Units" }, { key: "lines", label: "Receipt lines" }],
                    { xHeader: "Month", xFormat: monthTick })}
                  empty={data.purchases.note ? { title: "Needs data", description: data.purchases.note } : undefined}>
                  <SxBarChart data={data.purchases.months as unknown as Array<Record<string, unknown>>}
                    xKey="month" xFormat={monthTick} height={240}
                    format={canCost ? (v) => formatMoney(v, currency, { compact: true }) : undefined}
                    series={canCost
                      ? [{ key: "costValue", label: "Goods received, at cost" }]
                      : [{ key: "units", label: "Units received" }]} />
                </ChartCard>

                <Card title="Every delivery we have measured" className="xl:col-span-2"
                  subtitle={data.deliveries.late === null
                    ? undefined
                    : data.deliveries.late === 0
                      ? `None of the ${formatNumber(data.deliveries.datedCount)} with a due date arrived after it.`
                      : `${formatNumber(data.deliveries.late)} of ${formatNumber(data.deliveries.datedCount)} with a due date arrived late, the worst by ${formatNumber(data.deliveries.worstLateDays)} days.`}
                  padding="none">
                  {data.deliveries.rows.length === 0 ? (
                    <div className="p-4"><NeedsData reason={data.deliveries.note ?? "Nothing measured."} /></div>
                  ) : (
                    <DataTable caption="Deliveries received from this supplier" className="border-0 shadow-none"
                      columns={[
                        { key: "ref", header: "Order", priority: 0, render: (r) => r.ref },
                        { key: "mode", header: "Mode", priority: 4, render: (r) => modeLabel(r.mode) },
                        { key: "orderedOn", header: "Raised", priority: 2, sortable: true, sortValue: (r) => r.orderedOn,
                          render: (r) => formatDateShort(r.orderedOn) },
                        { key: "receivedOn", header: "Arrived", priority: 1, sortable: true, sortValue: (r) => r.receivedOn,
                          render: (r) => formatDateShort(r.receivedOn) },
                        { key: "tookDays", header: "Took", priority: 3, numeric: true, sortable: true,
                          sortValue: (r) => r.tookDays, render: (r) => `${formatNumber(r.tookDays)} d` },
                        { key: "lateDays", header: "Against its due date", priority: 5, numeric: true,
                          render: (r) => r.lateDays === null
                            ? <span className="text-muted" title="This order carried no due date.">No date given</span>
                            : r.lateDays > 0
                              ? <span className="font-semibold text-bad-ink">{formatNumber(r.lateDays)} d late</span>
                              : r.lateDays === 0 ? "On the day"
                                : `${formatNumber(-r.lateDays)} d early` },
                        { key: "destinationName", header: "Bound for",
                          render: (r) => r.destinationName ?? r.destination ?? <span className="text-muted">Not stated</span> },
                      ] as Array<Column<Delivery>>}
                      rows={data.deliveries.rows} rowKey={(r) => r.ref} pageSize={12} />
                  )}
                </Card>
              </div>
            )
          }
        </Tabs>
      )}
    </PageShell>
  );
}

/* ========================================================== what is short */

function RiskTab({ d }: { d: SupplierDetail }) {
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <Stat label="Lines the plan wants from them"
            value={d.risk.lines === 0 ? null : <Num value={d.risk.lines} />}
            reason={d.risk.note ?? undefined}
            help="Counted over the locations you may see, from the last time the plan was worked out." />
        </Card>
        <Card>
          <Stat label="Of those, critical"
            value={d.risk.lines === 0 ? null : <Num value={d.risk.critical} />}
            reason={d.risk.note ?? undefined}
            help="A line that runs out before anything ordered today could arrive." />
        </Card>
        <Card>
          <Stat label="Units to order"
            value={d.risk.lines === 0 ? null : <Units value={d.risk.units} />}
            reason={d.risk.note ?? undefined}
            help="What the plan asks for, before anybody edits the sheet." />
        </Card>
      </div>

      <Card title="Their parts the plan is short of" subtitle="Worst first" padding="none">
        <DataTable caption="Reorder lines for this supplier" className="border-0 shadow-none"
          columns={[
            { key: "partNo", header: "Part", priority: 0,
              render: (r) => <span className="block">
                <Link href={sxHref.part(r.partNo)} className="sx-focus rounded font-medium hover:underline">{r.partNo}</Link>
                <span className="block text-[12px] text-muted">{r.partName}</span>
              </span> },
            { key: "urgency", header: "Urgency", priority: 1, sortable: true,
              sortValue: (r) => ["critical", "high", "normal", "low"].indexOf(r.urgency),
              render: (r) => <StatusPill kind="severity"
                status={r.urgency === "critical" ? "critical" : r.urgency === "high" ? "high" : r.urgency === "low" ? "low" : "medium"} /> },
            { key: "onHand", header: "On hand", priority: 2, numeric: true, render: (r) => <Units value={r.onHand} /> },
            { key: "onOrder", header: "On order", priority: 6, numeric: true, render: (r) => <Units value={r.onOrder} /> },
            { key: "suggestedQty", header: "To order", priority: 3, numeric: true, render: (r) => <Units value={r.suggestedQty} /> },
            { key: "coverDays", header: "Cover", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.coverDays,
              render: (r) => r.coverDays === null
                ? <span className="text-muted" title="No demand on record, so there is nothing to divide the shelf by.">Cannot be told</span>
                : `${formatNumber(Math.round(r.coverDays))} d` },
            { key: "leadDays", header: "Lead time used", priority: 5, numeric: true,
              render: (r) => r.leadDays === null
                ? <span className="text-muted">Not known</span>
                : <span title={r.leadSource ? `Taken from ${r.leadSource}.` : undefined}>{formatNumber(r.leadDays)} d</span> },
            { key: "runsOutOn", header: "Runs out",
              render: (r) => r.runsOutOn ? formatDateShort(r.runsOutOn) : <span className="text-muted">Cannot be told</span> },
            { key: "locationName", header: "Where", render: (r) => r.locationName },
          ] as Array<Column<RiskLine>>}
          rows={d.risk.rows} rowKey={(r) => `${r.partNo}-${r.locationCode}`} pageSize={20}
          empty={{
            title: "The plan asks for nothing from them",
            description: d.risk.note
              ?? "Every part of theirs has cover, so nothing of theirs is on the reorder sheet today.",
          }} />
      </Card>

      {d.risk.rows.length > 0 && (
        <p className="text-[12px] text-muted">
          {d.risk.rows.length < d.risk.lines
            && `Showing the worst ${formatNumber(d.risk.rows.length)} of ${formatNumber(d.risk.lines)} lines. `}
          The whole sheet, with quantities you can edit and approve, is under Reorder.
        </p>
      )}
    </div>
  );
}

/* ============================================================ the account */

function SupplierTab({ d, currency }: { d: SupplierDetail; currency: string }) {
  const s = d.supplier;
  const { canAny } = useAccess();
  const [form, setForm] = React.useState<{ contactName: string; contactEmail: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "suppliers/one",
        { code: s.code, contactName: form!.contactName.trim(), contactEmail: form!.contactEmail.trim() });
      toast.success(out.message);
      mutateSx("suppliers");
      setForm(null);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {form && (
        <Modal open size="sm" onClose={() => setForm(null)} title="Change the contact" description="Orders can be emailed to this address."
          footer={<>
            <Button onClick={() => setForm(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={save}>Save</Button>
          </>}>
          <div className="flex flex-col gap-3">
            <TextField label="Contact" value={form.contactName} maxLength={120} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
            <TextField label="Email" type="email" value={form.contactEmail} maxLength={254} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} />
          </div>
        </Modal>
      )}
      <Card title="The account"
        actions={canAny(["settings.manage", "shipments.edit"])
          ? <Button size="sm" icon={Pencil} onClick={() => setForm({ contactName: s.contactName ?? "", contactEmail: s.contactEmail ?? "" })}>Change the contact</Button>
          : undefined}>
        <KeyValueList>
          <KeyValueRow label="Supplier code" mono>{s.code}</KeyValueRow>
          <KeyValueRow label="Name">{s.name}</KeyValueRow>
          <KeyValueRow label="Country"
            help={d.record.countryNote
              ? <span className="text-[11px] font-normal">{d.record.countryNote}</span>
              : undefined}>
            {s.country ?? <span className="text-muted">Nobody has typed one</span>}
          </KeyValueRow>
          <KeyValueRow label="Usual mode" help={<span className="text-[11px] font-normal">{SHIP_MODES[s.usualMode]?.help}</span>}>
            {modeLabel(s.usualMode)}
          </KeyValueRow>
          <KeyValueRow label="Payment terms">
            {s.terms ?? <span className="text-muted">None on record, so nobody can tell when this invoice falls due</span>}
          </KeyValueRow>
          <KeyValueRow label="Minimum order value" mono>
            {s.minOrderValue === null
              ? <span className="text-muted">None on record, so the sheet cannot tell you when an order is too small to send</span>
              : <Money value={s.minOrderValue} currency={s.currency ?? currency} />}
          </KeyValueRow>
          <KeyValueRow label="Contact">
            {s.contactName ?? <span className="text-muted">Nobody is named</span>}
          </KeyValueRow>
          <KeyValueRow label="Email" mono>
            {s.contactEmail
              ? <a href={`mailto:${s.contactEmail}`} className="sx-focus rounded hover:underline">{s.contactEmail}</a>
              : <span className="text-muted">No address on record, so an order has to go by phone</span>}
          </KeyValueRow>
          <KeyValueRow label="In use">{s.active ? "Yes" : "No longer used"}</KeyValueRow>
        </KeyValueList>
      </Card>

      <Card title="How this page is counted">
        <KeyValueList>
          <KeyValueRow label="Catalogue" mono>
            {formatNumber(d.partsTotal)} parts name them
          </KeyValueRow>
          <KeyValueRow label="Figures cover" mono>
            {d.scopedTo === null ? "Every location" : `${formatNumber(d.scopedTo)} locations you may see`}
          </KeyValueRow>
          <KeyValueRow label="Dated by" mono>
            {formatDateShort(d.asOf)}
          </KeyValueRow>
        </KeyValueList>
        <p className="mt-3 text-[12px] leading-relaxed text-muted">
          The catalogue is the group&rsquo;s, so the part count is the same for everybody.
          Everything else — deliveries, purchases, what is short — is counted only over
          the locations you may see, and dated by the last day their parts moved there,
          never by today.
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">{d.purchases.attribution}</p>
      </Card>

      <Card padding="none" className="xl:col-span-2"
        title={`Parts they supply (${formatNumber(d.partsTotal)})`}
        subtitle={d.partsTotal > d.parts.length
          ? `The first ${formatNumber(d.parts.length)} by part number.`
          : undefined}>
        <DataTable caption="Parts this supplier makes" className="border-0 shadow-none"
          columns={[
            { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
            { key: "name", header: "Name", priority: 1, render: (r) => r.name },
            { key: "group", header: "Group", priority: 2, render: (r) => r.group },
            { key: "status", header: "Status", priority: 3, render: (r) => <StatusPill kind="supersession" status={r.status} /> },
            { key: "productionDays", header: "Its own production time", priority: 4, numeric: true,
              render: (r) => r.productionDays === null
                ? <span className="text-muted" title="It falls back to the part group.">From its group</span>
                : `${formatNumber(r.productionDays)} d` },
          ] as Array<Column<SupplierDetail["parts"][number]>>}
          rows={d.parts} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={15}
          empty={{
            title: "No part names this supplier",
            description: "Nothing can be ordered from them until a part points at them.",
          }} />
      </Card>
    </div>
  );
}
