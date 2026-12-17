"use client";
import * as React from "react";
import { TriangleAlert } from "lucide-react";
import {
  Button, Card, DataTable, Modal, RequirePermission, SelectField, StatusPill, Tabs,
  TextField,
  cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";

interface Loc {
  code: string; name: string; kind: string; kindLabel: string; internalKind: string | null;
  erpCode: string | null;
  region: string | null; statedRegion: string | null; city: string | null;
  lat: number | null; lng: number | null; currency: string | null;
  companyCode: string | null;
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
  const [editing, setEditing] = React.useState<Loc | null>(null);
  const [adding, setAdding] = React.useState(false);
  const { data, loading } = useSx<{
    rows: Loc[]; total: number; regions: string[];
    sources: Array<{ value: string; label: string }>; defaultSource: string;
  }>("locations/list", { kind: values.kind, region: values.region });

  const mismatched = (data?.rows ?? []).filter((r) => r.regionMismatch);
  const addButton = <Button size="sm" onClick={() => setAdding(true)}>Add a location</Button>;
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
          options={KIND_OPTIONS} />
        <SelectField label="Region" value={values.region} onChange={(e) => set({ region: e.target.value })}
          placeholder="Every region" className="md:w-40"
          options={(data?.regions ?? []).map((r) => ({ value: r, label: r }))} />
        <span className="md:ml-auto md:pb-1">{addButton}</span>
      </div>

      <DataTable
        caption="Locations"
        columns={[
          { key: "name", header: "Location", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.code}</span></span> },
          { key: "kind", header: "Kind", priority: 1, render: (r) => r.kindLabel },
          { key: "erpCode", header: "ERP code", priority: 3,
            render: (r) => r.erpCode ?? <span className="text-muted" title="Wisdom's code for this store. Imported rows are matched to the store by it.">Not set</span> },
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
          { key: "edit", header: "", priority: 0,
            render: (r) => (
              <Button size="sm" variant="secondary" onClick={() => setEditing(r)}>Edit</Button>
            ) },
        ] as Array<Column<Loc>>}
        rows={data?.rows} rowKey={(r) => r.code} loading={loading} total={data?.total} pageSize={30}
        empty={{ title: "No location matches" }}
      />
      <EditLocation loc={editing} onClose={() => setEditing(null)} />
      <AddLocation open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

/* The stored kinds stay "store" and "branch"; people say main store. A
   company has at most one main store, and the server holds to that. */
const KIND_OPTIONS = [
  { value: "store", label: "Main store" }, { value: "branch", label: "Branch" },
  { value: "van", label: "Van" }, { value: "internal", label: "Internal hold" },
];

/* ------------------------------------------------------------------ edit */
/* The seven stores start with our best guess at the addresses. This is how
   the real ones, and Wisdom's code for each, get put in without a deployment. */

function EditLocation({ loc, onClose }: { loc: Loc | null; onClose: () => void }) {
  const { data: companies } = useSx<{ rows: Array<{ code: string; shortName: string; isGroup: boolean }> }>("companies/list");
  const [form, setForm] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!loc) return;
    setForm({
      name: loc.name,
      companyCode: loc.companyCode ?? "",
      kind: loc.kind,
      region: loc.region ?? "",
      city: loc.city ?? "",
      lat: loc.lat === null ? "" : String(loc.lat),
      lng: loc.lng === null ? "" : String(loc.lng),
      suppliesFrom: loc.suppliesFrom ?? "",
      openedOn: loc.openedOn ?? "",
      erpCode: loc.erpCode ?? "",
    });
  }, [loc]);

  const save = async () => {
    if (!loc) return;
    setBusy(true);
    try {
      await sxSend("PUT", "locations/one", {
        code: loc.code,
        ...form,
        lat: form.lat === "" ? null : Number(form.lat),
        lng: form.lng === "" ? null : Number(form.lng),
      });
      mutateSx("locations/list");
      toast.success("Saved.");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const field = (key: string, label: string, help?: string) => (
    <label className="flex flex-col gap-1 text-[12px] font-medium text-muted">
      {label}
      <input
        value={form[key] ?? ""}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className="sx-focus min-h-[44px] rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink"
      />
      {help && <span className="text-[11px] font-normal">{help}</span>}
    </label>
  );

  return (
    <Modal open={loc !== null} onClose={onClose} title={loc ? `Edit ${loc.code}` : ""}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {field("name", "Name")}
        <label className="flex flex-col gap-1 text-[12px] font-medium text-muted">
          Company
          <select
            value={form.companyCode ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, companyCode: e.target.value }))}
            className="sx-focus min-h-[44px] rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink"
          >
            {(companies?.rows ?? []).filter((c) => !c.isGroup).map((c) => (
              <option key={c.code} value={c.code}>{c.shortName}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] font-medium text-muted">
          Kind
          <select
            value={form.kind ?? "store"}
            onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}
            className="sx-focus min-h-[44px] rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink"
          >
            {KIND_OPTIONS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </label>
        {field("erpCode", "ERP code", "Wisdom's code for this store, so imported rows land on it.")}
        {field("suppliesFrom", "Supplied by", "The code of the store that stocks it. Blank for a main store.")}
        {field("region", "Emirate")}
        {field("city", "Area")}
        {field("lat", "Latitude", "Used only to place it on the map.")}
        {field("lng", "Longitude")}
        {field("openedOn", "Opened on", "YYYY-MM-DD")}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={save} loading={busy}>Save</Button>
      </div>
    </Modal>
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

/** Open a new shop. The group adds one every couple of years, and nobody
 *  should wait for a deployment to see it. */
function AddLocation({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = React.useState<Record<string, string>>({ kind: "branch", region: "Sharjah" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const { data: companies } = useSx<{ rows: Array<{ code: string; shortName: string; isGroup: boolean }> }>(
    open ? "companies/list" : null);
  const { data: locs } = useSx<{ rows: Loc[] }>(open ? "locations/list" : null);

  React.useEffect(() => {
    if (open) { setForm({ kind: "branch", region: "Sharjah" }); setError(null); setDone(null); }
  }, [open]);

  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sxSend<{ message: string }>("POST", "locations/one", form);
      mutateSx("locations/list");
      setDone(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be added.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg"
      title="Add a location"
      description="Every figure in the product hangs off the code, so it cannot be changed later.">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField label="Code" value={form.code ?? ""} onChange={(e) => set("code", e.target.value.toUpperCase())}
          hint="2 to 16 characters: letters, numbers and hyphens" placeholder="MRS-BR" />
        <TextField label="Name" value={form.name ?? ""} onChange={(e) => set("name", e.target.value)}
          placeholder="MARS — branch" />
        <TextField label="ERP code" value={form.erpCode ?? ""} onChange={(e) => set("erpCode", e.target.value)}
          hint="Wisdom's code for this store, if you know it" />
        <SelectField label="Company" value={form.companyCode ?? ""} onChange={(e) => set("companyCode", e.target.value)}
          options={[{ value: "", label: "Choose a company" },
            ...(companies?.rows ?? []).filter((c) => !c.isGroup).map((c) => ({ value: c.code, label: c.shortName }))]} />
        <SelectField label="Kind" value={form.kind ?? "branch"} onChange={(e) => set("kind", e.target.value)}
          hint="One main store per company; the rest are branches"
          options={KIND_OPTIONS} />
        <SelectField label="Supplied by" value={form.suppliesFrom ?? ""} onChange={(e) => set("suppliesFrom", e.target.value)}
          hint="The main store that stocks it. Blank for a main store"
          options={[{ value: "", label: "Stocks itself" },
            ...(locs?.rows ?? []).filter((l) => l.kind === "store").map((l) => ({ value: l.code, label: l.name }))]} />
        <TextField label="Emirate" value={form.region ?? ""} onChange={(e) => set("region", e.target.value)} />
        <TextField label="Area" value={form.city ?? ""} onChange={(e) => set("city", e.target.value)}
          placeholder="Industrial Area 4" />
        <TextField label="Opened on" hint="YYYY-MM-DD, optional" value={form.openedOn ?? ""}
          onChange={(e) => set("openedOn", e.target.value)} />
        <TextField label="Latitude" hint="Only used to place it on the map" value={form.lat ?? ""}
          onChange={(e) => set("lat", e.target.value)} placeholder="25.3240" />
        <TextField label="Longitude" value={form.lng ?? ""} onChange={(e) => set("lng", e.target.value)}
          placeholder="55.4033" />
      </div>
      {done && <p className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-[12.5px] text-good-ink">{done}</p>}
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{done ? "Close" : "Cancel"}</Button>
        <Button onClick={save} loading={busy} disabled={!form.code || !form.name || !form.companyCode}>Add it</Button>
      </div>
    </Modal>
  );
}
