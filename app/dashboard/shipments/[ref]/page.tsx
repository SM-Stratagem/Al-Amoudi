"use client";
import * as React from "react";
import { use } from "react";
import Link from "next/link";
import { Mail, PackageCheck, Plane, Printer, Ship, Truck, Undo2 } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Modal, Money, NumberField, Num, Skeleton, Stat, StatusPill, Timeline, Units,
  RequirePermission, cx, type Column, type TimelineEvent,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { daysBetween, formatDateShort, formatDateTime, formatNumber, toDate } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";
import { SHIP_MODES } from "@/lib/sx/constants";

const MODE_ICONS: Record<string, React.ElementType> = { sea: Ship, air: Plane, road: Truck, vor: Truck };

interface ShipmentDetail {
  shipment: {
    ref: string; supplierCode: string | null; supplierName: string | null;
    mode: string; stage: string;
    destination: string | null; destinationName: string | null;
    destinationIsHub: boolean; destinationNote: string | null;
    orderedOn: string | null; shipOn: string | null; eta: string | null; receivedOn: string | null;
    container: string | null; carrier: string | null; tracking: string | null;
    freightCost?: number | null; notes: string | null;
    stageSetAt: number | null; stageSetByName: string | null;
    daysLate: number | null;
  };
  lines: Array<{
    partNo: string; name: string; group: string; qty: number; receivedQty: number;
    outstanding: number; unitCost?: number | null; productionDays: number | null;
    weightKg: number | null; link: { href: string };
  }>;
  totals: { units: number | null; received: number | null; weightKg: number | null; cost?: number | null };
  /** Email to the supplier: on when it can be sent, `to` its address, lastAt when it last went. */
  email: { on: boolean; to: string | null; lastAt: number | null };
  asOf: string;
}

/* A reference is typed by hand as often as it is clicked, and a stray "%"
   would make decodeURIComponent throw and take the page down with it. */
function decodeRef(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export default function ShipmentDetailPage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = use(params);
  return <RequirePermission perm="shipments.view"><Inner shipRef={decodeRef(ref)} /></RequirePermission>;
}

