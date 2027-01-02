"use client";
import * as React from "react";
import { ArrowLeftRight, Printer, Search } from "lucide-react";
import {
  AsOfChip, Button, Card, DataTable, EmptyState, Modal, NumberField, Num, RequirePermission,
  SearchBox, SelectField, Skeleton, Stat, StatusPill, Tabs, Timeline, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatNumber, relativeTime } from "@/lib/sx/format";

export default function TransfersPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "partNo", "from", "stage"]);
  return (
    <PageShell
      title="Transfers &amp; stock locator"
      section="Stock"
      subtitle="Find a part at a sister branch, and move it to where it will sell."
      explain={
        <>
          The locator shows a part at every one of our locations, ranked by distance from the
          branch you pick. <strong>Spare</strong> is what a branch holds above its own minimum &mdash;
          only that can be requested, so a transfer never empties the branch it came from.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Transfer views" tabs={[
        { key: "locate", label: "Locate a part" },
        { key: "suggested", label: "Suggested moves" },
        { key: "list", label: "Transfers" },
      ]}>
        {(tab) =>
          tab === "suggested" ? <Suggested />
          : tab === "list" ? <TransferList stage={values.stage} onStage={(v) => set({ stage: v })} />
          : <Locate values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

function Locate({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { can } = useAccess();
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const places = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");
  const { data, loading, error } = useSx<{
    part: { partNo: string; name: string; group: string; unit: string };
    rows: Array<{ locationCode: string; name: string; kind: string; region: string | null; city: string | null;
      onHand: number | null; minShelf: number | null; spare: number | null; tracked: boolean;
      lastDemandOn: string | null; distanceKm: number | null; canRequest: boolean }>;
    total: number; from: string | null; note: string | null; asOf: string;
  }>(values.partNo ? "transfers/locate" : null, { partNo: values.partNo, from: values.from });
  const [requesting, setRequesting] = React.useState<{ from: string; to: string; partNo: string } | null>(null);

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SearchBox defaultValue={values.partNo} onSearch={(v) => set({ partNo: v })}
          placeholder="Type a part number" label="Part number" />
        <SelectField label="Your branch" value={values.from} onChange={(e) => set({ from: e.target.value })}
          placeholder="Not set" className="md:w-56"
          options={places.map((p) => ({ value: p.code, label: p.name }))} />
      </div>

      {!values.partNo && <Card><EmptyState icon={Search} title="Type a part number"
        description="You will see it at every main store and branch, nearest first." /></Card>}
      {values.partNo && loading && <Skeleton className="h-64 rounded-xl" />}
      {values.partNo && error && <Card><EmptyState title="We could not find that part" description={error.message} /></Card>}

      {data && (
        <>
          {data.note && <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data.note}</p>}
          <Card className="mb-4" title={data.part.partNo} subtitle={data.part.name}
            meta={<AsOfChip asOf={data.asOf} source="erp" />} />
          <DataTable
            caption="This part at every location"
            columns={[
              { key: "name", header: "Location", priority: 0, render: (r) => <span className="block">
                <span className="font-medium">{r.name}</span>
                {r.city && <span className="block text-[12px] text-muted">{r.city}</span>}</span> },
              { key: "distanceKm", header: "Distance", priority: 3, numeric: true, sortable: true,
                sortValue: (r) => r.distanceKm,
                render: (r) => r.distanceKm === null
                  ? <span className="text-muted" title="Choose your branch to rank these by distance.">&mdash;</span>
                  : `${formatNumber(r.distanceKm)} km` },
              { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
                render: (r) => r.tracked ? <Units value={r.onHand} /> : <span className="text-muted">Not tracked</span> },
              { key: "minShelf", header: "Minimum", priority: 4, numeric: true,
                render: (r) => r.minShelf === null ? <span className="text-muted">&mdash;</span> : formatNumber(r.minShelf) },
              { key: "spare", header: "Spare", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.spare,
                render: (r) => r.spare === null
                  ? <span className="text-muted">&mdash;</span>
                  : <span className={cx(r.spare > 0 && "font-semibold text-good-ink")}>{formatNumber(r.spare)}</span> },
              ...(can("shipments.edit") ? [{
                key: "actions", header: "",
                render: (r: { canRequest: boolean; locationCode: string }) => r.canRequest ? (
                  <Button size="sm" icon={ArrowLeftRight}
                    onClick={(e) => { e.stopPropagation();
                      setRequesting({ from: r.locationCode, to: values.from, partNo: data.part.partNo }); }}>
                    Request
                  </Button>
                ) : null,
              }] : []),
            ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
            rows={data.rows} rowKey={(r) => r.locationCode} pageSize={25}
            empty={{ title: "Nowhere holds this part" }}
          />
          <RequestTransfer req={requesting} onClose={() => setRequesting(null)} />
        </>
      )}
    </>
  );
}

function RequestTransfer({ req, onClose }: { req: { from: string; to: string; partNo: string } | null; onClose: () => void }) {
  const [qty, setQty] = React.useState<number | null>(1);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    if (!req) return;
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "transfers", {
        fromCode: req.from, toCode: req.to, reason,
        lines: [{ partNo: req.partNo, qty: qty ?? 1 }],
      }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("transfers");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={req !== null} onClose={onClose} title="Request a transfer"
      description={req ? `${req.partNo} from ${req.from} to ${req.to}` : undefined}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Request it</Button></>}>
      <div className="flex flex-col gap-3">
        <NumberField label="How many?" value={qty} onChange={setQty} unit="units" min={1} />
        <label className="min-w-0">
          <span className="mb-1 block text-[12px] font-semibold">Why do you need it?</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="A customer is waiting"
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
        </label>
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </div>
    </Modal>
  );
}

