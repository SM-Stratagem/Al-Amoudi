"use client";
import * as React from "react";
import { use } from "react";
import Link from "next/link";
import { ArrowRight, Pencil } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Modal, Money, Num, Pct, RequirePermission, Skeleton, Stat, StatusPill, SxBarChart,
  Tabs, Units, chartSummary, cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort, formatDateTime, formatMonth, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";
import { MOVEMENT_CLASSES } from "@/lib/sx/constants";

/** What a line in the ledger actually was, in the words a storeman uses. */
const MOVEMENT_KINDS: Record<string, string> = {
  receipt: "Came in", issue: "Issued", sale: "Sold", return: "Came back",
  transfer: "Moved", adjust: "Counted", core: "Core",
};

const PRICE_FIELDS: Record<string, string> = {
  list_price: "List price", trade_price: "Trade price", cost: "Cost", core_charge: "Core charge",
};

interface PartDetail {
  part: {
    partNo: string; name: string; group: string; subGroup: string | null;
    brand: string | null; oemRefs: string[]; barcode: string | null; unit: string;
    packInner: number | null; packOuter: number | null;
    weightKg: number | null; volumeM3: number | null; hazmat: boolean;
    supplierCode: string | null;
    listPrice: number | null; tradePrice: number | null; cost?: number | null;
    coreCharge: number | null; isReman: boolean;
    status: string; supersededBy: string | null;
    movementClass: string | null; suggestedClass: string | null;
    launchedOn: string | null; obsoletedOn: string | null; productionDays: number | null;
  };
  chain: { parts: Array<{ partNo: string; name: string; status: string; current: boolean }>; looped: boolean; loopAt: string | null };
  leadTimes: Array<{ mode: string; productionDays: number | null; transitDays: number | null; source: string }>;
  demand: Array<{ month: string; units: number | null; hits: number | null }>;
  stock: Array<{ locationCode: string; locationName: string; kind: string; region: string | null; onHand: number | null; onOrder: number; minShelf: number | null; tracked: boolean }>;
  fitment: Array<{ make: string; model: string; variant: string | null; yearFrom: number; yearTo: number; engineCode: string; parcCount: number | null }>;
  prices: Array<{ tier: string | null; tradePrice: number | null; net: number | null; marginPct?: number | null }>;
  orders: Array<{ ref: string; stage: string; mode: string; orderedOn: string | null; eta: string | null; qty: number; receivedQty: number; link: { href: string } }>;
  returns: Array<{ kind: string; units: number }>;
  movements: Array<{ id: number; date: string; kind: string; qty: number; locationCode: string; locationName: string; customerCode: string | null; ref: string | null; source: string }>;
  priceHistory: Array<{ at: number; field: string; from: number | null; to: number | null; byName: string | null }>;
  priceHistoryNote: string | null;
  scopedTo: number | null;
  /** Null when no shelf carries this part: no feed has dated it. */
  asOf: string | null;
}

/* Al Amoudi's catalogue holds part numbers with slashes, commas, spaces and
   trailing dots in them. A stray "%" would make decodeURIComponent throw and
   take the whole page down, so the raw segment is the fallback. */