function Inner({ shipRef }: { shipRef: string }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<ShipmentDetail>("shipments/one", { ref: shipRef });
  const [receiving, setReceiving] = React.useState(false);
  const [undoing, setUndoing] = React.useState(false);
  const [emailing, setEmailing] = React.useState(false);

  if (error) {
    return (
      <PageShell title={shipRef} section="Shipments"
        explain="One order, in full: where it is, when it was promised, and what is still outstanding on it.">
        <Card>
          {/* The engine answers 404 for an order outside your companies exactly
              as it does for one that was never raised, so that a reference typed
              into the address bar cannot be used to find out which orders exist.
              Saying both things here is honest and gives nothing away.

              Only a 404 means that, though. A dropped connection or a server
              fault must not be dressed up as one, or the reader goes hunting
              for an order that is sitting there all along. */}
          <EmptyState
            title="We could not open that order"
            description={error.code === "missing"
              ? `${errorMessage(error)} Either no order carries the reference ${shipRef}, or it is bound for a location outside the companies you may see. Open it from the shipments list and you will see every order that is yours.`
              : `${errorMessage(error)} This is not the order's doing — try again, and open it from the shipments list if it keeps happening.`}
          />
          <div className="mt-3">
            <Button size="sm" href={sxHref.shipments({ tab: "list" })}>Back to the shipments list</Button>
          </div>
        </Card>
      </PageShell>
    );
  }

  const s = data?.shipment;
  const lines = data?.lines ?? [];
  const outstanding = lines.reduce((a, l) => a + l.outstanding, 0);
  const noLines = Boolean(data) && lines.length === 0;
  const ModeIcon = s ? MODE_ICONS[s.mode] ?? Ship : Ship;

  /* Late against its ETA. An order still on the water is late from today; one
     already in is late by however long it took past the promise; one with no
     ETA cannot be called either way, and saying "0 days late" would be a lie.

     An order whose ETA has not come round yet is the fourth case, and it is
     not nought days late either: the engine sends daysLate null for it, and
     reading that as 0 put "On the day · On target" on every order still in
     production. It is not late, it is not on time, it simply is not due. */
  const arrivedLate = s?.receivedOn && s.eta ? daysBetween(s.eta, s.receivedOn) : null;
  const notDueYet = s !== undefined && s.eta !== null && s.receivedOn === null && s.daysLate === null;
  const lateness = s === undefined ? null
    : s.eta === null ? null
    : s.receivedOn !== null ? arrivedLate
    : s.daysLate;
  const latenessReason = s === undefined ? undefined
    : s.eta === null
      ? "No ETA was ever typed on this order, so there is no promise to measure it against."
      : undefined;

  return (
    <PageShell
      title={s?.ref ?? shipRef}
      breadcrumbs={[{ label: "Shipments", href: sxHref.shipments() }, { label: s?.ref ?? shipRef }]}
      subtitle={s
        ? [s.supplierName ?? "No supplier named", SHIP_MODES[s.mode]?.label ?? s.mode].join(" · ")
        : undefined}
      explain={
        <>
          Everything on record for one inbound order. The <strong>stage</strong> is whatever was
          last set by hand or sent by the feed, so it is only as fresh as that feed; the
          <strong> days late</strong> are counted from the ETA to today, because a promise that
          has passed is late whether or not anybody has updated the order. A figure nobody has
          sent us reads as &ldquo;needs data&rdquo;, never as nothing.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="shipments" cadence="file" /> : undefined}
      actions={<>
        <Button size="sm" icon={Printer} onClick={() => window.print()}>Print</Button>
        {can("shipments.edit") && data?.email.on && s && s.stage !== "received" && (
          <Button size="sm" icon={Mail} onClick={() => setEmailing(true)} disabled={noLines}>Email the supplier</Button>
        )}
        {can("shipments.edit") && s && (s.stage === "received" && outstanding === 0
          ? <Button size="sm" icon={Undo2} onClick={() => setUndoing(true)}>Undo the receipt</Button>
          : <Button size="sm" variant="primary" icon={PackageCheck} onClick={() => setReceiving(true)}
              disabled={noLines}>Receive by line</Button>)}
      </>}
      filters={shipRef}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {data && s && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill kind="shipment" status={s.stage} />
            <span className="sx-chip bg-cream text-muted">
              <ModeIcon size={12} strokeWidth={2} aria-hidden="true" />
              {SHIP_MODES[s.mode]?.label ?? s.mode}
            </span>
            {s.daysLate !== null && s.daysLate > 0 && (
              <span className="sx-chip bg-bad-soft text-bad-ink">{formatNumber(s.daysLate)} days late</span>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Units on the order" hero
              value={noLines ? null : <Units value={data.totals.units} />}
              reason={noLines ? "This order carries no lines at all, so there is nothing on it to count." : undefined}
              status={noLines ? "warn" : undefined} />
            <Stat label="Received so far"
              value={noLines ? null : <Units value={data.totals.received} />}
              reason={noLines ? "There are no lines on this order to book anything in against." : undefined}
              help="What has actually been booked in against the lines. A nought here means nobody has received any of it yet." />
            <Stat label="Still outstanding"
              value={noLines ? null : <Units value={outstanding} />}
              reason={noLines ? "There are no lines on this order for anything to be outstanding on." : undefined}
              status={outstanding > 0 ? "warn" : undefined} />
            <Stat
              label={s.receivedOn ? "Against its ETA, when it came" : "Days late"}
              value={notDueYet
                ? <span className="text-[20px]">Not due yet</span>
                : lateness === null ? null
                : lateness > 0 ? <Num value={lateness} />
                : <span className="text-[20px]">{lateness === 0 ? "On the day" : `${formatNumber(-lateness)} days early`}</span>}
              unit={!notDueYet && lateness !== null && lateness > 0 ? "days" : undefined}
              reason={latenessReason}
              status={notDueYet ? undefined
                : lateness !== null && lateness > 0 ? "bad" : lateness !== null ? "good" : undefined}
              help={s.receivedOn
                ? "Counted from the ETA to the day it was booked in."
                : "Counted from the ETA to today. An order whose ETA is still to come is not late and not on time; it is not due. An order already received is measured to the day it arrived instead."} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="Where it is going">
              <KeyValueList>
                <KeyValueRow label="Destination" mono>
                  {s.destination === null
                    ? <span className="text-bad-ink">Nobody has said</span>
                    : s.destinationName
                      ? <Link href={sxHref.locations({ code: s.destination })}
                          className="sx-focus rounded hover:underline">{s.destinationName}</Link>
                      : s.destination}
                </KeyValueRow>
                {s.destination !== null && s.destinationName === null && (
                  <KeyValueRow label={s.destinationIsHub ? "About this code" : "No such location"}>
                    <span className={s.destinationIsHub ? "text-muted" : "text-warn-ink"}>{s.destinationNote}</span>
                  </KeyValueRow>
                )}
                <KeyValueRow label="Supplier">
                  {s.supplierCode
                    ? <Link href={sxHref.suppliers({ code: s.supplierCode })} className="sx-focus rounded hover:underline">
                        {s.supplierName ?? s.supplierCode}
                      </Link>
                    : <span className="text-bad-ink">None on the order, so its lead time cannot be measured</span>}
                </KeyValueRow>
                <KeyValueRow label="Mode" help={<span className="text-[11px] font-normal">{SHIP_MODES[s.mode]?.help}</span>}>
                  {SHIP_MODES[s.mode]?.label ?? s.mode}
                </KeyValueRow>
                <KeyValueRow label="Carrier">{s.carrier ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                <KeyValueRow label="Container" mono>{s.container ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                <KeyValueRow label="Tracking" mono>{s.tracking ?? <span className="text-muted">Not recorded</span>}</KeyValueRow>
                {can("cost.view") && (
                  <KeyValueRow label="Freight" mono>
                    {s.freightCost === null || s.freightCost === undefined
                      ? <span className="text-muted">No freight cost on record, so this order cannot be landed properly</span>
                      : <Money value={s.freightCost} currency={currency} />}
                  </KeyValueRow>
                )}
                {s.notes && <KeyValueRow label="Note">{s.notes}</KeyValueRow>}
              </KeyValueList>
            </Card>

            <Card title="The dates on it" subtitle="Straight off the order, not worked out">
              <KeyValueList>
                <KeyValueRow label="Ordered">
                  {s.orderedOn ? formatDateShort(s.orderedOn) : <span className="text-muted">Not recorded</span>}
                </KeyValueRow>
                <KeyValueRow label="Left the supplier">
                  {s.shipOn ? formatDateShort(s.shipOn) : <span className="text-muted">Not recorded</span>}
                </KeyValueRow>
                <KeyValueRow label="Expected">
                  {s.eta
                    ? <span className={cx(s.daysLate !== null && s.daysLate > 0 && "font-semibold text-bad-ink")}>
                        {formatDateShort(s.eta)}
                      </span>
                    : <span className="text-muted">No ETA was given, so nobody can plan around it</span>}
                </KeyValueRow>
                <KeyValueRow label="Received">
                  {s.receivedOn
                    ? formatDateShort(s.receivedOn)
                    : <span className="text-muted">Not yet booked in</span>}
                </KeyValueRow>
                <KeyValueRow label="Days on the way"
                  help={<span className="text-[11px] font-normal">from the order date to the day it was booked in</span>}>
                  {s.orderedOn && s.receivedOn
                    ? `${formatNumber(daysBetween(s.orderedOn, s.receivedOn) ?? 0)} days`
                    : <span className="text-muted">Cannot be told until it has both an order date and a receipt</span>}
                </KeyValueRow>
              </KeyValueList>
            </Card>

            <Card title="How it got here"
              subtitle="The dates the order itself carries, oldest first">
              <StageHistory shipment={s} />
            </Card>

            <Card title="Totals">
              <KeyValueList>
                <KeyValueRow label="Lines" mono><Num value={lines.length} /></KeyValueRow>
                <KeyValueRow label="Units ordered" mono>
                  {noLines ? <span className="text-muted">No lines to add up</span> : <Units value={data.totals.units} />}
                </KeyValueRow>
                <KeyValueRow label="Units received" mono>
                  {noLines ? <span className="text-muted">No lines to add up</span> : <Units value={data.totals.received} />}
                </KeyValueRow>
                <KeyValueRow label="Weight" mono>
                  {noLines
                    ? <span className="text-muted">No lines to weigh</span>
                    : data.totals.weightKg === null
                      ? <span className="text-muted">
                          Cannot be totalled — at least one part on this order has no weight on record,
                          so a total would be short by however much that part weighs
                        </span>
                      : `${formatNumber(Math.round(data.totals.weightKg))} kg`}
                </KeyValueRow>
                {can("cost.view") && (
                  <KeyValueRow label="Value at cost" mono>
                    {noLines
                      ? <span className="text-muted">No lines to put a value on</span>
                      : data.totals.cost === null || data.totals.cost === undefined
                        ? <span className="text-muted">
                            Cannot be totalled — at least one line has no unit cost on record
                          </span>
                        : <Money value={data.totals.cost} currency={currency} />}
                  </KeyValueRow>
                )}
              </KeyValueList>
            </Card>
          </div>

          <Card title={`The lines${lines.length > 0 ? ` · ${formatNumber(lines.length)}` : ""}`} padding="none">
            <DataTable caption="Lines on this order" className="border-0 shadow-none"
              columns={[
                { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
                  render: (r) => r.partNo },
                { key: "name", header: "Name", priority: 5, render: (r) => r.name },
                { key: "qty", header: "Ordered", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.qty,
                  render: (r) => <Units value={r.qty} /> },
                { key: "receivedQty", header: "Received", priority: 2, numeric: true,
                  render: (r) => <Units value={r.receivedQty} /> },
                { key: "outstanding", header: "Outstanding", priority: 3, numeric: true, sortable: true,
                  sortValue: (r) => r.outstanding,
                  render: (r) => <span className={cx(r.outstanding > 0 && "font-semibold text-warn-ink")}>
                    {formatNumber(r.outstanding)}
                  </span> },
                ...(can("cost.view") ? [{
                  key: "unitCost", header: "Unit cost", priority: 6, numeric: true,
                  render: (r: ShipmentDetail["lines"][number]) => r.unitCost === null || r.unitCost === undefined
                    ? <span className="text-muted" title="No cost on this line, so it cannot be landed.">Not on the line</span>
                    : <Money value={r.unitCost} currency={currency} />,
                }] : []),
                { key: "weightKg", header: "Weight each", priority: 4, numeric: true,
                  render: (r) => r.weightKg === null
                    ? <span className="text-muted" title="This part has no weight on record.">Not set</span>
                    : `${formatNumber(r.weightKg, 2)} kg` },
              ] as Array<Column<ShipmentDetail["lines"][number]>>}
              rows={lines} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={25}
              empty={{
                title: "This order has no lines",
                description: "It counts as incoming stock that will never arrive, because there is nothing on it to arrive. Add the lines or cancel the order.",
              }} />
          </Card>
        </div>
      )}

      {data && s && (
        <ReceiveByLine open={receiving} onClose={() => setReceiving(false)}
          shipRef={s.ref} lines={lines} onDone={refresh} />
      )}

      <ConfirmDialog open={emailing} onClose={() => setEmailing(false)}
        title={`Email ${shipRef} to the supplier`} confirmLabel="Send it"
        message={data?.email.to
          ? <>The parts and quantities go to <strong>{data.email.to}</strong>, with no prices.
              {data.email.lastAt ? ` It was already sent on ${formatDateTime(data.email.lastAt)}.` : ""}</>
          : "This supplier has no email address yet. Add one on the supplier's page first."}
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("POST", "shipments/email", { ref: shipRef });
          toast.success(out.message);
          await refresh();
        }} />

      <ConfirmDialog open={undoing} onClose={() => setUndoing(false)}
        title="Undo the receipt" tone="danger" confirmLabel="Undo it"
        message="Every line goes back to nothing received, and the order returns to In transit."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("PUT", "shipments", { ref: shipRef, action: "undo-receipt" });
          toast.success(out.message);
          mutateSx("shipments");
          await refresh();
        }} />
    </PageShell>
  );
}