function Suggested() {
  const { data, loading } = useSx<{
    rows: Array<{ partNo: string; toCode: string; toName: string; toLostLines: number; toLostUnits: number;
      fromCode: string; fromName: string; fromOnHand: number; fromMonthlyDemand: number; fromSpare: number;
      suggestedQty: number; distanceKm: number | null; why: string; link: { href: string } }>;
    total: number; empty?: string; asOf: string;
  }>("transfers/suggested", { limit: 50 });

  if (!loading && data?.empty) {
    return <Card><EmptyState icon={ArrowLeftRight} title="Nothing to suggest" description={data.empty} /></Card>;
  }
  return (
    <>
      <p className="mb-4 text-[13px] text-muted">
        Each row is a branch losing sales on a part that another branch is sitting on.
        Both sides&apos; figures are shown so you can judge it.
      </p>
      <DataTable
        caption="Suggested transfers"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
          { key: "fromName", header: "From", priority: 1, render: (r) => <span className="block">
            <span className="font-medium">{r.fromName}</span>
            <span className="block text-[12px] text-muted">{formatNumber(r.fromOnHand)} on hand, {r.fromMonthlyDemand.toFixed(1)}/month</span></span> },
          { key: "toName", header: "To", priority: 2, render: (r) => <span className="block">
            <span className="font-medium">{r.toName}</span>
            <span className="block text-[12px] text-muted">{formatNumber(r.toLostLines)} requests turned away</span></span> },
          { key: "suggestedQty", header: "Move", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.suggestedQty, render: (r) => <Units value={r.suggestedQty} /> },
          { key: "distanceKm", header: "Distance", priority: 4, numeric: true,
            render: (r) => r.distanceKm === null ? <span className="text-muted">&mdash;</span> : `${formatNumber(r.distanceKm)} km` },
          { key: "why", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.why}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.fromCode}|${r.toCode}`} rowHref={(r) => r.link.href}
        loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "Nothing to suggest" }}
      />
    </>
  );
}

function TransferList({ stage, onStage }: { stage: string; onStage: (v: string) => void }) {
  const { can } = useAccess();
  const { data, loading } = useSx<{
    rows: Array<{ id: number; ref: string; stage: string; reason: string | null;
      fromCode: string; fromName: string; toCode: string; toName: string;
      requestedAt: number; agreedAt: number | null; pickedAt: number | null; sentAt: number | null; receivedAt: number | null;
      lines: Array<{ partNo: string; name: string; qty: number; receivedQty: number }>;
      link: { href: string } }>;
    total: number; counts: Record<string, number>; stages: string[]; asOf: string;
  }>("transfers/list", { stage, limit: 50 });
  const [open, setOpen] = React.useState<string | null>(null);

  const advance = async (ref: string, next: string) => {
    try {
      const out = await sxSend<{ message: string }>("PUT", "transfers", { ref, stage: next });
      toast.success(out.message);
      mutateSx("transfers");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const STAGES = ["requested", "agreed", "picked", "sent", "received"];
  const row = data?.rows.find((r) => r.ref === open);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-5">
        {STAGES.map((s) => (
          <Stat key={s} label={s === "sent" ? "On its way" : s[0].toUpperCase() + s.slice(1)}
            value={<Num value={data?.counts?.[s] ?? 0} />} loading={loading}
            href={`?tab=list&stage=${s}`} />
        ))}
      </div>
      {stage && <Button size="sm" variant="ghost" className="mb-3" onClick={() => onStage("")}>Show every stage</Button>}

      <DataTable
        caption="Transfers"
        columns={[
          { key: "ref", header: "Transfer", priority: 0, render: (r) => r.ref },
          { key: "fromName", header: "From", priority: 1, render: (r) => r.fromName },
          { key: "toName", header: "To", priority: 2, render: (r) => r.toName },
          { key: "stage", header: "Stage", priority: 3, render: (r) => <StatusPill kind="transfer" status={r.stage} /> },
          { key: "lines", header: "Parts", priority: 4, numeric: true, render: (r) => <Num value={r.lines.length} /> },
          { key: "requestedAt", header: "Requested", priority: 5, render: (r) => relativeTime(r.requestedAt) },
          { key: "actions", header: "", render: (r) => (
            <Button size="sm" onClick={(e) => { e.stopPropagation(); setOpen(r.ref); }}>Open</Button>
          ) },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.ref} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "No transfers", description: "Request one from the stock locator." }}
      />

      <Modal open={row !== undefined} onClose={() => setOpen(null)} title={row?.ref ?? "Transfer"} size="lg"
        description={row ? `${row.fromName} → ${row.toName}` : undefined}
        footer={can("shipments.edit") && row && row.stage !== "received" ? (
          <Button variant="primary" onClick={() => {
            const i = STAGES.indexOf(row.stage);
            void advance(row.ref, STAGES[Math.min(i + 1, STAGES.length - 1)]);
            setOpen(null);
          }}>
            Move to {STAGES[Math.min(STAGES.indexOf(row.stage) + 1, STAGES.length - 1)]}
          </Button>
        ) : undefined}>
        {row && (
          <>
            {row.reason && <p className="mb-3 rounded-lg bg-cream px-3 py-2 text-[13px]">{row.reason}</p>}
            <Timeline
              events={[
                { id: 1, at: row.requestedAt, title: "Requested" },
                ...(row.agreedAt ? [{ id: 2, at: row.agreedAt, title: "Agreed" }] : []),
                ...(row.pickedAt ? [{ id: 3, at: row.pickedAt, title: "Picked" }] : []),
                ...(row.sentAt ? [{ id: 4, at: row.sentAt, title: "On its way" }] : []),
                ...(row.receivedAt ? [{ id: 5, at: row.receivedAt, title: "Received", tone: "good" as const }] : []),
              ]}
              renderTime={(at) => relativeTime(at)}
            />
            <div className="mt-2 flex justify-end"><Button size="sm" icon={Printer} onClick={() => window.print()}>Print</Button></div>
            <DataTable caption="Lines on this transfer" className="mt-3"
              columns={[
                { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                { key: "name", header: "Name", priority: 1, render: (r) => r.name },
                { key: "qty", header: "Asked for", priority: 2, numeric: true, render: (r) => <Units value={r.qty} /> },
                { key: "receivedQty", header: "Received", priority: 3, numeric: true, render: (r) => <Units value={r.receivedQty} /> },
              ]}
              rows={row.lines} rowKey={(r) => r.partNo} pageSize={10} />
          </>
        )}
      </Modal>
    </>
  );
}

