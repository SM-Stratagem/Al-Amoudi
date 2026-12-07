"use client";
import * as React from "react";
import Link from "next/link";
import { Wand2 } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, ConfirmDialog, DataTable, Drawer, EmptyState,
  KeyValueList, KeyValueRow, Money, Num, Pct, RequirePermission, SearchBox, SelectField,
  Skeleton, StatusPill, SxBarChart, Tabs, Units, chartSummary, cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatMonth, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";
import { MOVEMENT_CLASSES } from "@/lib/sx/constants";

interface PartRow {
  partNo: string; name: string; group: string; brand: string | null;
  movementClass: string | null; suggestedClass: string | null;
  supplierCode: string | null; barcode: string | null;
  listPrice: number | null; tradePrice: number | null; cost: number | null;
  coreCharge: number | null; status: string; supersededBy: string | null;
  unit: string; isReman: boolean; stock: number | null; lastDemandOn: string | null;
  fitsVehicles: number; link: { href: string };
}

export default function PartsPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values, set, clear, any } = useParams(["tab", "q", "group", "brand", "supplier", "class", "status", "make", "partNo"]);
  const [applying, setApplying] = React.useState(false);

  const { data, loading, refreshing, error, refresh } = useSx<{
    rows: PartRow[]; total: number; counts: { current: number; superseded: number; obsolete: number }; asOf: string;
  }>("parts/list", { ...values, partNo: undefined, limit: 50 });
  const { data: filters } = useSx<{
    groups: Array<{ value: string; label: string; count: number }>;
    brands: Array<{ value: string; label: string; count: number }>;
    suppliers: Array<{ value: string; label: string }>;
    makes: Array<{ value: string; label: string }>;
  }>("parts/filters");

  const columns: Array<Column<PartRow>> = [
    { key: "partNo", header: "Part number", priority: 0, sortable: true, sortValue: (r) => r.partNo,
      render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
        <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
    { key: "group", header: "Group", priority: 3, sortable: true, sortValue: (r) => r.group, render: (r) => r.group },
    { key: "brand", header: "Brand", priority: 6, render: (r) => r.brand ?? "—" },
    { key: "movementClass", header: "Class", priority: 1, sortable: true, sortValue: (r) => r.movementClass,
      render: (r) => (
        <span className="flex items-center gap-1">
          <span className={cx("font-semibold", !r.movementClass && "text-muted")}>{r.movementClass ?? "—"}</span>
          {r.suggestedClass && r.suggestedClass !== r.movementClass && (
            <span className="sx-chip bg-info-soft text-info-ink" title="What the demand suggests">
              {r.suggestedClass}
            </span>
          )}
        </span>
      ) },
    { key: "status", header: "Status", priority: 2, render: (r) => <StatusPill kind="supersession" status={r.status} help /> },
    { key: "stock", header: "Stock", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.stock,
      render: (r) => <Units value={r.stock} /> },
    { key: "fitsVehicles", header: "Fits", priority: 5, numeric: true, sortable: true, sortValue: (r) => r.fitsVehicles,
      render: (r) => r.fitsVehicles === 0
        ? <span className="text-bad-ink" title="No vehicle is listed as taking this part, so nobody can find it by vehicle.">0</span>
        : <Link href={sxHref.fitment({ partNo: r.partNo })} className="sx-focus rounded hover:underline">{formatNumber(r.fitsVehicles)}</Link> },
    { key: "supplierCode", header: "Supplier", render: (r) => r.supplierCode ?? <span className="text-bad-ink" title="Without a supplier it cannot appear on a reorder sheet.">Not set</span> },
    { key: "coreCharge", header: "Core charge", numeric: true,
      render: (r) => !r.isReman ? <span className="text-muted">—</span>
        : r.coreCharge === null
          ? <span className="text-bad-ink" title="A rebuilt part with no core charge means the old unit is never chased.">Missing</span>
          : <Num value={r.coreCharge} decimals={2} /> },
    { key: "lastDemandOn", header: "Last demand", render: (r) => r.lastDemandOn ?? <span className="text-muted">Never</span> },
  ];

  return (
    <PageShell
      title="Parts"
      section="Stock"
      subtitle="The catalogue, with what the demand says about each part."
      explain={
        <>
          A part&apos;s <strong>movement class</strong> is worked out from how many separate
          times it was asked for, not how many units sold: one fleet order of 500 filters is
          one demand, not five hundred. The class a person typed sits beside the one the
          demand suggests, so you can see where they disagree.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      actions={can("data.manage")
        ? <Button size="sm" icon={Wand2} onClick={() => setApplying(true)}>Use suggested classes</Button>
        : undefined}
      filters={`${values.tab}|${values.group}`}
    >
      <Tabs ariaLabel="Part views" tabs={[
        { key: "current", label: "Current", count: data?.counts.current },
        { key: "superseded", label: "Superseded", count: data?.counts.superseded },
        { key: "obsolete", label: "Obsolete / NLA", count: data?.counts.obsolete },
        { key: "nomovement", label: "No movement" },
      ]}>
        {() => (
          <>
            <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
              <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
                placeholder="Search by part number, name or OEM reference" />
              <SelectField label="Group" value={values.group} onChange={(e) => set({ group: e.target.value })}
                placeholder="Every group" className="md:w-44"
                options={(filters?.groups ?? []).map((g) => ({ value: g.value, label: g.label }))} />
              <SelectField label="Brand" value={values.brand} onChange={(e) => set({ brand: e.target.value })}
                placeholder="Every brand" className="md:w-36"
                options={(filters?.brands ?? []).map((b) => ({ value: b.value, label: b.label }))} />
              <SelectField label="Supplier" value={values.supplier} onChange={(e) => set({ supplier: e.target.value })}
                placeholder="Every supplier" className="md:w-44"
                options={(filters?.suppliers ?? []).map((s) => ({ value: s.value, label: s.label }))} />
              <SelectField label="Class" value={values.class} onChange={(e) => set({ class: e.target.value })}
                placeholder="Any class" className="md:w-32"
                options={Object.entries(MOVEMENT_CLASSES).map(([k, v]) => ({ value: k, label: v.label }))} />
              <SelectField label="Fits a vehicle made by" value={values.make} onChange={(e) => set({ make: e.target.value })}
                placeholder="Any make" className="md:w-40"
                options={(filters?.makes ?? []).map((m) => ({ value: m.value, label: m.label }))} />
              {any && <Button size="sm" variant="ghost" onClick={clear}>Clear filters</Button>}
            </div>

            <DataTable
              caption="Parts"
              columns={columns}
              rows={data?.rows}
              rowKey={(r) => r.partNo}
              rowHref={(r) => `?${new URLSearchParams({ ...values, partNo: r.partNo }).toString()}`}
              loading={loading}
              refreshing={refreshing}
              error={error}
              onRetry={() => void refresh()}
              total={data?.total}
              pageSize={25}
              empty={{ title: "No part matches", description: "Try a shorter search, or clear the filters." }}
            />
          </>
        )}
      </Tabs>

      <PartDrawer partNo={values.partNo} onClose={() => set({ partNo: "" })} />
      <ApplyClasses open={applying} onClose={() => setApplying(false)} />
    </PageShell>
  );
}

function ApplyClasses({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [onlyBlank, setOnlyBlank] = React.useState(false);
  const { data } = useSx<{ rows: Array<{ partNo: string; name: string; from: string | null; to: string }>; total: number }>(
    open ? "parts/classes/preview" : null, { onlyBlank },
  );
  return (
    <ConfirmDialog
      open={open} onClose={onClose}
      title="Use the suggested classes"
      confirmLabel={`Change ${formatNumber(data?.total ?? 0)} parts`}
      message={
        <>
          <p>
            {formatNumber(data?.total ?? 0)} parts have a suggested class that differs from
            the one on their record. This is a preview; nothing has changed yet.
          </p>
          <label className="mt-3 flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={onlyBlank} onChange={(e) => setOnlyBlank(e.target.checked)} className="sx-focus" />
            Only parts with no class at all
          </label>
          <ul className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-line text-[12px]">
            {(data?.rows ?? []).slice(0, 40).map((r) => (
              <li key={r.partNo} className="flex items-center justify-between gap-2 border-b border-line px-2 py-1 last:border-0">
                <span className="truncate">{r.partNo}</span>
                <span className="shrink-0 text-muted">{r.from ?? "none"} &rarr; <span className="font-semibold text-ink">{r.to}</span></span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-muted">Every change is recorded in the activity log.</p>
        </>
      }
      onConfirm={async () => {
        try {
          const out = await sxSend<{ message: string }>("POST", "parts/classes/apply", { onlyBlank });
          toast.success(out.message);
          mutateSx("parts");
        } catch (e) { toast.error(errorMessage(e)); throw e; }
      }}
    />
  );
}

function PartDrawer({ partNo, onClose }: { partNo: string; onClose: () => void }) {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    part: Record<string, unknown>;
    chain: { parts: Array<{ partNo: string; name: string; status: string; current: boolean }>; looped: boolean; loopAt: string | null };
    leadTimes: Array<{ mode: string; productionDays: number | null; transitDays: number | null; source: string }>;
    demand: Array<{ month: string; units: number | null; hits: number | null }>;
    stock: Array<{ locationCode: string; locationName: string; kind: string; onHand: number | null; onOrder: number; minShelf: number | null; tracked: boolean }>;
    fitment: Array<{ make: string; model: string; variant: string | null; yearFrom: number; yearTo: number; engineCode: string; parcCount: number | null }>;
    prices: Array<{ tier: string | null; tradePrice: number | null; net: number | null; marginPct: number | null }>;
    orders: Array<{ ref: string; stage: string; mode: string; orderedOn: string | null; eta: string | null; qty: number; receivedQty: number; link: { href: string } }>;
    returns: Array<{ kind: string; units: number }>;
    claims: Array<{ ref: string; raisedOn: string; closedOn: string | null; status: string; creditExpected: number | null; creditReceived: number | null }>;
    asOf: string;
  }>(partNo ? "parts/one" : null, { partNo });

  const p = data?.part;
  return (
    <Drawer open={Boolean(partNo)} onClose={onClose} wide
      title={p ? `${p.partNo}` : partNo}
      description={p ? String(p.name) : undefined}>
      {loading && <Skeleton className="h-96" />}
      {data && p && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            <StatusPill kind="supersession" status={String(p.status)} help />
            <span className="sx-chip bg-cream text-muted">{String(p.group)}</span>
            {p.brand ? <span className="sx-chip bg-cream text-muted">{String(p.brand)}</span> : null}
            {p.isReman === true ? <span className="sx-chip bg-info-soft text-info-ink">Rebuilt — carries a core charge</span> : null}
            {p.hazmat === true ? <span className="sx-chip bg-warn-soft text-warn-ink">Hazardous</span> : null}
          </div>

          {data.chain.parts.length > 1 && (
            <Card title="Supersession chain" subtitle="The last one is what to sell today">
              {data.chain.looped && (
                <p className="mb-2 rounded-lg bg-bad-soft px-3 py-2 text-[12px] text-bad-ink">
                  This chain loops back at {data.chain.loopAt}. Its figures are not pooled until that is fixed.
                </p>
              )}
              <ol className="flex flex-wrap items-center gap-1.5 text-[13px]">
                {data.chain.parts.map((c, i) => (
                  <li key={c.partNo} className="flex items-center gap-1.5">
                    {i > 0 && <span aria-hidden="true" className="text-muted">&rarr;</span>}
                    <Link href={`?partNo=${encodeURIComponent(c.partNo)}`}
                      className={cx("sx-focus rounded hover:underline", c.current ? "font-bold" : "text-brand-deep")}>
                      {c.partNo}
                    </Link>
                    <StatusPill kind="supersession" status={c.status} />
                  </li>
                ))}
              </ol>
            </Card>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Details">
              <KeyValueList>
                <KeyValueRow label="Barcode" mono>{String(p.barcode ?? "Not set")}</KeyValueRow>
                <KeyValueRow label="OEM references" mono>{(p.oemRefs as string[] ?? []).join(", ") || "—"}</KeyValueRow>
                <KeyValueRow label="Unit">{String(p.unit)}</KeyValueRow>
                <KeyValueRow label="Pack">{String(p.packInner ?? "—")} inner / {String(p.packOuter ?? "—")} outer</KeyValueRow>
                <KeyValueRow label="Weight" mono>{p.weightKg === null ? "Not set" : `${p.weightKg} kg`}</KeyValueRow>
                <KeyValueRow label="Production time" mono>{p.productionDays === null ? "Uses its group's" : `${p.productionDays} days`}</KeyValueRow>
                <KeyValueRow label="Movement class">
                  {String(p.movementClass ?? "Not set")}
                  {Boolean(p.suggestedClass) && p.suggestedClass !== p.movementClass && (
                    <span className="ml-1 text-[12px] text-muted">(suggested: {String(p.suggestedClass)})</span>
                  )}
                </KeyValueRow>
                <KeyValueRow label="Supplier">{String(p.supplierCode ?? "Not set")}</KeyValueRow>
              </KeyValueList>
            </Card>

            <Card title="Lead time by mode" subtitle="And where each number came from">
              <KeyValueList>
                {data.leadTimes.map((l) => (
                  <KeyValueRow key={l.mode} label={l.mode.toUpperCase()} mono
                    help={<span className="text-[11px]">From {l.source}.</span>}>
                    {l.productionDays === null || l.transitDays === null
                      ? <span className="text-muted">Cannot be told</span>
                      : `${l.productionDays + l.transitDays} days`}
                  </KeyValueRow>
                ))}
              </KeyValueList>
            </Card>

            <Card title="Prices by customer tier"
              subtitle={can("cost.view") ? "Margin is shown because you have access to costs" : "Margin needs access to costs"}>
              <DataTable caption="Prices by tier" className="border-0 shadow-none"
                columns={[
                  { key: "tier", header: "Tier", priority: 0, render: (r) => r.tier ?? "—" },
                  { key: "tradePrice", header: "Trade", priority: 1, numeric: true, render: (r) => <Money value={r.tradePrice} currency={currency} /> },
                  { key: "net", header: "Net", priority: 2, numeric: true, render: (r) => <Money value={r.net} currency={currency} /> },
                  ...(can("cost.view") ? [{
                    key: "marginPct", header: "Margin", priority: 3, numeric: true,
                    render: (r: { marginPct: number | null }) => <Pct value={r.marginPct} alreadyPercent decimals={1} />,
                  }] : []),
                ] as Array<Column<{ tier: string | null; tradePrice: number | null; net: number | null; marginPct: number | null }>>}
                rows={data.prices} rowKey={(r) => String(r.tier)} pageSize={5}
                empty={{ title: "No tier discount reaches this part" }} />
            </Card>

            <Card title="Stock everywhere" padding="none">
              <DataTable caption="Stock everywhere" className="border-0 shadow-none"
                columns={[
                  { key: "locationName", header: "Location", priority: 0, render: (r) => r.locationName },
                  { key: "onHand", header: "On hand", priority: 1, numeric: true,
                    render: (r) => r.tracked ? <Units value={r.onHand} /> : <span className="text-muted">Not tracked</span> },
                  { key: "onOrder", header: "On order", priority: 2, numeric: true, render: (r) => <Units value={r.onOrder} /> },
                  { key: "minShelf", header: "Minimum", priority: 3, numeric: true,
                    render: (r) => r.minShelf === null ? <span className="text-muted">—</span> : formatNumber(r.minShelf) },
                ]}
                rows={data.stock} rowKey={(r) => r.locationCode} pageSize={8}
                empty={{ title: "Nowhere holds this part" }} />
            </Card>
          </div>

          <ChartCard title="Demand over 24 months" subtitle="Units and separate demands"
            asOf={data.asOf} source="erp" height={220}
            legend={[{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }]}
            legendKind="swatch"
            summary={chartSummary(data.demand, "month", [{ key: "units", label: "Units" }], { noun: "Demand" })}
            table={tableFromSeries(data.demand, "month",
              [{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }],
              { xHeader: "Month", xFormat: (m) => formatMonth(m) })}
            empty={data.demand.every((d) => d.units === null) ? { title: "No demand on record", description: "Nothing has sold anywhere over the window." } : undefined}>
            <SxBarChart data={data.demand as unknown as Array<Record<string, unknown>>}
              xKey="month" xFormat={(m) => formatMonth(m)} height={220}
              series={[{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }]} />
          </ChartCard>

          <Card title={`Fits ${formatNumber(data.fitment.length)} vehicles`} padding="none">
            {data.fitment.length === 0 ? (
              <EmptyState title="No vehicle is listed as taking this part"
                description="Nobody can find it by vehicle, so it will be asked for and turned away. Import fitment on the Data Centre."
                compact />
            ) : (
              <DataTable caption="Vehicles this part fits" className="border-0 shadow-none"
                columns={[
                  { key: "make", header: "Make", priority: 0, render: (r) => r.make },
                  { key: "model", header: "Model", priority: 1, render: (r) => `${r.model}${r.variant ? ` ${r.variant}` : ""}` },
                  { key: "years", header: "Years", priority: 2, render: (r) => `${r.yearFrom}–${r.yearTo}` },
                  { key: "engineCode", header: "Engine", priority: 3, render: (r) => r.engineCode },
                  { key: "parcCount", header: "On the road", priority: 4, numeric: true, render: (r) => <Units value={r.parcCount} compact /> },
                ]}
                rows={data.fitment} rowKey={(r) => `${r.make}-${r.model}-${r.yearFrom}-${r.engineCode}`} pageSize={10} />
            )}
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Open orders" padding="none">
              <DataTable caption="Open orders for this part" className="border-0 shadow-none"
                columns={[
                  { key: "ref", header: "Order", priority: 0, render: (r) => r.ref },
                  { key: "stage", header: "Stage", priority: 1, render: (r) => <StatusPill kind="shipment" status={r.stage} /> },
                  { key: "eta", header: "Due", priority: 2, render: (r) => r.eta ?? <span className="text-muted">Cannot be told</span> },
                  { key: "qty", header: "Outstanding", priority: 3, numeric: true, render: (r) => <Units value={r.qty - r.receivedQty} /> },
                ]}
                rows={data.orders} rowKey={(r) => r.ref} rowHref={(r) => r.link.href} pageSize={6}
                empty={{ title: "Nothing on order" }} />
            </Card>

            <Card title="Returns and warranty">
              {data.returns.length === 0 && data.claims.length === 0 ? (
                <EmptyState title="Nothing has come back" description="No return or warranty claim on record for this part." compact />
              ) : (
                <>
                  <KeyValueList>
                    {data.returns.map((r) => (
                      <KeyValueRow key={r.kind} label={r.kind === "warranty" ? "Warranty returns" : r.kind === "core" ? "Cores returned" : "Wrong-part returns"} mono>
                        <Units value={r.units} />
                      </KeyValueRow>
                    ))}
                  </KeyValueList>
                  {data.claims.length > 0 && (
                    <ul className="mt-3 flex flex-col gap-1.5 text-[12px]">
                      {data.claims.map((c) => (
                        <li key={c.ref} className="flex items-center justify-between gap-2">
                          <span>{c.ref} · raised {c.raisedOn}</span>
                          <StatusPill kind="claim" status={c.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </Card>
          </div>
        </div>
      )}
    </Drawer>
  );
}

