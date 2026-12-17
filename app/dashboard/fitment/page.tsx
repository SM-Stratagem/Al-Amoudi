"use client";
import * as React from "react";
import { Car, ScanLine, Search } from "lucide-react";
import {
  AsOfChip, Button, Card, DataTable, EmptyState, KeyValueList, KeyValueRow, Money,
  RequirePermission, SearchBox, SelectField, Skeleton, Stat, StatusPill, Tabs, Units,
  type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function FitmentPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "make", "model", "year", "engine", "partNo", "branch", "vin", "group"]);
  return (
    <PageShell
      title="Vehicle fitment"
      section="Stock"
      subtitle="Which parts fit which vehicles, and what that tells us to stock."
      explain={
        <>
          Fitment is what lets somebody find a part from a vehicle. A part with no fitment
          rows will be asked for and turned away, because nobody can match it. The
          <strong> parc</strong> figure is how many of a vehicle are actually on the road
          locally &mdash; it is what makes a part worth ranging.
        </>
      }
      filters={`${values.tab}|${values.make}`}
    >
      <Tabs ariaLabel="Fitment views" tabs={[
        { key: "by-vehicle", label: "Find parts by vehicle" },
        { key: "by-part", label: "Find vehicles by part" },
        { key: "vin", label: "Read a VIN" },
        { key: "gaps", label: "Coverage gaps" },
      ]}>
        {(tab) =>
          tab === "by-part" ? <ByPart partNo={values.partNo} onPick={(v) => set({ partNo: v })} />
          : tab === "vin" ? <Vin vin={values.vin} onPick={(v) => set({ vin: v })} />
          : tab === "gaps" ? <Gaps group={values.group} onPick={(v) => set({ group: v })} />
          : <ByVehicle values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

function ByVehicle({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { currency } = useAccess();
  const { data: makes } = useSx<{ rows: Array<{ make: string; models: number; parc: number }> }>("fitment/makes");
  const { data: models } = useSx<{ rows: Array<{ model: string; variants: number }> }>(
    values.make ? "fitment/models" : null, { make: values.make });
  const { data: years } = useSx<{ rows: Array<{ year: number }> }>(
    values.make && values.model ? "fitment/years" : null, { make: values.make, model: values.model });
  const { data: engines } = useSx<{ rows: Array<{ engineCode: string; variant: string | null }> }>(
    values.make && values.model ? "fitment/engines" : null,
    { make: values.make, model: values.model, year: values.year });
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string }> }>("stock/locations");
  const branches = (locations?.rows ?? []).filter((l) => l.kind === "branch" || l.kind === "store");

  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; brand: string | null; status: string;
      supersededBy: string | null; listPrice: number | null; tradePrice: number | null;
      coreCharge: number | null; unit: string; hereStock: number | null; networkStock: number | null; link: { href: string } }>;
    total: number; asOf: string;
  }>(values.make ? "fitment/parts" : null,
    { make: values.make, model: values.model, year: values.year, engine: values.engine, branch: values.branch, limit: 50 });

  return (
    <>
      <div className="sx-card mb-4 grid gap-2 p-3 md:grid-cols-5">
        <SelectField label="Make" value={values.make} placeholder="Choose a make"
          onChange={(e) => set({ make: e.target.value, model: "", year: "", engine: "" })}
          options={(makes?.rows ?? []).map((m) => ({ value: m.make, label: `${m.make} (${formatNumber(m.parc)} on the road)` }))} />
        <SelectField label="Model" value={values.model} placeholder={values.make ? "Every model" : "Choose a make first"}
          onChange={(e) => set({ model: e.target.value, year: "", engine: "" })}
          disabled={!values.make}
          options={(models?.rows ?? []).map((m) => ({ value: m.model, label: m.model }))} />
        <SelectField label="Year" value={values.year} placeholder={values.model ? "Any year" : "Choose a model first"}
          onChange={(e) => set({ year: e.target.value, engine: "" })}
          disabled={!values.model}
          options={(years?.rows ?? []).map((y) => ({ value: String(y.year), label: String(y.year) }))} />
        <SelectField label="Engine" value={values.engine} placeholder={values.model ? "Any engine" : "Choose a model first"}
          onChange={(e) => set({ engine: e.target.value })}
          disabled={!values.model}
          options={(engines?.rows ?? []).map((en) => ({ value: en.engineCode, label: `${en.engineCode}${en.variant ? ` (${en.variant})` : ""}` }))} />
        <SelectField label="Your store" value={values.branch} placeholder="Not set"
          onChange={(e) => set({ branch: e.target.value })}
          options={branches.map((b) => ({ value: b.code, label: `${b.name} · ${b.kind === "store" ? "Main store" : "Branch"}` }))} />
      </div>

      {!values.make ? (
        <Card><EmptyState icon={Car} title="Choose a make to start"
          description="Then narrow it by model, year and engine. You will see what fits and whether you have it." /></Card>
      ) : (
        <DataTable
          caption="Parts that fit this vehicle"
          columns={[
            { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
              render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
                <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
            { key: "group", header: "Group", priority: 2, sortable: true, sortValue: (r) => r.group, render: (r) => r.group },
            { key: "status", header: "Status", priority: 4, render: (r) => <StatusPill kind="supersession" status={r.status} /> },
            { key: "hereStock", header: values.branch ? "At your store" : "In the stores", priority: 1, numeric: true,
              sortable: true, sortValue: (r) => (values.branch ? r.hereStock : r.networkStock),
              render: (r) => values.branch
                ? (r.hereStock === null || r.hereStock <= 0
                    ? <span className="font-semibold text-bad-ink">None</span>
                    : <Units value={r.hereStock} />)
                : <Units value={r.networkStock} /> },
            { key: "networkStock", header: "Across the stores", priority: 3, numeric: true,
              render: (r) => <Units value={r.networkStock} /> },
            { key: "tradePrice", header: "Trade price", numeric: true, render: (r) => <Money value={r.tradePrice} currency={currency} /> },
            { key: "coreCharge", header: "Core", numeric: true,
              render: (r) => r.coreCharge === null ? <span className="text-muted">—</span> : <Money value={r.coreCharge} currency={currency} /> },
          ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
          rows={data?.rows}
          rowKey={(r) => r.partNo}
          rowHref={(r) => r.link.href}
          loading={loading}
          error={error}
          onRetry={() => void refresh()}
          total={data?.total}
          pageSize={25}
          empty={{ title: "Nothing we range fits that vehicle",
            description: "That is a range gap. Log it as a lost sale so it shows up on the Lost sales page." }}
        />
      )}
    </>
  );
}

function ByPart({ partNo, onPick }: { partNo: string; onPick: (v: string) => void }) {
  const { data, loading, error } = useSx<{
    partNo: string; total: number; empty: string | null;
    byMake: Array<{ make: string; parc: number; vehicles: Array<{ model: string; variant: string | null; yearFrom: number; yearTo: number; engineCode: string; bodyType: string; fuel: string; parcCount: number | null }> }>;
  }>(partNo ? "fitment/vehicles" : null, { partNo });

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={partNo} onSearch={onPick} placeholder="Type a part number" label="Part number" />
      </div>
      {!partNo && <Card><EmptyState icon={Search} title="Type a part number"
        description="You will see every vehicle it fits, grouped by make, with how many are on the road." /></Card>}
      {partNo && error && <Card><EmptyState title="We could not find that part" description={error.message} /></Card>}
      {partNo && loading && <Skeleton className="h-64 rounded-xl" />}
      {data?.empty && <Card><EmptyState title="No vehicle is listed as taking this part" description={data.empty} /></Card>}
      {data && data.byMake.length > 0 && (
        <>
          <p className="mb-3 text-[13px] text-muted">
            {formatNumber(data.total)} vehicles across {data.byMake.length} makes.
          </p>
          <div className="grid gap-4 xl:grid-cols-2">
            {data.byMake.map((m) => (
              <Card key={m.make} title={m.make}
                subtitle={`${formatNumber(m.parc)} on the road locally`} padding="none">
                <DataTable caption={`${m.make} vehicles`} className="border-0 shadow-none"
                  columns={[
                    { key: "model", header: "Model", priority: 0, render: (r) => `${r.model}${r.variant ? ` ${r.variant}` : ""}` },
                    { key: "years", header: "Years", priority: 1, render: (r) => `${r.yearFrom}–${r.yearTo}` },
                    { key: "engineCode", header: "Engine", priority: 2, render: (r) => r.engineCode },
                    { key: "parcCount", header: "On the road", priority: 3, numeric: true, render: (r) => <Units value={r.parcCount} compact /> },
                  ]}
                  rows={m.vehicles} rowKey={(r) => `${r.model}-${r.yearFrom}-${r.engineCode}`} pageSize={8} />
              </Card>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Vin({ vin, onPick }: { vin: string; onPick: (v: string) => void }) {
  const { data, loading, error } = useSx<{
    vin: string; valid: boolean; wmi: string | null; make: string | null; country: string | null;
    year: number | null; notes: string[];
    candidates: Array<{ make: string; model: string; year_from: number; year_to: number }>;
    cannotDetermine: string[]; note: string;
  }>(vin ? "fitment/vin" : null, { vin });

  return (
    <>
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={vin} onSearch={onPick}
          placeholder="Type or paste a 17-character VIN" label="VIN" />
      </div>
      {!vin && <Card><EmptyState icon={ScanLine} title="Paste a VIN"
        description="We read the maker, the country of build and the model year. We do not guess the model." /></Card>}
      {vin && loading && <Skeleton className="h-48 rounded-xl" />}
      {vin && error && <Card><EmptyState title="That is not a VIN we can read" description={error.message} /></Card>}
      {data && (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title="What the VIN plainly says">
            <KeyValueList>
              <KeyValueRow label="VIN" mono>{data.vin}</KeyValueRow>
              <KeyValueRow label="Maker">{data.make ?? <span className="text-muted">Not a code we recognise</span>}</KeyValueRow>
              <KeyValueRow label="Country of build">{data.country ?? <span className="text-muted">Not known</span>}</KeyValueRow>
              <KeyValueRow label="Model year" mono>{data.year ?? <span className="text-muted">Not readable</span>}</KeyValueRow>
            </KeyValueList>
            <ul className="mt-3 flex flex-col gap-1 text-[12px] text-muted">
              {data.notes.map((n, i) => <li key={i}>&bull; {n}</li>)}
            </ul>
          </Card>
          <Card title="What a VIN cannot tell us"
            subtitle="These need a decoder service, and we will not guess them">
            <ul className="flex flex-col gap-1.5 text-[13px]">
              {data.cannotDetermine.map((c) => (
                <li key={c} className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-line-strong" />{c}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] text-muted">{data.note}</p>
            {data.candidates.length > 0 && (
              <>
                <p className="mt-4 mb-2 text-[12px] font-semibold">Vehicles we hold from that maker and year</p>
                <ul className="flex flex-wrap gap-1.5">
                  {data.candidates.slice(0, 20).map((c, i) => (
                    <li key={i}>
                      <Button size="sm" href={sxHref.fitment({ make: c.make, model: c.model })}>
                        {c.model}
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
      )}
    </>
  );
}

function Gaps({ group, onPick }: { group: string; onPick: (v: string) => void }) {
  const { data, loading } = useSx<{
    rows: Array<{ make: string; model: string; yearFrom: number; yearTo: number; group: string; parcCount: number | null }>;
    total: number; note: string; asOf: string | null; hasData: boolean;
  }>("fitment/gaps", { group, limit: 50 });
  const { data: filters } = useSx<{ groups: Array<{ value: string; label: string }> }>("parts/filters");

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <div className="sx-card mb-4 p-3">
        <SelectField label="Part group" value={group} onChange={(e) => onPick(e.target.value)}
          placeholder="Every group" className="md:w-64"
          options={(filters?.groups ?? []).map((g) => ({ value: g.value, label: g.label }))} />
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Stat label="Gaps found" value={data && !data.hasData ? null : <Units value={data?.total ?? null} />} loading={loading}
          reason="No vehicles have been loaded yet."
          help="A vehicle on the road locally for which we range nothing in that group." />
        <Stat label="Vehicles behind the biggest gap"
          value={<Units value={data?.rows?.[0]?.parcCount ?? null} compact />} loading={loading} />
      </div>
      <DataTable
        caption="Coverage gaps"
        columns={[
          { key: "make", header: "Make", priority: 0, render: (r) => r.make },
          { key: "model", header: "Model", priority: 1, render: (r) => r.model },
          { key: "years", header: "Years", priority: 3, render: (r) => `${r.yearFrom}–${r.yearTo}` },
          { key: "group", header: "Group we range nothing in", priority: 2, render: (r) => r.group },
          { key: "parcCount", header: "On the road", priority: 4, numeric: true, sortable: true,
            sortValue: (r) => r.parcCount, render: (r) => <Units value={r.parcCount} compact /> },
        ]}
        rows={data?.rows} rowKey={(r) => `${r.make}-${r.model}-${r.yearFrom}-${r.yearTo}-${r.group}`} loading={loading}
        total={data?.total} pageSize={25} hasData={data?.hasData}
        empty={{ reason: "clear", title: "No gaps", description: "Every vehicle in the parc has something we range in every group." }}
      />
      <AsOfChip asOf={data?.asOf} source="erp" className="mt-3" />
    </>
  );
}
