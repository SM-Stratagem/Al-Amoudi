"use client";
import * as React from "react";
import { Calculator, Check, Download, Lightbulb, Printer, Target, Wallet } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, KeyValueList,
  KeyValueRow, Modal, Money, Num, NumberField, ProgressBar, RequirePermission, SelectField,
  Skeleton, Stat, StatusPill, SxBarChart, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend, sxUrl } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatMonth, formatNumber, relativeTime } from "@/lib/sx/format";

interface Line {
  partNo: string; name: string; group: string; unit: string;
  locationCode: string; locationName: string;
  supplierCode: string | null; supplierName: string | null;
  onHand: number | null; onOrder: number; monthlyDemand: number | null;
  coverDays: number | null; leadDays: number | null; leadSource: string | null;
  suggestedQty: number; qty: number; packSize: number | null;
  mode: string | null; modeReason: string | null; urgency: string; reason: string;
  runsOutOn: string | null; arrivesOn: string | null; forecastMethod: string | null;
  weightKg: number | null; volumeM3: number | null; unitCost: number | null;
  approvedAt: number | null; approvedQty: number | null; reasonForChange: string | null;
  warnings: string[]; link: { href: string };
}

export default function ReorderPage() {
  return <RequirePermission perm="replenishment.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency, can } = useAccess();
  const { values, set } = useParams(["supplier", "partNo", "why"]);
  const { data: suppliers } = useSx<{ rows: Array<{ code: string | null; name: string; lines: number; units: number; critical: number }> }>(
    "reorder/suppliers");
  /* Lines whose part names no supplier come back as one row with no code.
     They cannot make a sheet — there is nobody to send it to — so the page
     opens on the first REAL supplier with lines, and says plainly when
     there is none, rather than landing on a blank table. */
  const realSuppliers = (suppliers?.rows ?? []).filter((s): s is typeof s & { code: string } => s.code !== null);
  const unassigned = (suppliers?.rows ?? []).find((s) => s.code === null) ?? null;
  const supplier = values.supplier || realSuppliers[0]?.code || "";
  const { data, loading, refreshing, error, refresh } = useSx<{
    rows: Line[]; total: number;
    totals: { units: number; cartons: number; volumeM3: number | null; weightKg: number | null; cost: number | null; costNote: string | null };
    minOrderValue: number | null; targetCoverDays: number; planRunAt: number | null; planLines: number | null; asOf: string;
  }>(supplier !== "" ? "reorder/sheet" : null, { supplier, limit: 500 });

  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [budgetOpen, setBudgetOpen] = React.useState(false);
  const [approving, setApproving] = React.useState(false);
  const [edits, setEdits] = React.useState<Record<string, number>>({});
  const [reasons, setReasons] = React.useState<Record<string, string>>({});

  React.useEffect(() => { setSelected(new Set()); setEdits({}); setReasons({}); }, [supplier]);

  const key = (r: Line) => `${r.partNo}|${r.locationCode}`;
  const qtyOf = (r: Line) => edits[key(r)] ?? r.qty;

  const toggle = (k: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  const run = async (path: string, body: Record<string, unknown>) => {
    try {
      const out = await sxSend<{ message: string }>("POST", path, { supplier, ...body });
      toast.success(out.message);
      await refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const columns: Array<Column<Line>> = [
    {
      key: "__pick", header: "", width: "40px",
      render: (r) => (
        <input type="checkbox" className="sx-focus" aria-label={`Approve ${r.partNo}`}
          checked={selected.has(key(r))}
          onClick={(e) => e.stopPropagation()}
          onChange={() => toggle(key(r))} />
      ),
    },
    { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
      render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
        <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
    { key: "locationName", header: "Where", priority: 6, render: (r) => r.locationName },
    { key: "urgency", header: "Urgency", priority: 1, sortable: true,
      sortValue: (r) => ["critical", "high", "normal", "low"].indexOf(r.urgency),
      render: (r) => <StatusPill kind="severity" status={r.urgency === "critical" ? "critical" : r.urgency === "high" ? "high" : "medium"} /> },
    { key: "onHand", header: "On hand", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.onHand,
      render: (r) => <Units value={r.onHand} /> },
    { key: "onOrder", header: "Incoming", priority: 7, numeric: true, render: (r) => <Units value={r.onOrder} /> },
    { key: "monthlyDemand", header: "Demand a month", priority: 8, numeric: true,
      render: (r) => <Num value={r.monthlyDemand} decimals={1} /> },
    { key: "coverDays", header: "Days of cover", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.coverDays,
      render: (r) => r.coverDays === null
        ? <span className="text-muted">Needs data</span>
        : <span className={cx(r.leadDays !== null && r.coverDays < r.leadDays && "font-semibold text-bad-ink")}>
            {Math.round(r.coverDays)}
          </span> },
    { key: "leadDays", header: "Lead time", priority: 9, numeric: true,
      render: (r) => r.leadDays === null ? <span className="text-muted">&mdash;</span>
        : <span title={`From ${r.leadSource}`}>{r.leadDays} days</span> },
    { key: "suggestedQty", header: "Suggested", priority: 4, numeric: true, sortable: true,
      sortValue: (r) => r.suggestedQty, render: (r) => <Units value={r.suggestedQty} /> },
    {
      key: "qty", header: "Order", priority: 5, numeric: true, width: "110px",
      render: (r) => (
        <input
          type="number" min={0} step={r.packSize ?? 1}
          aria-label={`Order quantity for ${r.partNo}`}
          value={qtyOf(r)}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = Number(e.target.value);
            setEdits((s) => ({ ...s, [key(r)]: Number.isFinite(v) ? v : 0 }));
          }}
          /* Saved once, when the box is left, not on every keystroke: typing
             "12" sent 1 then 12 as two racing requests, and a failure was
             swallowed so an unsaved quantity looked saved. */
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          onBlur={(e) => {
            if (e.target.value === "" || edits[key(r)] === undefined) return;
            const v = Number(e.target.value);
            if (!Number.isFinite(v) || v < 0) return;
            void sxSend("PUT", "reorder/draft", {
              partNo: r.partNo, location: r.locationCode, supplier: r.supplierCode, qty: v,
            }).catch((err) => toast.error(`The quantity for ${r.partNo} was not saved. ${errorMessage(err)}`));
          }}
          className="sx-focus sx-tabular min-h-[36px] w-24 rounded-lg border border-line-strong bg-surface px-2 text-right text-[13px]"
        />
      ),
    },
    { key: "reason", header: "Why it is needed",
      render: (r) => (
        <span className="block">
          <span className="block text-[12px] text-muted">{r.reason}</span>
          {r.warnings.map((w) => (
            <span key={w} className="mt-0.5 block text-[12px] text-warn-ink">{w}</span>
          ))}
        </span>
      ) },
    { key: "mode", header: "Mode",
      render: (r) => r.mode
        ? <span className="sx-chip bg-cream text-muted" title={r.modeReason ?? ""}>{r.mode.toUpperCase()}</span>
        : <span className="text-muted">&mdash;</span> },
    { key: "__why", header: "", width: "90px",
      render: (r) => (
        <Button size="sm" variant="ghost" icon={Lightbulb}
          onClick={(e) => { e.stopPropagation(); set({ why: key(r) }); }}>
          Why?
        </Button>
      ) },
  ];

  return (
    <PageShell
      title="Reorder sheet"
      section="Stock"
      subtitle="What to order, how much, and why."
      explain={
        <>
          Every quantity comes from the reorder plan, a background job that runs when new data
          arrives. Each row says <strong>why it is needed</strong> in plain words, and
          <strong> Why?</strong> opens the whole working: the forecast, the lead time and the
          order maths, step by step.
        </>
      }
      meta={data ? (
        <>
          <AsOfChip asOf={data.asOf} source="plan" />
          {data.planRunAt && <span className="sx-chip bg-cream text-muted">plan ran {relativeTime(data.planRunAt)}</span>}
        </>
      ) : undefined}
      actions={
        <>
          <Button size="sm" icon={Target} onClick={() => run("reorder/fill-to-target", {})}>
            Fill to {data?.targetCoverDays ?? 90} days
          </Button>
          <Button size="sm" icon={Wallet} onClick={() => setBudgetOpen(true)}>Fit to budget</Button>
          <Button size="sm" icon={Download} href={sxUrl("export/csv", { dataset: "plan" })}>Download all</Button>
          <Button size="sm" icon={Printer} onClick={() => window.print()}>Print</Button>
          {can("replenishment.approve") && (
            <Button size="sm" variant="primary" icon={Check} disabled={selected.size === 0}
              onClick={() => setApproving(true)}>
              Approve {selected.size || ""}
            </Button>
          )}
        </>
      }
      filters={supplier}
    >
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        {realSuppliers.length > 0 && (
          <SelectField label="Supplier" value={supplier} onChange={(e) => set({ supplier: e.target.value })}
            className="md:w-72"
            options={realSuppliers.map((s) => ({
              value: s.code,
              label: `${s.name} — ${s.lines} lines${s.critical ? `, ${s.critical} critical` : ""}`,
            }))} />
        )}
        {unassigned && realSuppliers.length > 0 && (
          <p className="text-[12px] text-muted md:mb-2">
            {formatNumber(unassigned.lines)} more {unassigned.lines === 1 ? "line has" : "lines have"} no
            supplier set, so {unassigned.lines === 1 ? "it is" : "they are"} on no sheet.
          </p>
        )}
        <Button size="sm" variant="ghost" icon={Calculator}
          onClick={async () => {
            try {
              const out = await sxSend<{ message: string }>("POST", "reorder/replan", {});
              toast.success(out.message);
              await refresh();
            } catch (e) { toast.error(errorMessage(e)); }
          }}>
          Run the plan now
        </Button>
      </div>

      {suppliers && realSuppliers.length === 0 ? (
        <Card>
          {unassigned ? (
            <EmptyState
              title="No line to order has a supplier set"
              description={`${formatNumber(unassigned.lines)} ${unassigned.lines === 1 ? "line needs" : "lines need"} ordering, but no part among them names a supplier, so there is nobody to send a sheet to. Set the supplier on those parts, then run the plan again.`}
              action={<Button size="sm" href="/dashboard/parts">Open Parts</Button>}
            />
          ) : (
            <EmptyState reason="nodata" title="Nothing to order yet"
              description="The reorder plan has no lines to order. It fills in once stock and sales are loaded and the plan has run." />
          )}
        </Card>
      ) : (<>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Lines" value={<Num value={data?.total ?? null} />} loading={loading} />
        <Stat label="Units" value={<Units value={data?.totals.units ?? null} compact />} loading={loading} />
        <Stat label="Cartons" value={<Units value={data?.totals.cartons ?? null} compact />} loading={loading} />
        <Stat label="Weight"
          value={data?.totals.weightKg === null || data?.totals.weightKg === undefined ? null
            : `${formatNumber(Math.round(data.totals.weightKg))} kg`}
          reason="Some parts have no weight on record, so this cannot be totalled."
          loading={loading} />
        {can("cost.view") && (
          <Stat label="Cost" value={<Money value={data?.totals.cost ?? null} currency={currency} compact />}
            reason={data?.totals.costNote ?? undefined} loading={loading} />
        )}
      </div>

      {data?.minOrderValue && (
        <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
          This supplier has a minimum order value of {formatNumber(data.minOrderValue)}.
        </p>
      )}

      <DataTable
        caption="Reorder sheet"
        columns={columns}
        rows={data?.rows}
        rowKey={key}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        pageSize={25}
        maxHeight="68vh"
        hasData={data ? true : undefined}
        empty={{
          reason: "clear",
          title: "Nothing to order from this supplier",
          description: "Every part they supply has enough on hand and on order for the next review.",
        }}
      />
      </>)}

      <WhyDrawer which={values.why} onClose={() => set({ why: "" })} />

      <FitToBudget open={budgetOpen} onClose={() => setBudgetOpen(false)} supplier={supplier} onDone={refresh} />

      <ConfirmDialog
        open={approving}
        onClose={() => setApproving(false)}
        title={`Approve ${selected.size} ${selected.size === 1 ? "line" : "lines"}`}
        confirmLabel="Approve them"
        message={
          <>
            <p>These lines will be approved and whoever arranges shipping will be told.</p>
            <ul className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-line text-[12px]">
              {[...selected].map((k) => {
                const r = (data?.rows ?? []).find((x) => key(x) === k);
                if (!r) return null;
                const differs = qtyOf(r) !== r.suggestedQty;
                return (
                  <li key={k} className="border-b border-line px-2 py-1.5 last:border-0">
                    <span className="flex items-center justify-between gap-2">
                      <span>{r.partNo} at {r.locationCode}</span>
                      <span className="sx-tabular">{qtyOf(r)}{differs ? ` (plan: ${r.suggestedQty})` : ""}</span>
                    </span>
                    {differs && (
                      <input
                        value={reasons[k] ?? ""}
                        onChange={(e) => setReasons((s) => ({ ...s, [k]: e.target.value }))}
                        placeholder="Why is this different from the plan?"
                        aria-label={`Reason for changing ${r.partNo}`}
                        className="sx-focus mt-1 min-h-[36px] w-full rounded border border-line-strong bg-surface px-2 text-[12px]"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-muted">
              A quantity that differs from the plan needs a reason. It is kept with who approved
              it, when, and both figures. Approving the same line twice is not possible.
            </p>
          </>
        }
        onConfirm={async () => {
          const lines = [...selected].map((k) => {
            const r = (data?.rows ?? []).find((x) => key(x) === k);
            if (!r) return null;
            return { partNo: r.partNo, location: r.locationCode, qty: qtyOf(r), reason: reasons[k] };
          }).filter(Boolean);
          const out = await sxSend<{ message: string; results: Array<{ ok: boolean; message?: string }> }>(
            "POST", "reorder/approve", { supplier, lines }, { idempotencyKey: true });
          const failed = out.results.filter((r) => !r.ok);
          if (failed.length) toast.error(failed[0].message ?? out.message);
          else toast.success(out.message);
          setSelected(new Set());
          await refresh();
        }}
      />
    </PageShell>
  );
}

function FitToBudget({ open, onClose, supplier, onDone }:
  { open: boolean; onClose: () => void; supplier: string; onDone: () => Promise<void> }) {
  const { can, currency } = useAccess();
  const [budget, setBudget] = React.useState<number | null>(10000);
  const [unit, setUnit] = React.useState<"units" | "money">("units");
  const [preview, setPreview] = React.useState<null | {
    lines: Array<{ partNo: string; name: string; locationCode: string; suggestedQty: number; qty: number; dropped: boolean }>;
    usedUnits: number; usedValue: number | null; fullNeedUnits: number; fullNeedValue: number | null;
    unknownCost: string[]; unknownCostNote: string | null; summary: string;
  }>(null);
  const [busy, setBusy] = React.useState(false);

  const run = async (apply: boolean) => {
    setBusy(true);
    try {
      const out = await sxSend<NonNullable<typeof preview> & { message?: string }>(
        "POST", "reorder/fit-to-budget", { supplier, budget, unit, apply });
      if (apply) { toast.success("The sheet has been fitted to the budget."); await onDone(); onClose(); }
      else setPreview(out);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Fit the order to a budget" size="lg"
      description="The most urgent lines are filled first, in whole packs, until the budget runs out."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={() => run(false)}>Preview</Button>
          <Button variant="primary" disabled={!preview} loading={busy} onClick={() => run(true)}>Apply it</Button>
        </>
      }>
      <div className="flex flex-col gap-3">
        <SelectField label="Budget in" value={unit} onChange={(e) => setUnit(e.target.value as "units" | "money")}
          options={[
            { value: "units", label: "Units" },
            { value: "money", label: `Money (${currency})`, disabled: !can("cost.view") },
          ]}
          hint={can("cost.view") ? undefined : "A money budget needs access to costs."} />
        <NumberField label="How much?" value={budget} onChange={setBudget} unit={unit === "units" ? "units" : currency} min={0} />

        {preview && (
          <>
            <Card title="What it would do">
              <KeyValueList>
                <KeyValueRow label="Used" mono>
                  {unit === "units" ? formatNumber(preview.usedUnits) : <Money value={preview.usedValue} currency={currency} />}
                </KeyValueRow>
                <KeyValueRow label="The full recommendation needs" mono>
                  {unit === "units"
                    ? formatNumber(preview.fullNeedUnits)
                    : preview.fullNeedValue === null
                      ? <span className="text-muted">Cannot be valued — some lines have no cost</span>
                      : <Money value={preview.fullNeedValue} currency={currency} />}
                </KeyValueRow>
                <KeyValueRow label="Lines cut back" mono>
                  {formatNumber(preview.lines.filter((l) => l.dropped).length)}
                </KeyValueRow>
              </KeyValueList>
              {preview.unknownCostNote && (
                <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">{preview.unknownCostNote}</p>
              )}
            </Card>
            <DataTable caption="Preview of the fitted order"
              columns={[
                { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                { key: "suggestedQty", header: "Plan", priority: 1, numeric: true, render: (r) => <Units value={r.suggestedQty} /> },
                { key: "qty", header: "Fitted", priority: 2, numeric: true,
                  render: (r) => <span className={cx(r.dropped && "font-semibold text-warn-ink")}>{formatNumber(r.qty)}</span> },
              ]}
              rows={preview.lines} rowKey={(r) => `${r.partNo}|${r.locationCode}`} pageSize={10} />
          </>
        )}
      </div>
    </Modal>
  );
}

function WhyDrawer({ which, onClose }: { which: string; onClose: () => void }) {
  const [partNo, location] = which ? which.split("|") : ["", ""];
  const { data, loading } = useSx<{
    partNo: string; location: string;
    forecast: { available?: false; reason?: string; monthly?: number; daily?: number; method?: string;
      errorPct?: number | null; steps?: Array<{ label: string; value: string; note?: string }>; summary?: string; intermittent?: boolean };
    leadTime: { days: number; mode: string; source: string; sourceLabel: string; steps: Array<{ label: string; value: string; note?: string }> };
    order: { available?: false; reason?: string; steps?: Array<{ label: string; value: string; note?: string }>;
      summary?: string; reason_?: string; suggestedQty?: number; targetUnits?: number; safetyUnits?: number };
    mode: { mode: string | null; usualMode: string; reason: string | null };
    history: Array<{ month: string; units: number | null }>;
  }>(which ? "reorder/why" : null, { partNo, location });

  const Steps = ({ steps }: { steps?: Array<{ label: string; value: string; note?: string }> }) => (
    <ol className="flex flex-col gap-2">
      {(steps ?? []).map((s, i) => (
        <li key={i} className="flex flex-col gap-0.5 border-l-2 border-line pl-3">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13px]">{s.label}</span>
            <span className="sx-tabular shrink-0 text-[13px] font-semibold">{s.value}</span>
          </span>
          {s.note && <span className="text-[12px] text-muted">{s.note}</span>}
        </li>
      ))}
    </ol>
  );

  return (
    <Drawer open={Boolean(which)} onClose={onClose} wide
      title="Why this quantity?"
      description={which ? `${partNo} at ${location}` : undefined}>
      {loading && <Skeleton className="h-96" />}
      {data && (
        <div className="flex flex-col gap-4">
          <Card title="1. What we expect to sell"
            subtitle={data.forecast.available === false ? undefined : data.forecast.method}>
            {data.forecast.available === false
              ? <EmptyState title="We cannot forecast this part" description={data.forecast.reason} compact />
              : <>
                  <Steps steps={data.forecast.steps} />
                  <p className="mt-3 rounded-lg bg-cream px-3 py-2 text-[12px]">{data.forecast.summary}</p>
                </>}
          </Card>

          <Card title="2. How long a new order takes"
            subtitle={`By ${data.leadTime.mode}, the supplier's usual way \u00B7 from ${data.leadTime.sourceLabel}`}>
            <Steps steps={data.leadTime.steps} />
          </Card>

          <Card title="3. How much to order">
            {data.order.available === false
              ? <EmptyState title="We cannot work out a quantity" description={data.order.reason} compact />
              : <>
                  <Steps steps={data.order.steps} />
                  <p className="mt-3 rounded-lg bg-cream px-3 py-2 text-[12px]">{data.order.summary}</p>
                </>}
          </Card>

          <Card title="4. How to ship it">
            <p className="text-[13px]">
              <span className="font-semibold">{(data.mode.mode ?? "—").toUpperCase()}</span>
              {data.mode.reason ? <> — {data.mode.reason}</> : null}
            </p>
          </Card>

          <Card title="Its demand over 24 months" padding="none">
            <div className="p-3">
              <SxBarChart data={data.history as unknown as Array<Record<string, unknown>>}
                xKey="month" xFormat={(m) => formatMonth(m)} height={200}
                series={[{ key: "units", label: "Units sold" }]} />
            </div>
          </Card>
        </div>
      )}
    </Drawer>
  );
}

