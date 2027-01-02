"use client";
/* Many parts at once.
 *
 * Every other part screen answers for one part. The counter does not work
 * that way: a fleet customer sends a column of forty numbers, a supplier
 * reprices a range, a van comes back with a dozen lines to check. Paste
 * them, pick them, or open a saved list, and every shop answers at once. */
import * as React from "react";
import { ClipboardPaste, ListPlus, Save, Trash2, X } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, EmptyState, Modal, Money, Num,
  RequirePermission, SelectField, Stat, StatusPill, TextField, Weeks, cx, type Column, TableDownload,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { sxSend } from "@/lib/sx/api";
import { formatDate, formatNumber } from "@/lib/sx/format";

const REASONS = [
  { value: "no_stock", label: "Not in stock" },
  { value: "price", label: "Price" },
  { value: "lead_time", label: "Lead time too long" },
  { value: "not_ranged", label: "We do not range it" },
  { value: "wrong_part", label: "Wrong part" },
  { value: "other", label: "Something else" },
];

interface TrackRow {
  partNo: string; known: boolean; name: string | null; group: string | null;
  brand: string | null; supplier: string | null; status: string | null;
  supersededBy: string | null; movementClass: string | null;
  listPrice: number | null; tradePrice: number | null; cost: number | null;
  onHand: number | null;
  byLocation: Array<{ code: string; name: string; kind: string; onHand: number | null; minShelf: number | null; carries: boolean; belowMin: boolean }>;
  shopsHolding: number; shopsCarrying: number;
  soldUnits: number | null; soldValue: number | null; soldLines: number | null;
  coverWeeks: number | null; coverReason: string | null;
  stockValue: number | null;
  lostRequests: number; lostUnits: number | null;
  onOrder: number | null; suggestedQty: number | null; urgency: string | null;
  lastSoldOn: string | null; daysSinceSold: number | null;
  link: { href: string };
}

interface Track {
  list: { code: string; name: string } | null;
  parts: string[];
  locations: Array<{ code: string; name: string; kind: string; companyCode: string }>;
  rows: TrackRow[];
  unknown: string[];
  totals: {
    parts: number; known: number; onHand: number; stockValue: number | null;
    soldUnits: number; soldValue: number; lostRequests: number;
    outEverywhere: number; suggested: number;
  } | null;
  available: boolean; reason?: string; window?: string; asOf?: string;
}

