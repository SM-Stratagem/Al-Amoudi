"use client";
import * as React from "react";
import { TriangleAlert } from "lucide-react";
import {
  Button, Card, DataTable, Modal, RequirePermission, SelectField, StatusPill, Tabs,
  cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";

interface Loc {
  code: string; name: string; kind: string; internalKind: string | null;
  region: string | null; statedRegion: string | null; city: string | null;
  lat: number | null; lng: number | null; currency: string | null;
  isHub: boolean; tracked: boolean; reportDay: number | null; openedOn: string | null;
  suppliesFrom: string | null; active: boolean; stoppedReportingOn: string | null;
  sources: { stock: string; sales: string; returns: string };
  allowFallback: boolean; regionMismatch: boolean; link: { href: string };
}

export default function LocationsPage() {
  return <RequirePermission perm="settings.manage"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "kind", "region", "code"]);
  const [ruling, setRuling] = React.useState(false);
  return (
    <PageShell
      title="Locations"
      section="Admin"
      subtitle="Every place we hold stock, and where its figures come from."
      explain={
        <>
          <strong>Source of truth</strong> decides which system wins when more than one has an
          answer for a location: stock, sales and returns can each come from a different place.
          Every page, every export and every AI answer follows these rules, and every figure on
          screen says which source it used.
        </>
      }
      actions={<Button size="sm" variant="primary" onClick={() => setRuling(true)}>Set source rules for a region</Button>}
      filters={values.tab}
      noInsights
    >
      <Tabs ariaLabel="Location views" tabs={[
        { key: "list", label: "Locations" },
        { key: "sources", label: "Source of truth" },
      ]}>
        {(tab) => tab === "sources" ? <Sources /> : <List values={values} set={set} />}
      </Tabs>
      <SourceRules open={ruling} onClose={() => setRuling(false)} />
    </PageShell>
  );
}