/**
 * What the record actually says about how this order moved.
 *
 * The feed sends the stage an order is ON, never the stages it passed through,
 * so there is no stage history to draw. These are the dates the order itself
 * carries, plus the one hand-made stage change the system records. Saying so
 * is better than drawing a tidy six-step journey nobody wrote down.
 */
function StageHistory({ shipment: s }: { shipment: ShipmentDetail["shipment"] }) {
  const events: Array<TimelineEvent & { sort: number }> = [];
  const push = (at: string | number | null, title: string, detail: string, tone: TimelineEvent["tone"], actor?: string) => {
    const d = toDate(at);
    if (at === null || d === null) return;
    events.push({ id: title, at, title, detail, tone, actor, sort: d.getTime() });
  };

  push(s.orderedOn, "Ordered", "The order was placed with the supplier.", "info");
  push(s.shipOn, "Left the supplier", "Booked onto its carrier.", "info");
  if (s.receivedOn === null) {
    push(s.eta, "Expected", s.daysLate !== null && s.daysLate > 0
      ? `That date has passed and nothing has been booked in: ${s.daysLate} days late.`
      : "Still due on this date.", s.daysLate !== null && s.daysLate > 0 ? "bad" : "warn");
  } else {
    push(s.receivedOn, "Received", "Every line was booked in and the order closed.", "good");
  }
  push(s.stageSetAt, `Stage set to ${s.stage}`, "Somebody moved this order by hand.", "neutral",
    s.stageSetByName ?? "Name not recorded");

  events.sort((a, b) => a.sort - b.sort);

  if (events.length === 0) {
    return (
      <EmptyState compact title="Not one date on this order"
        description="It has no order date, no shipping date, no ETA and no receipt, so nothing can be said about where it has been." />
    );
  }

  return (
    <>
      <Timeline events={events} max={6}
        renderTime={(at) => (typeof at === "number" ? formatDateTime(at) : formatDateShort(at))} />
      <p className="mt-2 border-t border-line pt-2 text-[12px] text-muted">
        {s.stageSetAt === null
          ? "This is the whole record. The feed sends the stage an order is on now, not the stages it passed through, so nothing was kept of the steps between these dates."
          : "The feed sends the stage an order is on now, not the stages it passed through, so only the last hand-made change is kept."}
      </p>
    </>
  );
}