function decodePartNo(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export default function PartDetailPage({ params }: { params: Promise<{ partNo: string }> }) {
  const { partNo } = use(params);
  return <RequirePermission perm="stock.view"><Inner partNo={decodePartNo(partNo)} /></RequirePermission>;
}

function Inner({ partNo }: { partNo: string }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<PartDetail>("parts/one", { partNo });
  const [editing, setEditing] = React.useState(false);

  if (error) {
    return (
      <PageShell title={partNo} section="Parts" explain="One part, in full.">
        <Card><EmptyState title="We could not open that part" description={error.message} /></Card>
      </PageShell>
    );
  }

  const p = data?.part;
  /* Only a location that actually reported a balance is added up. A tracked
     location whose balance is missing is left out, never counted as empty. */
  const reported = (data?.stock ?? []).filter((s) => s.tracked && s.onHand !== null);
  const onHand = reported.length === 0 ? null : reported.reduce((a, s) => a + (s.onHand ?? 0), 0);
  const silent = (data?.stock ?? []).length - reported.length;
  const onOrder = (data?.stock ?? []).reduce((a, s) => a + s.onOrder, 0);
  const recent = (data?.demand ?? []).slice(-3);
  const recentKnown = recent.filter((d) => d.units !== null);
  const recentUnits = recentKnown.length === 0 ? null : recentKnown.reduce((a, d) => a + (d.units ?? 0), 0);
  const noDemand = Boolean(data) && (data?.demand ?? []).every((d) => d.units === null);

  return (
    <PageShell
      title={p?.partNo ?? partNo}
      breadcrumbs={[{ label: "Parts", href: sxHref.parts() }, { label: p?.partNo ?? partNo }]}
      subtitle={p ? [p.name, p.group, p.brand].filter(Boolean).join(" · ") : undefined}
      explain={
        <>
          Everything on record for one part number. <strong>Demand</strong> is counted as
          separate times it was asked for as well as units, because one fleet order of 500
          filters is one demand, not five hundred. Figures cover the locations you may see;
          a figure nobody has sent us reads as &ldquo;needs data&rdquo;, never as nothing sold.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      actions={can("data.manage") && p
        ? <Button size="sm" icon={Pencil} onClick={() => setEditing(true)}>Edit the part</Button>
        : undefined}
      filters={partNo}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {data && p && p.status === "superseded" && p.supersededBy && (
        <Card className="mb-4 border-warn-line bg-warn-soft">
          <p className="text-[13px] text-warn-ink">
            <strong>{p.partNo} has been replaced.</strong> Sell{" "}
            <Link href={sxHref.part(p.supersededBy)} className="sx-focus rounded font-semibold underline">
              {p.supersededBy}
            </Link>{" "}
            instead. This number is kept so a counter hand typing the old code still lands on
            the right part, and its demand is pooled along the chain when the plan is worked out.
          </p>
        </Card>
      )}

      {data && p && (
        <Tabs ariaLabel="Part views" tabs={[
          { key: "figures", label: "Figures" },
          { key: "part", label: "The part" },
        ]}>
          {(tab) => tab === "part" ? (
            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="Identity">
                <KeyValueList>
                  <KeyValueRow label="Part number" mono>{p.partNo}</KeyValueRow>
                  <KeyValueRow label="Name">{p.name}</KeyValueRow>
                  <KeyValueRow label="Group">{p.group}{p.subGroup ? ` · ${p.subGroup}` : ""}</KeyValueRow>
                  <KeyValueRow label="Brand">{p.brand ?? <span className="text-muted">Not set</span>}</KeyValueRow>
                  <KeyValueRow label="Status"><StatusPill kind="supersession" status={p.status} help /></KeyValueRow>
                  <KeyValueRow label="Movement class"
                    help={<span className="text-[11px] font-normal">counted by demand hits, not by value</span>}>
                    {p.movementClass
                      ? MOVEMENT_CLASSES[p.movementClass]?.label ?? p.movementClass
                      : <span className="text-muted">Nobody has typed one</span>}
                    {p.suggestedClass && p.suggestedClass !== p.movementClass && (
                      <span className="ml-1 text-[12px] text-muted">(the demand suggests {p.suggestedClass})</span>
                    )}
                  </KeyValueRow>
                  <KeyValueRow label="Supplier">
                    {p.supplierCode
                      ? <Link href={sxHref.suppliers({ code: p.supplierCode })} className="sx-focus rounded hover:underline">{p.supplierCode}</Link>
                      : <span className="text-bad-ink">Not set — it cannot reach a reorder sheet without one</span>}
                  </KeyValueRow>
                  <KeyValueRow label="Barcode" mono>{p.barcode ?? <span className="text-muted">Not set</span>}</KeyValueRow>
                  <KeyValueRow label="OEM references" mono>
                    {p.oemRefs.length > 0 ? p.oemRefs.join(", ") : <span className="text-muted">None on record</span>}
                  </KeyValueRow>
                  <KeyValueRow label="Unit">{p.unit}</KeyValueRow>
                  <KeyValueRow label="Pack">
                    {p.packInner === null && p.packOuter === null
                      ? <span className="text-muted">Not set</span>
                      : `${p.packInner ?? "—"} inner / ${p.packOuter ?? "—"} outer`}
                  </KeyValueRow>
                  <KeyValueRow label="Weight" mono>{p.weightKg === null ? <span className="text-muted">Not set</span> : `${p.weightKg} kg`}</KeyValueRow>
                  <KeyValueRow label="Handling">
                    {[p.isReman ? "Rebuilt — carries a core charge" : null, p.hazmat ? "Hazardous" : null]
                      .filter(Boolean).join(" · ") || "Nothing special"}
                  </KeyValueRow>
                  <KeyValueRow label="Launched">{p.launchedOn ? formatDateShort(p.launchedOn) : <span className="text-muted">Not recorded</span>}</KeyValueRow>
                  <KeyValueRow label="Made obsolete">
                    {p.obsoletedOn ? formatDateShort(p.obsoletedOn) : <span className="text-muted">Never marked obsolete</span>}
                  </KeyValueRow>
                </KeyValueList>
              </Card>

              <Card title="The supersession chain"
                subtitle={data.chain.parts.length > 1 ? "Oldest first; the last one is what to sell today" : undefined}>
                {data.chain.parts.length <= 1 ? (
                  <EmptyState title="Nothing has replaced it, and it replaced nothing"
                    description="This part stands on its own in the catalogue." compact />
                ) : (
                  <>
                    {data.chain.looped && (
                      <p className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-[12px] text-bad-ink">
                        This chain loops back at {data.chain.loopAt}, so one of the links is wrong.
                        Its figures are not pooled until somebody fixes the chain.
                      </p>
                    )}
                    <ol className="flex flex-wrap items-center gap-1.5 text-[13px]">
                      {data.chain.parts.map((c, i) => (
                        <li key={c.partNo} className="flex items-center gap-1.5">
                          {i > 0 && <ArrowRight size={14} aria-hidden="true" className="text-muted" />}
                          {c.current ? (
                            <span className="font-bold">{c.partNo}</span>
                          ) : (
                            <Link href={sxHref.part(c.partNo)} className="sx-focus rounded text-brand-deep hover:underline">
                              {c.partNo}
                            </Link>
                          )}
                          <StatusPill kind="supersession" status={c.status} />
                        </li>
                      ))}
                    </ol>
                    <p className="mt-3 text-[12px] text-muted">
                      Demand is added along the whole chain when the reorder plan is worked out:
                      an old number stopped selling because the new one replaced it, not because
                      nobody wants the part.
                    </p>
                  </>
                )}
              </Card>

              <Card title="Lead time by mode" subtitle="And where each number came from">
                <KeyValueList>
                  {data.leadTimes.map((l) => (
                    <KeyValueRow key={l.mode} label={l.mode.toUpperCase()} mono
                      help={<span className="text-[11px]">From {l.source}.</span>}>
                      {l.productionDays === null || l.transitDays === null
                        ? <span className="text-muted">
                            Cannot be told — neither the supplier, this part nor its group carries one,
                            so the plan has no lead time to order against
                          </span>
                        : `${l.productionDays + l.transitDays} days`}
                    </KeyValueRow>
                  ))}
                </KeyValueList>
              </Card>

              <Card title="What it is priced at">
                <KeyValueList>
                  <KeyValueRow label="List price" mono>
                    {p.listPrice === null ? <span className="text-muted">No list price on record</span> : <Money value={p.listPrice} currency={currency} />}
                  </KeyValueRow>
                  <KeyValueRow label="Trade price" mono>
                    {p.tradePrice === null ? <span className="text-muted">No trade price on record</span> : <Money value={p.tradePrice} currency={currency} />}
                  </KeyValueRow>
                  {can("cost.view") && (
                    <KeyValueRow label="Landed cost" mono
                      help={<span className="text-[11px] font-normal">purchase price plus freight and duty</span>}>
                      {p.cost === null || p.cost === undefined
                        ? <span className="text-bad-ink">No cost on record, so no margin and no stock value can be worked out for this part</span>
                        : <Money value={p.cost} currency={currency} />}
                    </KeyValueRow>
                  )}
                  <KeyValueRow label="Core charge" mono>
                    {!p.isReman ? <span className="text-muted">Not a rebuilt part</span>
                      : p.coreCharge === null ? <span className="text-bad-ink">Missing — the old unit will never be chased</span>
                        : <Money value={p.coreCharge} currency={currency} />}
                  </KeyValueRow>
                </KeyValueList>
              </Card>

              <Card title="Prices by customer tier"
                subtitle={can("cost.view") ? "Margin is shown because you have access to costs" : "Margin needs access to costs"}
                padding="none">
                <DataTable caption="Prices by tier" className="border-0 shadow-none"
                  columns={[
                    { key: "tier", header: "Tier", priority: 0, render: (r) => r.tier ?? "—" },
                    { key: "tradePrice", header: "Trade", priority: 1, numeric: true, render: (r) => <Money value={r.tradePrice} currency={currency} /> },
                    { key: "net", header: "Net", priority: 2, numeric: true, render: (r) => <Money value={r.net} currency={currency} /> },
                    ...(can("cost.view") ? [{
                      key: "marginPct", header: "Margin", priority: 3, numeric: true,
                      render: (r: { marginPct?: number | null }) => <Pct value={r.marginPct ?? null} alreadyPercent decimals={1} />,
                    }] : []),
                  ] as Array<Column<PartDetail["prices"][number]>>}
                  rows={data.prices} rowKey={(r) => String(r.tier)} pageSize={6}
                  empty={{ title: "No tier discount reaches this part", description: "Every tier pays the trade price." }} />
              </Card>

              <Card title="Price changes" subtitle="Only changes typed into this system" padding="none">
                {data.priceHistory.length === 0 ? (
                  <div className="p-4">
                    <EmptyState title="No price change on record"
                      description={data.priceHistoryNote ?? undefined} compact />
                  </div>
                ) : (
                  <>
                    <DataTable caption="Price changes for this part" className="border-0 shadow-none"
                      columns={[
                        { key: "at", header: "When", priority: 0, render: (r) => formatDateTime(r.at) },
                        { key: "field", header: "Figure", priority: 1, render: (r) => PRICE_FIELDS[r.field] ?? r.field },
                        { key: "from", header: "Was", priority: 2, numeric: true, render: (r) => <Money value={r.from} currency={currency} /> },
                        { key: "to", header: "Now", priority: 3, numeric: true, render: (r) => <Money value={r.to} currency={currency} /> },
                        { key: "byName", header: "By", render: (r) => r.byName ?? <span className="text-muted">Not recorded</span> },
                      ] as Array<Column<PartDetail["priceHistory"][number]>>}
                      rows={data.priceHistory} rowKey={(r) => `${r.at}-${r.field}`} pageSize={10} />
                    {data.priceHistoryNote && (
                      <p className="border-t border-line px-4 py-2 text-[12px] text-muted">{data.priceHistoryNote}</p>
                    )}
                  </>
                )}
              </Card>

              <Card padding="none" className="xl:col-span-2"
                title={data.fitment.length === 0 ? "Vehicle fitment" : `Fits ${formatNumber(data.fitment.length)} vehicles`}>
                {data.fitment.length === 0 ? (
                  <div className="p-4">
                    <EmptyState title="No vehicle is listed as taking this part"
                      description="Nobody can find it by vehicle, so it will be asked for at the counter and turned away. Import fitment on the Data Centre."
                      compact />
                  </div>
                ) : (
                  <DataTable caption="Vehicles this part fits" className="border-0 shadow-none"
                    columns={[
                      { key: "make", header: "Make", priority: 0, render: (r) => r.make },
                      { key: "model", header: "Model", priority: 1, render: (r) => `${r.model}${r.variant ? ` ${r.variant}` : ""}` },
                      { key: "years", header: "Years", priority: 2, render: (r) => `${r.yearFrom}–${r.yearTo}` },
                      { key: "engineCode", header: "Engine", priority: 3, render: (r) => r.engineCode },
                      { key: "parcCount", header: "On the road", priority: 4, numeric: true, render: (r) => <Units value={r.parcCount} compact /> },
                    ]}
                    rows={data.fitment} rowKey={(r) => `${r.make}-${r.model}-${r.yearFrom}-${r.engineCode}`} pageSize={15} />
                )}
              </Card>
            </div>
          ) : (
            <div className="grid gap-4 xl:grid-cols-2">
              <div className="grid gap-3 sm:grid-cols-2 xl:col-span-2 xl:grid-cols-4">
                <Stat label="On hand" hero value={onHand === null ? null : <Units value={onHand} />}
                  reason={onHand === null
                    ? data.stock.length === 0
                      ? data.scopedTo === null
                        ? "No location carries this part."
                        : "No location you may see carries this part. Another company in the group may well stock it."
                      : data.stock.every((s) => !s.tracked)
                        ? "Every location that carries it is one we do not count — none of them reports a balance to us at all."
                        : "Every location that carries it has gone silent on its balance."
                    : undefined}
                  help={silent > 0
                    ? `Added across ${reported.length} locations that reported. ${silent} more carry this part and have not sent a balance, so they are left out rather than counted as empty.`
                    : "Added across every location you may see. A location that does not report a balance is left out rather than counted as empty."} />
                <Stat label="On order"
                  value={data.stock.length === 0 ? null : <Units value={onOrder} />}
                  reason={data.stock.length === 0
                    ? "No location you may see holds a line for this part, so nobody has told us what is incoming."
                    : undefined}
                  help="What the ERP says is already coming to the locations you may see. A nought here means nothing is incoming, not that nobody has told us." />
                <Stat label="Units sold, last 3 months" value={recentUnits === null ? null : <Units value={recentUnits} />}
                  reason={recentUnits === null ? "No month in the last three has been reported." : undefined} />
                <Stat label="Vehicles it fits" value={data.fitment.length === 0 ? null : <Num value={data.fitment.length} />}
                  reason={data.fitment.length === 0 ? "No fitment on record, so nobody can find it by vehicle." : undefined}
                  status={data.fitment.length === 0 ? "warn" : undefined}
                  href={data.fitment.length > 0 ? sxHref.fitment({ partNo: p.partNo }) : undefined} />
              </div>

              <ChartCard title="Demand over 24 months" subtitle="Units and the separate times it was asked for"
                asOf={data.asOf} source="erp" className="xl:col-span-2" height={240}
                legend={[{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }]}
                legendKind="swatch"
                summary={chartSummary(data.demand, "month", [{ key: "units", label: "Units" }], { noun: "Demand" })}
                table={tableFromSeries(data.demand, "month",
                  [{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }],
                  { xHeader: "Month", xFormat: (m) => formatMonth(m) })}
                empty={noDemand ? {
                  title: "No demand has been recorded",
                  description: "Nothing has sold anywhere you can see over the whole window. That is a silence in the feed, not a month of zero sales — plan it as unknown demand, not as a dead part.",
                } : undefined}>
                <SxBarChart data={data.demand as unknown as Array<Record<string, unknown>>}
                  xKey="month" xFormat={(m) => formatMonth(m)} height={240}
                  series={[{ key: "units", label: "Units" }, { key: "hits", label: "Separate demands" }]} />
              </ChartCard>

              <Card title="Stock, location by location"
                subtitle={data.scopedTo === null ? "Every location" : "Only the locations you may see"}
                padding="none" className="xl:col-span-2">
                <DataTable caption="Stock by location" className="border-0 shadow-none"
                  columns={[
                    { key: "locationName", header: "Location", priority: 0,
                      render: (r) => <Link href={sxHref.locations({ code: r.locationCode })} className="sx-focus rounded hover:underline">{r.locationName}</Link> },
                    { key: "region", header: "Region", priority: 5, render: (r) => r.region ?? "—" },
                    { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true,
                      sortValue: (r) => r.onHand,
                      render: (r) => r.tracked
                        ? <Units value={r.onHand} />
                        : <span className="text-muted" title="This location does not report a balance to us.">Not tracked</span> },
                    { key: "onOrder", header: "On order", priority: 2, numeric: true, render: (r) => <Units value={r.onOrder} /> },
                    { key: "minShelf", header: "Minimum", priority: 3, numeric: true,
                      render: (r) => r.minShelf === null
                        ? <span className="text-muted" title="No minimum shelf rule reaches this part here.">Not set</span>
                        : formatNumber(r.minShelf) },
                    { key: "gap", header: "Against the minimum", priority: 4, numeric: true,
                      render: (r) => r.minShelf === null || r.onHand === null || !r.tracked
                        ? <span className="text-muted" title="It needs both a minimum shelf rule and a reported balance.">Cannot be told</span>
                        : <span className={cx(r.onHand < r.minShelf && "font-semibold text-bad-ink")}>
                            {r.onHand < r.minShelf ? `${formatNumber(r.minShelf - r.onHand)} short` : "At or above"}
                          </span> },
                  ] as Array<Column<PartDetail["stock"][number]>>}
                  rows={data.stock} rowKey={(r) => r.locationCode} pageSize={12}
                  empty={{ title: "Nowhere carries this part", description: "No location holds a stock line for it, so there is nothing to count." }} />
              </Card>

              <Card title="Open orders" padding="none">
                <DataTable caption="Open orders for this part" className="border-0 shadow-none"
                  columns={[
                    { key: "ref", header: "Order", priority: 0, render: (r) => r.ref },
                    { key: "stage", header: "Stage", priority: 1, render: (r) => <StatusPill kind="shipment" status={r.stage} /> },
                    { key: "eta", header: "Due", priority: 2, render: (r) => r.eta ? formatDateShort(r.eta) : <span className="text-muted">No date given</span> },
                    { key: "qty", header: "Outstanding", priority: 3, numeric: true, render: (r) => <Units value={r.qty - r.receivedQty} /> },
                  ] as Array<Column<PartDetail["orders"][number]>>}
                  rows={data.orders} rowKey={(r) => r.ref} rowHref={(r) => r.link.href} pageSize={8}
                  empty={{ title: "Nothing is on order", description: "No purchase order carries this part today." }} />
              </Card>

              <Card title="What has come back">
                {data.returns.length === 0 ? (
                  <EmptyState title="Nothing has come back"
                    description="No return and no core has been booked against this part." compact />
                ) : (
                  <KeyValueList>
                    {data.returns.map((r) => (
                      <KeyValueRow key={r.kind} label={r.kind === "core" ? "Cores returned" : "Returned as the wrong part"} mono>
                        <Units value={r.units} />
                      </KeyValueRow>
                    ))}
                  </KeyValueList>
                )}
              </Card>

              <Card title="The last 25 movements" subtitle="Straight off the ledger" padding="none" className="xl:col-span-2">
                <DataTable caption="Recent movements for this part" className="border-0 shadow-none"
                  columns={[
                    { key: "date", header: "Date", priority: 0, sortable: true, sortValue: (r) => r.date, render: (r) => formatDateShort(r.date) },
                    { key: "kind", header: "What happened", priority: 1, render: (r) => MOVEMENT_KINDS[r.kind] ?? r.kind },
                    { key: "qty", header: "Quantity", priority: 2, numeric: true, render: (r) => <Num value={r.qty} /> },
                    { key: "locationName", header: "Where", priority: 3, render: (r) => r.locationName },
                    { key: "customerCode", header: "Customer", priority: 4,
                      render: (r) => r.customerCode
                        ? <Link href={sxHref.customers({ code: r.customerCode })} className="sx-focus rounded hover:underline">{r.customerCode}</Link>
                        : <span className="text-muted" title="Either no customer was on the line, or the account is outside what you may see.">—</span> },
                    { key: "ref", header: "Reference", render: (r) => r.ref ?? <span className="text-muted">None</span> },
                  ] as Array<Column<PartDetail["movements"][number]>>}
                  rows={data.movements} rowKey={(r) => String(r.id)} pageSize={12}
                  empty={{
                    title: "Nothing has moved",
                    description: "No receipt, sale or adjustment has been booked against this part at any location you may see.",
                  }} />
              </Card>
            </div>
          )}
        </Tabs>
      )}

      {p && <EditPart open={editing} onClose={() => setEditing(false)} part={p} onDone={refresh} />}
    </PageShell>
  );
}

/** The one write this page makes. It goes through PUT parts/one, which
 *  refuses a cost change for anybody without cost.view on the server. */
function EditPart({ open, onClose, part, onDone }: {
  open: boolean; onClose: () => void; part: PartDetail["part"]; onDone: () => Promise<void>;
}) {
  const { can } = useAccess();
  const [form, setForm] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  /* Start from what is on record each time the modal opens. */
  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setForm({
      name: part.name,
      barcode: part.barcode ?? "",
      supplierCode: part.supplierCode ?? "",
      movementClass: part.movementClass ?? "",
      listPrice: part.listPrice === null ? "" : String(part.listPrice),
      tradePrice: part.tradePrice === null ? "" : String(part.tradePrice),
      cost: part.cost === null || part.cost === undefined ? "" : String(part.cost),
      coreCharge: part.coreCharge === null ? "" : String(part.coreCharge),
      productionDays: part.productionDays === null ? "" : String(part.productionDays),
      status: part.status,
      supersededBy: part.supersededBy ?? "",
    });
  }, [open, part]);

  const field = (key: string, label: string, help?: string, type: "text" | "number" = "text") => (
    <label key={key}>
      <span className="mb-1 block text-[12px] font-semibold">{label}</span>
      <input type={type} value={form[key] ?? ""} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={cx("sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]",
          type === "number" && "sx-tabular")} />
      {help && <span className="mt-1 block text-[11px] text-muted">{help}</span>}
    </label>
  );

  const save = async () => {
    setBusy(true); setError(null);
    const body: Record<string, unknown> = { partNo: part.partNo };
    for (const [k, v] of Object.entries(form)) {
      if (!can("cost.view") && k === "cost") continue;
      body[k] = v;
    }
    try {
      const out = await sxSend<{ message: string }>("PUT", "parts/one", body);
      toast.success(out.message);
      mutateSx("parts");
      await onDone();
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title={`Edit ${part.partNo}`}
      description="Leave a box empty to clear that figure. Every change is recorded in the activity log with your name."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Save the part</Button>
      </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {field("name", "Name")}
        {field("barcode", "Barcode")}
        {field("supplierCode", "Supplier code", "Without one it cannot reach a reorder sheet.")}
        <label>
          <span className="mb-1 block text-[12px] font-semibold">Movement class</span>
          <select value={form.movementClass ?? ""} onChange={(e) => setForm((f) => ({ ...f, movementClass: e.target.value }))}
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
            <option value="">Not set</option>
            {Object.entries(MOVEMENT_CLASSES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          {part.suggestedClass && part.suggestedClass !== part.movementClass && (
            <span className="mt-1 block text-[11px] text-muted">The demand suggests {part.suggestedClass}.</span>
          )}
        </label>
        {field("listPrice", "List price", undefined, "number")}
        {field("tradePrice", "Trade price", undefined, "number")}
        {can("cost.view") && field("cost", "Landed cost", "Purchase price plus freight and duty.", "number")}
        {field("coreCharge", "Core charge", part.isReman ? "A rebuilt part needs one, or the old unit is never chased." : "Only rebuilt parts carry one.", "number")}
        {field("productionDays", "Production days", "Leave empty to use the part group's.", "number")}
        <label>
          <span className="mb-1 block text-[12px] font-semibold">Status</span>
          <select value={form.status ?? ""} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
            <option value="current">Current</option>
            <option value="upcoming">Upcoming</option>
            <option value="superseded">Superseded</option>
            <option value="obsolete">Obsolete</option>
            <option value="nla">No longer available</option>
          </select>
        </label>
        {field("supersededBy", "Superseded by", "The part number that replaced this one.")}
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
    </Modal>
  );
}
