"use client";
import * as React from "react";
import Link from "next/link";
import { Boxes, Search } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Money, Num, Pct, RequirePermission, SearchBox, SelectField, Skeleton, Stat, StatusPill,
  SxDonut, Tabs, Units, Weeks, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

interface ShelfLine {
  partNo: string; name: string; group: string; brand: string | null;
  locationCode: string; locationName: string; locationKind: string; region: string | null;
  onHand: number | null; onOrder: number; allocated: number;
  minShelf: number | null; monthlyDemand: number | null;
  weeks: number | null; status: string; carries: boolean;
  asOf: string | null; source: string | null; tracked: boolean;
}

export default function StockPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "group", "region", "branch", "sku"]);
  return (
    <PageShell
      title="Where is my stock"
      section="Stock"
      subtitle="Every part, everywhere, worst first."
      explain={
        <>
          A part&apos;s availability is read from the balance its location reports. Where a
          location&apos;s balance is <strong>not tracked</strong> in the ERP, you will see
          &ldquo;Not known&rdquo; rather than a zero &mdash; an untracked shelf is not an empty one.
          A negative balance is always a counting error, and counts as empty.
        </>
      }
      filters={`${values.tab}|${values.q}|${values.group}`}
    >
      <Tabs
        ariaLabel="Stock views"
        tabs={[
          { key: "all", label: "All parts" },
          { key: "find", label: "Find a part" },
          { key: "overview", label: "Overview" },
          { key: "branch", label: "By branch" },
        ]}
      >
        {(tab) =>
          tab === "find" ? <FindPart sku={values.sku} onPick={(v) => set({ sku: v })} />
          : tab === "overview" ? <Overview />
          : tab === "branch" ? <ByBranch branch={values.branch} onPick={(v) => set({ branch: v })} />
          : <AllParts values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

const STATUS_ORDER = ["out", "negative", "critical", "low", "ok", "over", "unknown"];

function AllParts({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, refreshing, error, refresh } = useSx<{ rows: ShelfLine[]; total: number; asOf: string | null }>(
    "stock/search",
    { q: values.q, group: values.group, region: values.region, branch: values.branch, limit: 50 },
    { poll: 60_000 },
  );
  const { data: filters } = useSx<{ groups: Array<{ value: string; label: string; count: number }> }>("parts/filters");
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>("stock/locations");

  const regions = [...new Set((locations?.rows ?? []).map((l) => l.region).filter(Boolean))] as string[];
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");

  const columns: Array<Column<ShelfLine>> = [
    { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
      render: (r) => (
        <span className="block">
          <span className="font-medium">{r.partNo}</span>
          <span className="block truncate text-[12px] text-muted">{r.name}</span>
        </span>
      ) },
    { key: "status", header: "Availability", priority: 1, sortable: true,
      sortValue: (r) => STATUS_ORDER.indexOf(r.status),
      render: (r) => <StatusPill kind="stock" status={r.status} help /> },
    { key: "locationName", header: "Where", priority: 2, sortable: true, sortValue: (r) => r.locationName,
      render: (r) => r.locationName },
    { key: "onHand", header: "On hand", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.onHand,
      render: (r) => r.tracked
        ? <Units value={r.onHand} />
        : <span className="text-muted" title="This location's balance is not tracked in the ERP.">Not tracked</span> },
    { key: "weeks", header: "Weeks left", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.weeks,
      render: (r) => <Weeks value={r.weeks} /> },
    { key: "monthlyDemand", header: "Demand a month", priority: 5, numeric: true, sortable: true,
      sortValue: (r) => r.monthlyDemand,
      render: (r) => <Num value={r.monthlyDemand} decimals={1} /> },
    { key: "onOrder", header: "On order", priority: 6, numeric: true, render: (r) => <Units value={r.onOrder} /> },
    { key: "minShelf", header: "Minimum", numeric: true,
      render: (r) => r.minShelf === null
        ? <span className="text-muted" title="No minimum shelf stock rule reaches this part here.">&mdash;</span>
        : <span className={cx(r.onHand !== null && r.onHand < r.minShelf && "font-semibold text-bad-ink")}>
            {formatNumber(r.minShelf)}
          </span> },
  ];

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
          placeholder="Search by part number, name, barcode or OEM reference" />
        <SelectField label="Part group" value={values.group} onChange={(e) => set({ group: e.target.value })}
          placeholder="Every group" className="md:w-52"
          options={(filters?.groups ?? []).map((g) => ({ value: g.value, label: `${g.label} (${g.count})` }))} />
        <SelectField label="Region" value={values.region} onChange={(e) => set({ region: e.target.value })}
          placeholder="Every region" className="md:w-40"
          options={regions.map((r) => ({ value: r, label: r }))} />
        <SelectField label="Location" value={values.branch} onChange={(e) => set({ branch: e.target.value })}
          placeholder="Everywhere" className="md:w-52"
          options={branches.map((b) => ({ value: b.code, label: b.name }))} />
        {(values.q || values.group || values.region || values.branch) && (
          <Button size="sm" variant="ghost"
            onClick={() => set({ q: "", group: "", region: "", branch: "" })}>Clear filters</Button>
        )}
      </div>

      <DataTable
        caption="Parts and where they are"
        columns={columns}
        rows={data?.rows}
        rowKey={(r) => `${r.partNo}|${r.locationCode}`}
        rowHref={(r) => sxHref.part(r.partNo)}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        pageSize={25}
        filtered={Boolean(values.q || values.group || values.region || values.branch)}
        empty={{ title: "No stock yet", description: "Stock fills in once the balances are loaded." }}
        footer={data ? <>Showing the worst first · {formatNumber(data.total)} lines</> : undefined}
      />
    </>
  );
}

function FindPart({ sku, onPick }: { sku: string; onPick: (v: string) => void }) {
  const { currency } = useAccess();
  const { data, loading, error } = useSx<{
    part: Record<string, unknown>;
    locations: ShelfLine[];
    chain: { parts: Array<{ partNo: string; name: string; status: string; current: boolean }>; looped: boolean; loopAt: string | null; stock: Array<{ partNo: string; onHand: number }>; note: string | null };
    shipments: Array<{ ref: string; stage: string; eta: string | null; mode: string; qty: number; receivedQty: number; link: { href: string } }>;
    asOf: string | null;
  }>(sku ? "stock/part" : null, { partNo: sku });

  const [typed, setTyped] = React.useState(sku);
  React.useEffect(() => setTyped(sku), [sku]);

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onPick(typed.trim()); }}>
          <div className="relative min-w-0 flex-1">
            <Search size={15} strokeWidth={1.9} aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)}
              placeholder="Type a part number" aria-label="Part number"
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface pl-9 pr-3 text-[13px] md:min-h-[40px]" />
          </div>
          <Button type="submit" variant="primary">Find it</Button>
        </form>
      </div>

      {!sku && (
        <Card><EmptyState icon={Boxes} title="Type a part number"
          description="You will see it at every main store and branch, plus everything on its way and its supersession chain." /></Card>
      )}

      {sku && error && <Card><EmptyState title="We could not find that part"
        description={error.message} /></Card>}

      {sku && loading && <Skeleton className="h-64 rounded-xl" />}

      {data && (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card title={String(data.part.partNo)} subtitle={String(data.part.name)}
            meta={<AsOfChip asOf={data.asOf} source="erp" />}>
            <KeyValueList>
              <KeyValueRow label="Group">{String(data.part.group)}</KeyValueRow>
              <KeyValueRow label="Brand">{String(data.part.brand ?? "—")}</KeyValueRow>
              <KeyValueRow label="Status"><StatusPill kind="supersession" status={String(data.part.status)} help /></KeyValueRow>
              <KeyValueRow label="Barcode" mono>{String(data.part.barcode ?? "—")}</KeyValueRow>
              <KeyValueRow label="List price" mono><Money value={data.part.listPrice as number | null} currency={currency} /></KeyValueRow>
              <KeyValueRow label="Trade price" mono><Money value={data.part.tradePrice as number | null} currency={currency} /></KeyValueRow>
              {data.part.isReman === true ? (
                <KeyValueRow label="Core charge" mono help={<span className="text-[11px]">Refunded when the old unit comes back.</span>}>
                  <Money value={data.part.coreCharge as number | null} currency={currency} />
                </KeyValueRow>
              ) : null}
              <KeyValueRow label="Movement class">
                {String(data.part.movementClass ?? "—")}
                {Boolean(data.part.suggestedClass) && data.part.suggestedClass !== data.part.movementClass && (
                  <span className="ml-1 text-[12px] text-muted">(suggested: {String(data.part.suggestedClass)})</span>
                )}
              </KeyValueRow>
            </KeyValueList>
            <Button size="sm" href={sxHref.part(String(data.part.partNo))} className="mt-3">Open the part</Button>
          </Card>

          <Card title="Supersession chain"
            subtitle={data.chain.parts.length > 1 ? "Walk along it to find what to sell today" : "This part stands alone"}>
            {data.chain.looped && (
              <p className="mb-2 rounded-lg bg-bad-soft px-3 py-2 text-[12px] text-bad-ink">
                This chain points back to itself at {data.chain.loopAt}. We will not pool its
                figures until the loop is broken.
              </p>
            )}
            {data.chain.parts.length <= 1 ? (
              <EmptyState title="Nothing replaces it, and it replaces nothing" compact />
            ) : (
              <ol className="flex flex-col gap-1.5">
                {data.chain.parts.map((p, i) => {
                  const held = data.chain.stock.find((s) => s.partNo === p.partNo)?.onHand ?? null;
                  return (
                    <li key={p.partNo} className="flex items-center gap-2">
                      <span className="sx-tabular w-5 shrink-0 text-[11px] text-muted">{i + 1}</span>
                      <Link href={sxHref.part(p.partNo)}
                        className={cx("sx-focus min-w-0 flex-1 truncate rounded text-[13px] hover:underline",
                          p.current ? "font-bold" : "text-brand-deep")}>
                        {p.partNo}
                      </Link>
                      <StatusPill kind="supersession" status={p.status} />
                      <span className="sx-tabular shrink-0 text-[12px]">{held === null ? "—" : formatNumber(held)}</span>
                    </li>
                  );
                })}
              </ol>
            )}
            {data.chain.note && <p className="mt-3 text-[12px] text-muted">{data.chain.note}</p>}
          </Card>

          <Card title="On its way" subtitle="Open orders carrying this part" padding="none">
            <DataTable
              caption="Shipments carrying this part"
              className="border-0 shadow-none"
              columns={[
                { key: "ref", header: "Order", priority: 0, render: (r) => r.ref },
                { key: "stage", header: "Stage", priority: 1, render: (r) => <StatusPill kind="shipment" status={r.stage} /> },
                { key: "eta", header: "Due", priority: 2, render: (r) => r.eta ?? <span className="text-muted">Cannot be told</span> },
                { key: "qty", header: "Units", priority: 3, numeric: true, render: (r) => <Units value={r.qty - r.receivedQty} /> },
              ]}
              rows={data.shipments}
              rowKey={(r) => r.ref}
              rowHref={(r) => r.link.href}
              pageSize={8}
              empty={{ title: "Nothing on order", description: "No open shipment carries this part." }}
            />
          </Card>

          <Card title="Everywhere it is" padding="none" className="xl:col-span-3">
            <DataTable
              caption="This part at every location"
              className="border-0 shadow-none"
              columns={[
                { key: "locationName", header: "Location", priority: 0, render: (r) => r.locationName },
                { key: "locationKind", header: "Kind", priority: 4, render: (r) => r.locationKind },
                { key: "status", header: "Availability", priority: 1, render: (r) => <StatusPill kind="stock" status={r.status} /> },
                { key: "onHand", header: "On hand", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.onHand,
                  render: (r) => r.tracked ? <Units value={r.onHand} /> : <span className="text-muted">Not tracked</span> },
                { key: "onOrder", header: "On order", priority: 5, numeric: true, render: (r) => <Units value={r.onOrder} /> },
                { key: "weeks", header: "Weeks left", priority: 3, numeric: true, render: (r) => <Weeks value={r.weeks} /> },
                { key: "minShelf", header: "Minimum", numeric: true,
                  render: (r) => r.minShelf === null ? <span className="text-muted">&mdash;</span> : formatNumber(r.minShelf) },
              ] as Array<Column<ShelfLine>>}
              rows={data.locations}
              rowKey={(r) => r.locationCode}
              pageSize={25}
              empty={{ title: "No location holds or sells this part" }}
            />
          </Card>
        </div>
      )}
    </>
  );
}