/**
 * Receiving line by line, which is how it actually arrives: a container is
 * split, half the lines are short, and booking the whole order in would put
 * stock on the shelf that is still at the port.
 */
function ReceiveByLine({ open, onClose, shipRef, lines, onDone }: {
  open: boolean; onClose: () => void; shipRef: string;
  lines: ShipmentDetail["lines"]; onDone: () => Promise<void>;
}) {
  const waiting = React.useMemo(() => lines.filter((l) => l.outstanding > 0), [lines]);
  const [qty, setQty] = React.useState<Record<string, number | null>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  /* Start from what is outstanding each time, so the common case — the lot
     turned up — is one click, and a short delivery is a correction. */
  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setQty(Object.fromEntries(waiting.map((l) => [l.partNo, l.outstanding])));
  }, [open, waiting]);

  const over = waiting.filter((l) => (qty[l.partNo] ?? 0) > l.outstanding);
  const total = waiting.reduce((a, l) => a + Math.min(qty[l.partNo] ?? 0, l.outstanding), 0);

  const save = async () => {
    const picked = waiting
      .map((l) => ({ partNo: l.partNo, qty: qty[l.partNo] ?? 0 }))
      .filter((l) => l.qty > 0);
    if (picked.length === 0) { setError("Put a quantity against at least one line."); return; }
    if (over.length > 0) { setError("One of the lines is above what is still outstanding on it."); return; }
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("PUT", "shipments", { ref: shipRef, action: "receive", lines: picked });
      toast.success(out.message);
      mutateSx("shipments");
      await onDone();
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg" title={`Receive against ${shipRef}`}
      description="Book in what actually turned up, line by line. Leave a line at nought if none of it came. When nothing is left outstanding the order moves to Received on its own."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save} disabled={waiting.length === 0}>
          Book in {formatNumber(total)} units
        </Button>
      </>}>
      {waiting.length === 0 ? (
        <EmptyState compact title="Nothing is outstanding"
          description="Every line on this order has already been booked in." />
      ) : (
        <div className="flex flex-col gap-3">
          {waiting.map((l) => (
            <div key={l.partNo} className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-3 last:border-0">
              <div className="min-w-0 flex-1">
                <p className="sx-tabular text-[13px] font-semibold">{l.partNo}</p>
                <p className="truncate text-[12px] text-muted">{l.name}</p>
                <p className="text-[12px] text-muted">
                  {formatNumber(l.outstanding)} of {formatNumber(l.qty)} still outstanding
                </p>
              </div>
              <NumberField label="Arrived" className="w-32"
                value={qty[l.partNo] ?? null} min={0} max={l.outstanding}
                error={(qty[l.partNo] ?? 0) > l.outstanding ? `More than the ${formatNumber(l.outstanding)} outstanding` : null}
                onChange={(v) => setQty((f) => ({ ...f, [l.partNo]: v }))} />
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
    </Modal>
  );
}