export default function SkusPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const shopsRef = React.useRef<HTMLTableElement>(null);
  const { me, currency, can } = useAccess();
  const { values, set } = useParams(["list", "parts"]);
  const [paste, setPaste] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [recording, setRecording] = React.useState(false);
  const [deleting, setDeleting] = React.useState<{ code: string; name: string } | null>(null);

  const { data: lists } = useSx<{ rows: Array<{ code: string; name: string; note: string | null; parts: number; mine: boolean; shared: boolean; updatedAt: number | null }> }>("skus/lists");
  const { data, loading, error, refresh } = useSx<Track>(
    values.list || values.parts ? "skus/track" : null,
    { list: values.list || undefined, parts: values.parts || undefined },
  );

  const rows = data?.rows ?? [];
  const t = data?.totals;

  const columns: Column<TrackRow>[] = [
    {
      key: "partNo", header: "Part", priority: 1,
      render: (r) => (
        <span className="min-w-0">
          <span className="block truncate font-semibold">{r.name ?? r.partNo}</span>
          <span className="block text-[11px] text-muted">
            {r.partNo}
            {r.brand && ` · ${r.brand}`}
            {!r.known && " · not a part we hold"}
            {r.supersededBy && ` · replaced by ${r.supersededBy}`}
          </span>
        </span>
      ),
    },
    { key: "onHand", header: "On hand", priority: 1, numeric: true,
      render: (r) => r.onHand === null ? <span className="text-muted">&mdash;</span>
        : <span className={cx("sx-tabular", r.onHand <= 0 && "font-semibold text-bad-ink")}>{formatNumber(r.onHand)}</span> },
    { key: "shopsHolding", header: "Shops holding", priority: 2, numeric: true,
      render: (r) => r.known
        ? <span className="sx-tabular">{r.shopsHolding}<span className="text-muted"> / {r.shopsCarrying || r.byLocation.length}</span></span>
        : <span className="text-muted">&mdash;</span> },
    { key: "coverWeeks", header: "Cover", priority: 2, numeric: true,
      render: (r) => r.coverWeeks === null
        ? <span className="text-muted" title={r.coverReason ?? ""}>&mdash;</span>
        : <Weeks value={r.coverWeeks} /> },
    { key: "soldUnits", header: "Sold, 3 months", priority: 2, numeric: true,
      render: (r) => <Num value={r.soldUnits} /> },
    { key: "soldValue", header: "Value", priority: 3, numeric: true,
      render: (r) => <Money value={r.soldValue} currency={currency} compact /> },
    { key: "lostRequests", header: "Turned away", priority: 3, numeric: true,
      render: (r) => <span className={cx("sx-tabular", r.lostRequests > 0 && "text-bad-ink")}>{r.lostRequests}</span> },
    { key: "onOrder", header: "On order", priority: 4, numeric: true, render: (r) => <Num value={r.onOrder} /> },
    { key: "suggestedQty", header: "Reorder", priority: 3, numeric: true,
      render: (r) => (r.suggestedQty ?? 0) > 0
        ? <span className="sx-tabular font-semibold text-warn-ink">{formatNumber(r.suggestedQty ?? 0)}</span>
        : <span className="text-muted">&mdash;</span> },
    { key: "stockValue", header: "Stock at cost", priority: 5, numeric: true,
      render: (r) => <Money value={r.stockValue} currency={currency} compact /> },
    { key: "lastSoldOn", header: "Last sold", priority: 5,
      render: (r) => r.lastSoldOn
        ? <span className="text-[12px]">{formatDate(r.lastSoldOn)}<span className="ml-1 text-muted">{r.daysSinceSold}d</span></span>
        : <span className="text-muted">Never</span> },
  ];

  return (
    <PageShell
      title="SKU lists"
      section="Stock"
      subtitle="Many parts at once: paste a column, or open a saved list."
      explain={
        <>
          <p>
            Paste a column out of a spreadsheet, an email, or a WhatsApp message. Part
            numbers, barcodes and OEM references all match, and anything we could not place
            is <strong>listed rather than dropped</strong>.
          </p>
          <p className="mt-2">
            A saved list holds part numbers and nothing else. Every figure against it is read
            live, because a saved figure goes stale without telling anybody.
          </p>
        </>
      }
      meta={data?.asOf ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={`${values.list}|${(values.parts ?? "").slice(0, 40)}`}
      actions={
        <span className="flex flex-wrap gap-1.5">
          <Button size="sm" icon={ClipboardPaste} onClick={() => setPaste(true)}>Paste part numbers</Button>
          {rows.length > 0 && !values.list && (
            <Button size="sm" variant="secondary" icon={Save} onClick={() => setSaving(true)}>Save as a list</Button>
          )}
          {rows.length > 0 && can("lostsale.capture") && !me?.featuresOff?.includes("lostsales") && (
            <Button size="sm" variant="secondary" icon={ListPlus} onClick={() => setRecording(true)}>
              Record what we turned away
            </Button>
          )}
        </span>
      }
    >
      {/* the saved lists */}
      <Card className="mb-4" title="Saved lists"
        subtitle={lists?.rows.length ? undefined : "Nothing saved yet. Paste a column of part numbers and save it."}>
        <div className="flex flex-wrap gap-1.5">
          {(lists?.rows ?? []).map((l) => (
            <span key={l.code} className="flex items-center">
              <button type="button" onClick={() => set({ list: l.code, parts: "" })}
                className={cx("sx-focus sx-chip min-h-[32px] rounded-r-none",
                  values.list === l.code ? "bg-brand text-on-brand" : "bg-cream text-ink hover:bg-brand-soft")}>
                {l.name}
                <span className="opacity-70">{l.parts}</span>
                {l.shared && <span className="opacity-70">· shared</span>}
              </button>
              {l.mine && (
                <button type="button" aria-label={`Delete ${l.name}`}
                  onClick={() => setDeleting({ code: l.code, name: l.name })}
                  className="sx-focus flex h-[32px] w-7 items-center justify-center rounded-r-full border-l border-line bg-cream text-muted hover:bg-bad-soft hover:text-bad-ink">
                  <X size={12} strokeWidth={2.4} aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
          {values.list && (
            <Button size="sm" variant="ghost" onClick={() => set({ list: "", parts: "" })}>Clear</Button>
          )}
        </div>
      </Card>

      {!data?.available ? (
        <Card>
          <EmptyState icon={ClipboardPaste} title="Nothing to track yet"
            description={data?.reason ?? "Paste a column of part numbers, or open a saved list."}
            action={<Button icon={ClipboardPaste} onClick={() => setPaste(true)}>Paste part numbers</Button>} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Card><Stat label="Parts tracked" value={<Num value={t?.parts ?? null} />} loading={loading}
              help={data.unknown.length ? `${data.unknown.length} of them are codes we do not hold.` : undefined} /></Card>
            <Card><Stat label="On hand" value={<Num value={t?.onHand ?? null} />} loading={loading} /></Card>
            <Card><Stat label="Out everywhere" value={<Num value={t?.outEverywhere ?? null} />} loading={loading}
              status={(t?.outEverywhere ?? 0) > 0 ? "bad" : "good"} /></Card>
            <Card><Stat label="On the reorder sheet" value={<Num value={t?.suggested ?? null} />} loading={loading}
              status={(t?.suggested ?? 0) > 0 ? "warn" : "good"} href="/dashboard/reorder" /></Card>
            <Card><Stat label="Sold, three months" value={<Money value={t?.soldValue ?? null} currency={currency} compact />} loading={loading} /></Card>
            <Card><Stat label="Stock at cost" value={<Money value={t?.stockValue ?? null} currency={currency} compact />} loading={loading} /></Card>
          </div>

          {data.unknown.length > 0 && (
            <Card className="mt-3" title="Codes we could not place">
              <p className="mb-2 text-[12.5px] text-muted">
                These are listed rather than dropped, because a number nobody recognises is
                usually a supersession or a typo, and both are worth knowing about.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {data.unknown.map((p) => (
                  <span key={p} className="sx-chip bg-warn-soft text-warn-ink">{p}</span>
                ))}
              </div>
            </Card>
          )}

          <Card className="mt-3"
            title={data.list ? data.list.name : "Pasted parts"}
            subtitle={`Sales and cover over ${data.window ?? "the last three months"}`}>
            <DataTable
              caption="Every part in the set, with its stock, cover and demand"
              columns={columns} rows={rows} rowKey={(r) => r.partNo}
              loading={loading} error={error} onRetry={() => refresh()}
              rowHref={(r) => (r.known ? r.link.href : undefined)}
              empty={{ title: "Nothing to show", description: "None of those part numbers matched." }}
              pageSize={25}
            />
          </Card>

          <Card className="mt-3" title="Shop by shop"
            subtitle="Where each part actually is. A cell below its minimum shelf is flagged."
            actions={<TableDownload table={shopsRef} name="Stock shop by shop" />}>
            <div className="sx-scroll-x">
              <table ref={shopsRef} className="w-full min-w-[48rem] border-collapse text-[13px]">
                <caption className="sx-sr">On-hand quantity for each part at each shop</caption>
                <thead>
                  <tr className="border-b border-line-strong text-[11.5px] uppercase tracking-wide text-muted">
                    <th scope="col" className="px-3 py-2 text-left">Part</th>
                    {data.locations.map((l) => (
                      <th key={l.code} scope="col" className="px-2 py-2 text-right">{l.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.filter((r) => r.known).map((r) => (
                    <tr key={r.partNo} className="border-b border-line">
                      <th scope="row" className="px-3 py-2 text-left font-normal">
                        <span className="block truncate font-medium">{r.name ?? r.partNo}</span>
                        <span className="block text-[11px] text-muted">{r.partNo}</span>
                      </th>
                      {data.locations.map((l) => {
                        const cell = r.byLocation.find((b) => b.code === l.code);
                        const v = cell?.onHand ?? null;
                        return (
                          <td key={l.code}
                            className={cx("sx-tabular px-2 py-2 text-right",
                              v === null ? "text-muted"
                                : v <= 0 ? "bg-bad-soft font-semibold text-bad-ink"
                                : cell?.belowMin ? "bg-warn-soft text-warn-ink" : "")}>
                            {v === null ? "—" : formatNumber(v)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <PasteDialog open={paste} onClose={() => setPaste(false)}
        onResolved={(parts) => { set({ parts: parts.join(","), list: "" }); setPaste(false); }} />

      <SaveDialog open={saving} onClose={() => setSaving(false)} parts={data?.parts ?? []}
        onSaved={(code) => { mutateSx("skus/lists"); set({ list: code, parts: "" }); setSaving(false); }} />

      <RecordDialog open={recording} onClose={() => setRecording(false)}
        rows={rows.filter((r) => r.known)} locations={data?.locations ?? []} />

      <ConfirmDialog
        open={deleting !== null}
        title="Delete this list?"
        message={deleting ? `"${deleting.name}" will be removed. The parts themselves are untouched.` : ""}
        confirmLabel="Delete"
        tone="danger"
        onConfirm={async () => {
          if (!deleting) return;
          await sxSend("POST", "skus/list/delete", { code: deleting.code });
          mutateSx("skus/lists");
          if (values.list === deleting.code) set({ list: "" });
          setDeleting(null);
        }}
        onClose={() => setDeleting(null)}
      />
    </PageShell>
  );
}

/* ------------------------------------------------------------- the paste */

/** A part written three ways — number, barcode and OEM reference — is one
 *  part, and the button should say so. */
const unique = (matched: Array<{ partNo: string }>) => [...new Set(matched.map((m) => m.partNo))];

function PasteDialog({ open, onClose, onResolved }: {
  open: boolean; onClose: () => void; onResolved: (parts: string[]) => void;
}) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{
    matched: Array<{ given: string; partNo: string; name: string; how: string }>;
    unmatched: string[]; given: number; truncated: string | null;
  } | null>(null);

  const go = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sxSend<typeof result>("POST", "skus/resolve", { text });
      setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be read.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={() => { setResult(null); setText(""); onClose(); }} size="lg"
      title="Paste part numbers"
      description="A column out of a spreadsheet, a list from an email, commas, tabs or new lines — all the same to it."
      footer={<>
        <Button variant="secondary" onClick={() => { setResult(null); setText(""); onClose(); }}>Cancel</Button>
        {result
          ? <Button onClick={() => { onResolved(unique(result.matched)); setResult(null); setText(""); }}
              disabled={result.matched.length === 0}>
              Track {unique(result.matched).length} part{unique(result.matched).length === 1 ? "" : "s"}
            </Button>
          : <Button onClick={go} loading={busy} disabled={!text.trim()}>Read them</Button>}
      </>}>
      <label className="block">
        <span className="mb-1 block text-[12.5px] font-medium">Part numbers</span>
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setResult(null); }}
          rows={8}
          placeholder={"FL-01001\nBR-01384\nLU-03939"}
          className="sx-focus w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[13px]"
        />
      </label>

      {result && (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-[13px]">
            <span className="font-semibold">{result.matched.length}</span> of {result.given} matched
            {unique(result.matched).length !== result.matched.length
              && `, ${unique(result.matched).length} separate parts`}.
            {result.truncated && <span className="ml-1 text-warn-ink">{result.truncated}</span>}
          </p>
          {result.matched.length > 0 && (
            <ul className="max-h-48 overflow-y-auto rounded-lg border border-line">
              {result.matched.map((m) => (
                <li key={m.given} className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-[12.5px] last:border-0">
                  <span className="min-w-0 truncate">{m.name}</span>
                  <span className="shrink-0 text-muted">{m.partNo} · by {m.how}</span>
                </li>
              ))}
            </ul>
          )}
          {result.unmatched.length > 0 && (
            <div>
              <p className="mb-1 text-[12.5px] font-medium text-warn-ink">
                {result.unmatched.length} we could not place
              </p>
              <div className="flex flex-wrap gap-1.5">
                {result.unmatched.map((u) => (
                  <span key={u} className="sx-chip bg-warn-soft text-warn-ink">{u}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
    </Modal>
  );
}

/* -------------------------------------------------------------- the save */

function SaveDialog({ open, onClose, parts, onSaved }: {
  open: boolean; onClose: () => void; parts: string[]; onSaved: (code: string) => void;
}) {
  const [name, setName] = React.useState("");
  const [note, setNote] = React.useState("");
  const [shared, setShared] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sxSend<{ code: string }>("POST", "skus/list", { name, note, parts, shared });
      onSaved(r.code);
      setName(""); setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be saved.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose}
      title="Save this as a list"
      description={`${parts.length} part${parts.length === 1 ? "" : "s"} will be saved under a name you can open again.`}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={save} loading={busy} disabled={!name.trim()}>Save</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)}
          placeholder="Al Noor fleet — quarterly order" />
        <TextField label="Note" hint="Optional" value={note} onChange={(e) => setNote(e.target.value)} />
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)}
            className="sx-focus h-4 w-4 rounded border-line" />
          Let everybody who can see this company open it
        </label>
      </div>
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
    </Modal>
  );
}

/* ------------------------------------------------ record several at once */

interface Draft { partNo: string; name: string; qty: number; reason: string; include: boolean }

function RecordDialog({ open, onClose, rows, locations }: {
  open: boolean; onClose: () => void; rows: TrackRow[];
  locations: Array<{ code: string; name: string; kind: string }>;
}) {
  const [branch, setBranch] = React.useState("");
  const [drafts, setDrafts] = React.useState<Draft[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setDone(null); setError(null);
    setBranch((b) => b || locations[0]?.code || "");
    setDrafts(rows.map((r) => ({
      partNo: r.partNo, name: r.name ?? r.partNo, qty: 1,
      reason: "no_stock",
      /* the ones already out are the ones somebody was turned away for */
      include: r.onHand !== null && r.onHand <= 0,
    })));
  }, [open, rows, locations]);

  const chosen = drafts.filter((d) => d.include);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sxSend<{ message: string; refused: Array<{ line: number; why: string }> }>(
        "POST", "skus/lost-sales",
        { branch, lines: chosen.map((d) => ({ partNo: d.partNo, qty: d.qty, reason: d.reason })) });
      mutateSx("skus/track");
      setDone(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be recorded.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg"
      title="Record what we turned away"
      description="Several lines at a time. One form per part is why the log has gaps — nobody fills in six of them."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        <Button onClick={save} loading={busy} disabled={chosen.length === 0 || !branch}>
          Record {chosen.length} line{chosen.length === 1 ? "" : "s"}
        </Button>
      </>}>
      <SelectField label="Which shop" value={branch} onChange={(e) => setBranch(e.target.value)}
        options={locations.map((l) => ({ value: l.code, label: l.name }))} />

      <ul className="mt-3 flex max-h-[22rem] flex-col gap-1.5 overflow-y-auto">
        {drafts.map((d, i) => (
          <li key={d.partNo}
            className={cx("flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2",
              d.include ? "border-brand-deep bg-brand-soft" : "border-line")}>
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" checked={d.include}
                onChange={(e) => setDrafts((xs) => xs.map((x, j) => j === i ? { ...x, include: e.target.checked } : x))}
                className="sx-focus h-4 w-4 shrink-0 rounded border-line" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium">{d.name}</span>
                <span className="block text-[11px] text-muted">{d.partNo}</span>
              </span>
            </label>
            <label className="flex items-center gap-1 text-[12px] text-muted">
              Qty
              <input type="number" min={1} value={d.qty}
                onChange={(e) => setDrafts((xs) => xs.map((x, j) => j === i ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x))}
                className="sx-focus w-16 rounded-lg border border-line bg-surface px-2 py-1 text-right text-[13px]" />
            </label>
            <select value={d.reason}
              onChange={(e) => setDrafts((xs) => xs.map((x, j) => j === i ? { ...x, reason: e.target.value } : x))}
              aria-label={`Why we could not supply ${d.name}`}
              className="sx-focus rounded-lg border border-line bg-surface px-2 py-1 text-[12.5px]">
              {REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </li>
        ))}
      </ul>

      {drafts.length === 0 && (
        <p className="mt-3 text-[13px] text-muted">Nothing in the set to record against.</p>
      )}
      {done && <p className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-[12.5px] text-good-ink">{done}</p>}
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
    </Modal>
  );
}