function Overview() {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    stages: Array<{ kind: string; units: number; lines: number; untrackedLines: number }>;
    incoming: { ordered: number; arriving: number };
    health: Array<{ status: string; lines: number }>;
    byRegion: Array<{ region: string | null; units: number; lines: number }>;
    byGroup: Array<{ group: string; units: number; lines: number }>;
    byBrand: Array<{ brand: string | null; units: number }>;
    stockValue: number | null;
    stockValueNote: string | null;
    asOf: string | null;
  }>("stock/overview");

  const KIND_LABEL: Record<string, string> = {
    store: "At the main stores", branch: "At the branches", internal: "In the store rooms",
    /* older kinds, kept so a legacy row still reads */
    cdc: "At the main stores", depot: "At the main stores", van: "At the branches",
  };
  const HEALTH_LABEL: Record<string, string> = {
    held: "Has stock", out: "Empty", negative: "Negative (a counting error)", unknown: "Not tracked",
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Where the units are" subtitle="By kind of location"
        meta={<AsOfChip asOf={data?.asOf} source="erp" />}>
        {loading ? <Skeleton className="h-40" /> : (
          <KeyValueList>
            {(data?.stages ?? []).map((s) => (
              <KeyValueRow key={s.kind} label={KIND_LABEL[s.kind] ?? s.kind} mono>
                <Units value={s.units} compact />
                <span className="ml-2 text-[12px] text-muted">
                  {formatNumber(s.lines)} lines
                  {s.untrackedLines > 0 ? ` · ${formatNumber(s.untrackedLines)} not tracked` : ""}
                </span>
              </KeyValueRow>
            ))}
            <KeyValueRow label="Approved and ordered" mono><Units value={data?.incoming.ordered ?? null} compact /></KeyValueRow>
            <KeyValueRow label="On the way and arriving" mono><Units value={data?.incoming.arriving ?? null} compact /></KeyValueRow>
            {can("cost.view") && (
              <KeyValueRow label="Stock value" mono
                help={data?.stockValueNote ? <span className="text-[11px]">{data.stockValueNote}</span> : undefined}>
                <Money value={data?.stockValue ?? null} currency={currency} compact />
              </KeyValueRow>
            )}
          </KeyValueList>
        )}
      </Card>

      <ChartCard title="Stock health" subtitle="Every part-and-location line"
        asOf={data?.asOf} source="erp" loading={loading} height={240}
        legendKind="swatch"
        legend={(data?.health ?? []).map((h, i) => ({ key: h.status, label: HEALTH_LABEL[h.status] ?? h.status, slot: i }))}
        summary={`Stock health across ${formatNumber((data?.health ?? []).reduce((a, h) => a + h.lines, 0))} lines. ${(data?.health ?? []).map((h) => `${HEALTH_LABEL[h.status] ?? h.status}: ${formatNumber(h.lines)}`).join(", ")}.`}
        table={{
          caption: "Stock health",
          columns: [
            { key: "status", header: "State", priority: 0, render: (r) => HEALTH_LABEL[String(r.status)] ?? String(r.status) },
            { key: "lines", header: "Lines", priority: 1, numeric: true, render: (r) => formatNumber(Number(r.lines)) },
          ],
          rows: (data?.health ?? []) as unknown as Array<Record<string, unknown>>,
        }}
      >
        <SxDonut data={(data?.health ?? []).map((h, i) => ({ name: HEALTH_LABEL[h.status] ?? h.status, value: h.lines, slot: i }))} height={240} />
      </ChartCard>

      <Card title="By region" padding="none">
        <DataTable caption="Stock by region" className="border-0 shadow-none"
          columns={[
            { key: "region", header: "Region", priority: 0, render: (r) => r.region ?? "Not set" },
            { key: "units", header: "Units", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.units, render: (r) => <Units value={r.units} compact /> },
            { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
          ]}
          rows={data?.byRegion} rowKey={(r) => String(r.region)} loading={loading} pageSize={10}
          empty={{ title: "No stock on record" }} />
      </Card>

      <Card title="By part group" padding="none">
        <DataTable caption="Stock by part group" className="border-0 shadow-none"
          columns={[
            { key: "group", header: "Group", priority: 0, render: (r) => r.group },
            { key: "units", header: "Units", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.units, render: (r) => <Units value={r.units} compact /> },
            { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
          ]}
          rows={data?.byGroup} rowKey={(r) => r.group} loading={loading} pageSize={10}
          empty={{ title: "No stock on record" }} />
      </Card>
    </div>
  );
}

function ByBranch({ branch, onPick }: { branch: string; onPick: (v: string) => void }) {
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");
  const active = branch || branches[0]?.code || "";
  const { data, loading, error, refresh } = useSx<{
    rows: ShelfLine[]; total: number; asOf: string | null; belowMinimum: number;
    location: { code: string; name: string; kind: string; region: string | null; tracked: boolean } | null;
  }>(active ? "stock/branch" : null, { branch: active, limit: 50 });

  if (branches.length === 0) {
    return <Card><EmptyState title="No branch is open to you"
      description="Your access does not include a store." /></Card>;
  }

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <SelectField label="Store" value={active} onChange={(e) => onPick(e.target.value)}
          options={branches.map((b) => ({ value: b.code, label: b.name }))} className="md:w-72" />
      </div>

      {data?.location && !data.location.tracked && (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
          This location&apos;s balance is not tracked in the ERP, so its figures read
          &ldquo;Not tracked&rdquo; rather than zero.
        </p>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Lines held" value={<Num value={data?.total ?? null} />} loading={loading} />
        <Stat label="Below minimum shelf stock" value={<Num value={data?.belowMinimum ?? null} />}
          status={data && data.belowMinimum > 0 ? "warn" : "good"} loading={loading}
          href={sxHref.msl({ tab: "below", branch: active })} />
        <Stat label="As of" value={data?.asOf ?? null} loading={loading} />
      </div>

      <DataTable
        caption="Every part at this location"
        columns={[
          { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
            render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
              <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "status", header: "Availability", priority: 1, render: (r) => <StatusPill kind="stock" status={r.status} /> },
          { key: "onHand", header: "On hand", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.onHand,
            render: (r) => r.tracked ? <Units value={r.onHand} /> : <span className="text-muted">Not tracked</span> },
          { key: "monthlyDemand", header: "Demand a month", priority: 3, numeric: true, render: (r) => <Num value={r.monthlyDemand} decimals={1} /> },
          { key: "weeks", header: "Weeks left", priority: 4, numeric: true, sortable: true, sortValue: (r) => r.weeks, render: (r) => <Weeks value={r.weeks} /> },
          { key: "minShelf", header: "Minimum", numeric: true,
            render: (r) => r.minShelf === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx(r.onHand !== null && r.onHand < r.minShelf && "font-semibold text-bad-ink")}>{formatNumber(r.minShelf)}</span> },
        ] as Array<Column<ShelfLine>>}
        rows={data?.rows}
        rowKey={(r) => r.partNo}
        rowHref={(r) => sxHref.part(r.partNo)}
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        pageSize={25}
        empty={{ title: "This location holds nothing" }}
      />
    </>
  );
}