function List({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading } = useSx<{
    rows: Loc[]; total: number; regions: string[];
    sources: Array<{ value: string; label: string }>; defaultSource: string;
  }>("locations/list", { kind: values.kind, region: values.region });

  const mismatched = (data?.rows ?? []).filter((r) => r.regionMismatch);
  const untracked = (data?.rows ?? []).filter((r) => !r.tracked);

  return (
    <>
      {(mismatched.length > 0 || untracked.length > 0) && (
        <Card className="mb-4" title="Things worth knowing about these locations">
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {mismatched.map((r) => (
              <li key={r.code} className="flex items-start gap-2">
                <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                <span>
                  <span className="font-medium">{r.name}</span> is recorded in {r.region} but its
                  name says {r.statedRegion}. The map draws it where the name says, and flags it.
                </span>
              </li>
            ))}
            {untracked.map((r) => (
              <li key={r.code} className="flex items-start gap-2">
                <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                <span>
                  <span className="font-medium">{r.name}</span> does not report a balance, so its
                  stock reads &ldquo;not tracked&rdquo; everywhere rather than zero.
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Kind" value={values.kind} onChange={(e) => set({ kind: e.target.value })}
          placeholder="Every kind" className="md:w-44"
          options={[["cdc", "Distribution centre"], ["depot", "Depot"], ["branch", "Branch"],
            ["van", "Van"], ["internal", "Internal store"]].map(([v, l]) => ({ value: v, label: l }))} />
        <SelectField label="Region" value={values.region} onChange={(e) => set({ region: e.target.value })}
          placeholder="Every region" className="md:w-40"
          options={(data?.regions ?? []).map((r) => ({ value: r, label: r }))} />
      </div>

      <DataTable
        caption="Locations"
        columns={[
          { key: "name", header: "Location", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.code}</span></span> },
          { key: "kind", header: "Kind", priority: 1, render: (r) => r.kind },
          { key: "region", header: "Region", priority: 2,
            render: (r) => r.regionMismatch
              ? <span className="flex items-center gap-1 text-warn-ink">
                  {r.region} <TriangleAlert size={12} aria-label="Does not match the name" />
                </span>
              : r.region ?? <span className="text-muted">Not set</span> },
          { key: "city", header: "City", priority: 5,
            render: (r) => r.city ?? <span className="text-bad-ink" title="Without a city it cannot be placed on the map.">Not set</span> },
          { key: "suppliesFrom", header: "Supplied by", priority: 4, render: (r) => r.suppliesFrom ?? "—" },
          { key: "tracked", header: "Balance", priority: 3,
            render: (r) => r.tracked
              ? <StatusPill tone="good" label="Tracked" />
              : <StatusPill tone="warn" label="Not tracked" /> },
          { key: "reportDay", header: "Report day", numeric: true, render: (r) => r.reportDay ?? "—" },
          { key: "state", header: "State",
            render: (r) => !r.active ? <StatusPill tone="neutral" label="Closed" />
              : r.stoppedReportingOn ? <StatusPill tone="bad" label={`Quiet since ${r.stoppedReportingOn}`} />
              : <StatusPill tone="good" label="Reporting" /> },
        ] as Array<Column<Loc>>}
        rows={data?.rows} rowKey={(r) => r.code} loading={loading} total={data?.total} pageSize={30}
        empty={{ title: "No location matches" }}
      />
    </>
  );
}

function Sources() {
  const { data, loading } = useSx<{
    rows: Loc[]; total: number; sources: Array<{ value: string; label: string }>; defaultSource: string;
  }>("locations/list", {});
  const label = (v: string) => (data?.sources ?? []).find((s) => s.value === v)?.label ?? v;

  return (
    <>
      <Card className="mb-4" title="How a source is chosen"
        subtitle={`When nothing more specific is set, a location uses the company default: ${label(data?.defaultSource ?? "erp")}.`}>
        <ol className="flex flex-col gap-1.5 text-[13px]">
          <li>1. The rule set on the location itself.</li>
          <li>2. The rule set for its whole region.</li>
          <li>3. The company default.</li>
        </ol>
        <p className="mt-2 text-[12px] text-muted">
          <strong>Allow a labelled fallback</strong> lets a figure come from a second source when
          the first has nothing &mdash; and the figure then says so on screen.
        </p>
      </Card>

      <DataTable
        caption="Source of truth per location"
        columns={[
          { key: "name", header: "Location", priority: 0, render: (r) => r.name },
          { key: "stock", header: "Stock from", priority: 1, render: (r) => label(r.sources.stock) },
          { key: "sales", header: "Sales from", priority: 2, render: (r) => label(r.sources.sales) },
          { key: "returns", header: "Returns from", priority: 3, render: (r) => label(r.sources.returns) },
          { key: "allowFallback", header: "Labelled fallback", priority: 4,
            render: (r) => r.allowFallback
              ? <StatusPill tone="info" label="Allowed" />
              : <StatusPill tone="neutral" label="No" /> },
        ] as Array<Column<Loc>>}
        rows={data?.rows} rowKey={(r) => r.code} loading={loading} total={data?.total} pageSize={30}
        empty={{ title: "No locations" }}
      />
    </>
  );
}

function SourceRules({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useSx<{ regions: string[]; sources: Array<{ value: string; label: string }> }>(
    open ? "locations/list" : null, {});
  const [region, setRegion] = React.useState("");
  const [stock, setStock] = React.useState("");
  const [sales, setSales] = React.useState("");
  const [preview, setPreview] = React.useState<null | {
    rows: Array<{ code: string; name: string; stockFrom: string | null; stockTo: string | null; salesFrom: string | null; salesTo: string | null }>;
    total: number; message: string;
  }>(null);
  const [busy, setBusy] = React.useState(false);

  const run = async (apply: boolean) => {
    setBusy(true);
    try {
      const out = await sxSend<NonNullable<typeof preview> & { message: string }>(
        "POST", "locations/source-rules", { region, stock: stock || undefined, sales: sales || undefined, apply });
      if (apply) { toast.success(out.message); mutateSx("locations"); onClose(); }
      else setPreview(out);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Set source rules for a whole region" size="lg"
      description="Every location in the region will use these, unless it has its own rule."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button loading={busy} disabled={!region} onClick={() => run(false)}>Preview</Button>
        <Button variant="primary" disabled={!preview} loading={busy} onClick={() => run(true)}>Apply it</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <SelectField label="Region" value={region} onChange={(e) => setRegion(e.target.value)}
          placeholder="Choose a region"
          options={(data?.regions ?? []).map((r) => ({ value: r, label: r }))} />
        <SelectField label="Stock comes from" value={stock} onChange={(e) => setStock(e.target.value)}
          placeholder="Leave as it is" options={data?.sources ?? []} />
        <SelectField label="Sales come from" value={sales} onChange={(e) => setSales(e.target.value)}
          placeholder="Leave as it is" options={data?.sources ?? []} />
        {preview && (
          <>
            <p className="rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{preview.message}</p>
            <DataTable caption="What would change"
              columns={[
                { key: "name", header: "Location", priority: 0, render: (r) => r.name },
                { key: "stock", header: "Stock", priority: 1,
                  render: (r) => <span className={cx(r.stockFrom !== r.stockTo && "font-semibold")}>
                    {r.stockFrom ?? "—"} &rarr; {r.stockTo ?? "—"}</span> },
                { key: "sales", header: "Sales", priority: 2,
                  render: (r) => <span className={cx(r.salesFrom !== r.salesTo && "font-semibold")}>
                    {r.salesFrom ?? "—"} &rarr; {r.salesTo ?? "—"}</span> },
              ]}
              rows={preview.rows} rowKey={(r) => r.code} pageSize={10} />
          </>
        )}
      </div>
    </Modal>
  );
}
