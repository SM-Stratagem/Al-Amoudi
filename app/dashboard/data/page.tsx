"use client";
import * as React from "react";
import { Download, KeyRound, Link2, RefreshCw, Trash2, Undo2, Upload } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, CopyButton, DataTable, EmptyState, FileDropzone, KeyValueList,
  KeyValueRow, Modal, Num, RequirePermission, SelectField, Skeleton, Stat, StatusPill, Stepper,
  Tabs, TextField, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend, sxUpload, sxUrl } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatBytes, formatDateShort, formatMoney, formatMonth, formatNumber, relativeTime } from "@/lib/sx/format";

export default function DataPage() {
  return <RequirePermission anyOf={["data.upload", "data.manage", "export"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values, set } = useParams(["tab", "source", "id"]);
  return (
    <PageShell
      title="Data Centre"
      section="Data"
      subtitle="Where every figure came in, and what is still missing."
      explain={
        <>
          Nothing is imported without a <strong>preview</strong> first, and nothing is imported
          twice: a file we have already taken is recognised by its fingerprint and refused.
          Every import can be undone. Only an exact part number or barcode matches on its own;
          everything else is a suggestion for a person to approve.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Data Centre views" tabs={[
        { key: "feeds", label: "Feeds" },
        { key: "trust", label: "Check the figures" },
        { key: "upload", label: "Upload", hidden: !can("data.upload") },
        { key: "erp", label: "Wisdom", hidden: !can("data.manage") },
        { key: "quarantine", label: "Quarantine", hidden: !can("data.manage") },
        { key: "unmatched", label: "Unmatched items", hidden: !can("data.manage") },
        { key: "history", label: "History", hidden: !can("data.manage") },
        { key: "export", label: "Export", hidden: !can("export") },
      ]}>
        {(tab) =>
          tab === "trust" ? <TrustTab canEnter={can("data.manage")} />
          : tab === "upload" ? <UploadTab />
          : tab === "erp" ? <WisdomTab onQuarantine={() => set({ tab: "quarantine" })} />
          : tab === "quarantine" ? <QuarantineTab />
          : tab === "unmatched" ? <Unmatched />
          : tab === "history" ? <History />
          : tab === "export" ? <ExportTab />
          : <Feeds source={values.source} onSource={(v) => set({ source: v })} />
        }
      </Tabs>
    </PageShell>
  );
}

const STATE_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = {
  received: "good", bulk: "good", late: "warn", missing: "bad",
  not_due: "neutral", not_started: "neutral", quiet: "neutral",
};
const STATE_LABEL: Record<string, string> = {
  received: "Received", bulk: "Bulk load", late: "Late", missing: "Missing",
  not_due: "Not due", not_started: "Not started", quiet: "No activity",
};

function Feeds({ source, onSource }: { source: string; onSource: (v: string) => void }) {
  const { data, loading } = useSx<{
    months: string[]; sources: string[]; source: string | null;
    grid: Array<{ code: string; name: string; kind: string; region: string | null;
      cells: Array<{ month: string; state: string; receivedOn: string | null; rowsIn: number | null }> }>;
    counts: Record<string, number>; total: number; asOf: string;
  }>("data/feeds", { source });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Received" value={<Num value={data?.counts?.received ?? 0} />} loading={loading} />
        <Stat label="Late" value={<Num value={data?.counts?.late ?? 0} />} loading={loading}
          status={(data?.counts?.late ?? 0) > 0 ? "warn" : "good"} />
        <Stat label="Missing" value={<Num value={data?.counts?.missing ?? 0} />} loading={loading}
          status={(data?.counts?.missing ?? 0) > 0 ? "bad" : "good"} />
        <Stat label="Never started" value={<Num value={data?.counts?.not_started ?? 0} />} loading={loading} />
      </div>

      <div className="sx-card mb-4 flex flex-wrap gap-1.5 p-3">
        <Button size="sm" variant={source ? "secondary" : "primary"} onClick={() => onSource("")}>Every source</Button>
        {(data?.sources ?? []).map((s) => (
          <Button key={s} size="sm" variant={source === s ? "primary" : "secondary"} onClick={() => onSource(s)}>
            {s === "erp" ? "ERP" : s === "crm" ? "CRM" : s[0].toUpperCase() + s.slice(1)}
          </Button>
        ))}
      </div>

      <Card title="Every source, every month" subtitle="Twenty-four months across each location" padding="none">
        {loading ? <div className="p-4"><Skeleton className="h-64" /></div> : (
          <div className="sx-scroll-x">
            <table className="w-full border-collapse text-[12px]">
              <caption className="sx-sr">Feed calendar by location and month</caption>
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-line">
                  <th scope="col" className="sticky left-0 bg-surface px-3 py-2 text-left font-semibold">Location</th>
                  {(data?.months ?? []).map((m) => (
                    <th key={m} scope="col" className="whitespace-nowrap px-1 py-2 text-center font-semibold">
                      {formatMonth(m)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(data?.grid ?? []).map((row) => (
                  <tr key={row.code} className="border-b border-line last:border-0">
                    <th scope="row" className="sticky left-0 whitespace-nowrap bg-surface px-3 py-1.5 text-left font-medium">
                      {row.name}
                    </th>
                    {row.cells.map((c) => (
                      <td key={c.month} className="px-1 py-1.5 text-center">
                        <span
                          title={`${STATE_LABEL[c.state]}${c.receivedOn ? ` on ${c.receivedOn}` : ""}${c.rowsIn ? ` · ${formatNumber(c.rowsIn)} rows` : ""}`}
                          className={cx("mx-auto block h-4 w-4 rounded-sm",
                            c.state === "received" || c.state === "bulk" ? "bg-good"
                            : c.state === "late" ? "bg-warn"
                            : c.state === "missing" ? "bg-bad"
                            : "bg-cream")}
                        />
                        <span className="sx-sr">{row.name}, {formatMonth(c.month)}: {STATE_LABEL[c.state]}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap gap-3 border-t border-line px-3 py-2">
          {Object.entries(STATE_LABEL).map(([k, label]) => (
            <span key={k} className="flex items-center gap-1.5 text-[12px] text-muted">
              <span className={cx("h-3 w-3 rounded-sm",
                k === "received" || k === "bulk" ? "bg-good" : k === "late" ? "bg-warn" : k === "missing" ? "bg-bad" : "bg-cream")} />
              {label}
            </span>
          ))}
        </div>
      </Card>
      <AsOfChip asOf={data?.asOf} source="computed" className="mt-3" />
    </>
  );
}

/* What a table can load: the kinds the Wisdom pipeline publishes. Anything
   else would report rows taken while writing none. */
const IMPORT_KINDS = [
  ["sales", "Sales and credit note lines"], ["stock", "Stock on hand"],
  ["movements", "Stock movements (receipts, issues, transfers)"], ["parts", "The part master"],
  ["customers", "Customers"], ["suppliers", "Suppliers"],
];

function UploadTab() {
  const [kind, setKind] = React.useState("sales");
  const [dateFormat, setDateFormat] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [rows, setRows] = React.useState<Array<Record<string, string>>>([]);
  const [step, setStep] = React.useState(0);
  const [preview, setPreview] = React.useState<null | {
    rowsIn: number; wouldAccept: number; wouldReject: number;
    wouldPublish?: number; wouldBeUnchanged?: number; problemsTotal?: number;
    problems: Array<{ row: number; why: string }>;
    unknownParts: string[]; unknownLocations: string[]; message: string;
    spellings?: Array<{ given: string; existing: string; rows: number[]; why: string }>;
    spellingsNote?: string | null;
    /* What the file holds, where the lists above stop at 50. */
    unknownPartsTotal?: number; spellingsTotal?: number;
    alreadyImported?: boolean; importId?: number;
  }>(null);
  const [busy, setBusy] = React.useState(false);
  const [applied, setApplied] = React.useState<string | null>(null);

  const steps = [
    { key: "file", label: "Choose a file" },
    { key: "dates", label: "How dates are written" },
    { key: "check", label: "Check" },
    { key: "import", label: "Import" },
  ];

  /* A company report or the reward workbook: read on the server, previewed,
     and only loaded when somebody presses the button. */
  const [report, setReport] = React.useState<null | {
    kind: string; label: string; filename: string;
    preview?: Array<[string, string]>; findings?: string[]; replaces?: string;
    applied?: boolean; summary?: Array<[string, string]>; note?: string | null;
  }>(null);

  const readFile = async (f: File) => {
    /* Every file is read on the server, CSV included: it handles quoted commas and reads the whole file. */
    {
      setBusy(true);
      try {
        const out = await sxUpload<{
          kind: string; label: string; filename: string;
          preview?: Array<[string, string]>; findings?: string[]; replaces?: string;
          rows?: Array<Record<string, string>>; total?: number; note?: string | null;
        }>("data/upload", f);
        setFile(f);
        if (out.kind === "table") {
          if (!out.rows || out.rows.length === 0) { toast.error("That sheet has a header but no rows."); return; }
          setRows(out.rows);
          if (out.note) toast.info(out.note);
          setStep(1);
        } else {
          setReport(out);
        }
      } catch (e) { toast.error(errorMessage(e)); }
      finally { setBusy(false); }
    }
  };

  /* The server takes PART rows a time; a bigger file goes in parts, one after
     another, each its own import (so each can be undone). */
  const PART = 5000;
  const parts = React.useMemo(() => {
    const out: Array<{ at: number; rows: Array<Record<string, string>>; filename: string | undefined }> = [];
    const n = Math.max(1, Math.ceil(rows.length / PART));
    for (let i = 0; i < n; i++) {
      out.push({ at: i * PART, rows: rows.slice(i * PART, (i + 1) * PART), filename: n > 1 && file ? `${file.name} (part ${i + 1} of ${n})` : file?.name });
    }
    return out;
  }, [rows, file]);
  const [progress, setProgress] = React.useState<string | null>(null);

  const check = async () => {
    setBusy(true);
    try {
      type P = NonNullable<typeof preview>;
      let all: P | null = null;
      for (const [i, part] of parts.entries()) {
        if (parts.length > 1) setProgress(`Checking part ${i + 1} of ${parts.length}`);
        const out = await sxSend<P>("POST", "data/import", { kind, filename: part.filename, rows: part.rows, dateFormat, apply: false });
        if (out.alreadyImported) { if (parts.length === 1) all = out; continue; }
        const problems = out.problems.map((p) => ({ ...p, row: p.row + part.at }));
        if (!all) { all = { ...out, problems }; continue; }
        const sum = (a?: number, b?: number) => (a ?? 0) + (b ?? 0);
        const unknownParts = [...new Set([...all.unknownParts, ...out.unknownParts])];
        all = {
          ...all,
          rowsIn: all.rowsIn + out.rowsIn, wouldAccept: all.wouldAccept + out.wouldAccept, wouldReject: all.wouldReject + out.wouldReject,
          wouldPublish: sum(all.wouldPublish, out.wouldPublish), wouldBeUnchanged: sum(all.wouldBeUnchanged, out.wouldBeUnchanged),
          problemsTotal: sum(all.problemsTotal ?? all.problems.length, out.problemsTotal ?? out.problems.length),
          problems: [...all.problems, ...problems].slice(0, 50),
          unknownParts: unknownParts.slice(0, 50), unknownPartsTotal: unknownParts.length,
          unknownLocations: [...new Set([...all.unknownLocations, ...out.unknownLocations])],
          spellings: [...(all.spellings ?? []), ...(out.spellings ?? [])].slice(0, 50),
          spellingsTotal: sum(all.spellingsTotal ?? all.spellings?.length, out.spellingsTotal ?? out.spellings?.length),
        };
      }
      setPreview(all ?? { rowsIn: rows.length, wouldAccept: 0, wouldReject: 0, problems: [], unknownParts: [], unknownLocations: [],
        alreadyImported: true, message: "Every part of this file has already been imported. Nothing has been changed." });
      setStep(2);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); setProgress(null); }
  };

  const apply = async () => {
    setBusy(true);
    let done = 0;
    try {
      let last: { message: string; spellingsNote?: string | null } | null = null;
      for (const [i, part] of parts.entries()) {
        if (parts.length > 1) setProgress(`Loading part ${i + 1} of ${parts.length}`);
        last = await sxSend<{ message: string; spellingsNote?: string | null }>("POST", "data/import",
          { kind, filename: part.filename, rows: part.rows, dateFormat, apply: true }, { idempotencyKey: true });
        done++;
      }
      setApplied(last?.spellingsNote ?? null);
      toast.success(parts.length > 1 ? `All ${parts.length} parts loaded (${formatNumber(rows.length)} rows).` : last?.message ?? "Loaded.");
      mutateSx("data");
      setStep(3);
    } catch (e) {
      /* Say how far it got: the parts already in stay in, and loading the file again skips them. */
      toast.error(parts.length > 1 ? `${errorMessage(e)} ${done} of ${parts.length} parts are in; load the file again to carry on.` : errorMessage(e));
      mutateSx("data");
    }
    finally { setBusy(false); setProgress(null); }
  };

  const loadReport = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const out = await sxUpload<NonNullable<typeof report>>("data/upload", file, { apply: "1" });
      setReport(out);
      toast.success(`${out.label} loaded.`);
      mutateSx("");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const reset = () => { setStep(0); setFile(null); setRows([]); setPreview(null); setApplied(null); setReport(null); };

  if (report) {
    const rowsOf = report.applied ? report.summary : report.preview;
    return (
      <div className="mx-auto max-w-3xl">
        <Card title={report.applied ? `Loaded: ${report.label}` : report.label}
          subtitle={report.applied ? report.filename : `${report.filename} · nothing has been loaded yet`}>
          <KeyValueList>
            {(rowsOf ?? []).map(([k, v]) => <KeyValueRow key={k} label={k}>{v}</KeyValueRow>)}
          </KeyValueList>
          {!report.applied && (report.findings?.length ?? 0) > 0 && (
            <div className="mt-3">
              <p className="mb-1.5 text-[12px] font-semibold">What is wrong with the sheet itself</p>
              <ul className="list-disc space-y-1 pl-5 text-[12px]">
                {report.findings!.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </div>
          )}
          {report.applied && report.note && (
            <p className="mt-3 rounded-lg bg-info-soft px-3 py-2 text-[12px] text-info-ink">{report.note}</p>
          )}
          {!report.applied && report.replaces && (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">{report.replaces}</p>
          )}
          <div className="mt-4 flex gap-2">
            {report.applied ? (
              <Button variant="primary" onClick={reset}>Upload another</Button>
            ) : (
              <>
                <Button onClick={reset}>Cancel</Button>
                <Button variant="primary" loading={busy} icon={Upload} onClick={loadReport}>Load it</Button>
              </>
            )}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <Card className="mb-4"><Stepper steps={steps} current={step} /></Card>

      {step === 0 && (
        <Card title="Choose what you are uploading">
          <SelectField label="What kind of data?" value={kind} onChange={(e) => setKind(e.target.value)}
            className="mb-4" options={IMPORT_KINDS.map(([v, l]) => ({ value: v, label: l }))} />
          <FileDropzone onFile={readFile} accept={[".xlsx", ".xls", ".csv"]} maxSizeMB={20} />
          {busy && <p className="mt-2 text-[12px] text-muted">Reading the file&hellip;</p>}
          <p className="mt-3 text-[12px] text-muted">
            An Excel workbook (.xlsx or .xls) or a UTF-8 CSV with a header row. A company report the
            system knows &mdash; Al Amoudi&rsquo;s in-out ledger or sales report, or the staff reward
            workbook &mdash; is recognised by what is in it and loaded as that, after a preview.
            Anything else is read as a table of rows. Dates and identifiers must keep their original
            form &mdash; a spreadsheet can quietly reformat a part number into a number.
          </p>
        </Card>
      )}

      {step === 1 && (
        <Card title="How are the dates written?"
          subtitle="We never guess this. A date read the wrong way round puts a whole month in the wrong place.">
          <SelectField label="Date format" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}
            placeholder="Choose one"
            options={[
              { value: "YYYY-MM-DD", label: "2026-03-28 (year first)" },
              { value: "DD/MM/YYYY", label: "28/03/2026 (day first)" },
              { value: "MM/DD/YYYY", label: "03/28/2026 (month first)" },
              { value: "none", label: "There are no dates in this file" },
            ]} />
          <div className="mt-4 flex gap-2">
            <Button onClick={() => setStep(0)}>Back</Button>
            <Button variant="primary" disabled={!dateFormat} loading={busy} onClick={check}>Check the file</Button>
            {progress && <span role="status" className="text-[12px] text-muted">{progress}</span>}
          </div>
          <p className="mt-3 text-[12px] text-muted">
            {formatNumber(rows.length)} rows read from {file?.name} ({formatBytes(file?.size ?? 0)}).
          </p>
        </Card>
      )}

      {step === 2 && preview && (
        <Card title="What would happen" subtitle="Nothing has been imported yet.">
          {preview.alreadyImported ? (
            <EmptyState title="We have already taken this file"
              description={preview.message} />
          ) : (
            <>
              <KeyValueList>
                <KeyValueRow label="Rows in the file" mono>{formatNumber(preview.rowsIn)}</KeyValueRow>
                <KeyValueRow label="Would go in" mono>{formatNumber(preview.wouldPublish ?? preview.wouldAccept)}</KeyValueRow>
                {(preview.wouldBeUnchanged ?? 0) > 0 && (
                  <KeyValueRow label="Already held exactly as written" mono>{formatNumber(preview.wouldBeUnchanged!)}</KeyValueRow>
                )}
                <KeyValueRow label="Would be held back" mono>
                  <span className={cx(preview.wouldReject > 0 && "font-semibold text-bad-ink")}>
                    {formatNumber(preview.wouldReject)}
                  </span>
                </KeyValueRow>
                <KeyValueRow label="Codes we cannot match" mono>{formatNumber(preview.unknownParts.length)}</KeyValueRow>
              </KeyValueList>

              {preview.problems.length > 0 && (
                <div className="mt-3">
                  <p className="mb-1.5 text-[12px] font-semibold">
                    Rows that would be held back{(preview.problemsTotal ?? 0) > preview.problems.length
                      ? ` (the first ${preview.problems.length} of ${formatNumber(preview.problemsTotal!)})` : ""}
                  </p>
                  <ul className="max-h-40 overflow-y-auto rounded-lg border border-line text-[12px]">
                    {preview.problems.map((p) => (
                      <li key={p.row} className="border-b border-line px-2 py-1 last:border-0">
                        Row {p.row}: {p.why}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {(preview.spellings?.length ?? 0) > 0 && (
                <div className="mt-3">
                  <p className="mb-1.5 text-[12px] font-semibold">
                    Codes we already hold, written differently
                  </p>
                  <ul className="max-h-40 overflow-y-auto rounded-lg border border-line text-[12px]">
                    {preview.spellings!.map((m) => (
                      <li key={m.given} className="border-b border-line px-2 py-1 last:border-0">
                        <span className="font-mono">{m.given}</span>
                        {" \u2192 "}
                        <span className="font-mono font-semibold">{m.existing}</span>
                        {m.rows.length > 0 && (
                          <span className="text-muted">
                            {" "}&middot; row{m.rows.length === 1 ? " " : "s "}
                            {m.rows.slice(0, 6).join(", ")}
                            {m.rows.length > 6 ? ` and ${m.rows.length - 6} more` : ""}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {(preview.spellingsTotal ?? 0) > preview.spellings!.length && (
                    <p className="mt-1 text-[12px] text-muted">
                      The first {preview.spellings!.length} of {preview.spellingsTotal} are listed here.
                      All of them go on the list.
                    </p>
                  )}
                  {preview.spellingsNote && (
                    <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
                      {preview.spellingsNote}
                    </p>
                  )}
                </div>
              )}

              {preview.unknownParts.length > 0 && (
                <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
                  {preview.unknownPartsTotal ?? preview.unknownParts.length} codes do not match a part we hold. They will be put on
                  the Unmatched items list for somebody to match. Their rows wait in Quarantine and count
                  nowhere until the code is matched and the rows retried.
                </p>
              )}

              <div className="mt-4 flex gap-2">
                <Button onClick={() => setStep(1)}>Back</Button>
                <Button variant="primary" loading={busy} icon={Upload} onClick={apply}>Import it</Button>
                {progress && <span role="status" className="text-[12px] text-muted">{progress}</span>}
              </div>
            </>
          )}
        </Card>
      )}

      {step === 3 && (
        <Card title="Imported">
          <EmptyState title="The file has been imported"
            description="You can undo it from the History tab at any time."
            action={<Button variant="primary" onClick={reset}>
              Upload another
            </Button>} />
          {applied && (
            <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
              Codes we already hold, written differently: {applied}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}

interface WisdomStatus {
  connector: { key: string; label: string; status: string; lastRunAt: number | null; lastReason: string | null } | null;
  endpoint: string; staleHours: number; limits: { rows: number; bytes: number };
  kinds: Array<{ kind: string; label: string; lastSuccessAt: number | null; lastRows: number | null; cursor: string | null;
    stale: boolean | null; held: number;
    lastRun: { at: number; outcome: string | null; rowsIn: number | null; published: number | null; quarantined: number | null; reason: string | null } | null }>;
  stores: Array<{ code: string; name: string; company: string; kind: string; erpCode: string | null;
    lastSyncAt: number | null; stale: boolean | null }>;
  companies: Array<{ code: string; name: string; wisdomId: string | null }>;
  quarantine: { total: number; byReason: Array<{ reason: string; kind: string; n: number; example: string }> };
  runs: Array<{ id: number; kind: string; batchId: string | null; startedAt: number; rowsIn: number | null; published: number | null;
    unchanged: number | null; quarantined: number | null; durationMs: number | null; outcome: string | null; reason: string | null }>;
  keys: Array<{ id: number; name: string; prefix: string; createdAt: number; createdBy: string | null; lastUsedAt: number | null; uses: number; state: string }>;
  canManageKeys: boolean;
}

const OUTCOME_TONE: Record<string, "good" | "warn" | "bad" | "neutral"> = {
  published: "good", unchanged: "neutral", empty: "neutral", partial: "warn", quarantined: "bad", failed: "bad", running: "neutral",
};

/** Wisdom's last sync for one kind or store, or the honest "never". */
function SyncCell({ at, stale }: { at: number | null; stale: boolean | null }) {
  if (!at) return <span className="text-muted">Never</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {relativeTime(at)}
      {stale && <StatusPill tone="warn" label="Out of date" />}
    </span>
  );
}

/** A code typed into a table row and saved on its own. */
function CodeEdit({ value, label, placeholder, onSave }: {
  value: string | null; label: string; placeholder: string; onSave: (v: string) => Promise<void>;
}) {
  const [v, setV] = React.useState(value ?? "");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setV(value ?? ""); }, [value]);
  const dirty = v.trim() !== (value ?? "");
  return (
    <span className="flex items-center gap-1.5">
      <input value={v} onChange={(e) => setV(e.target.value)} aria-label={label} placeholder={placeholder} maxLength={40}
        className="sx-focus min-h-[36px] w-28 rounded-lg border border-line-strong bg-surface px-2 font-mono text-[12px]" />
      {dirty && (
        <Button size="sm" loading={busy} onClick={async () => {
          setBusy(true);
          try { await onSave(v.trim()); } finally { setBusy(false); }
        }}>Save</Button>
      )}
    </span>
  );
}

function WisdomTab({ onQuarantine }: { onQuarantine: () => void }) {
  const { data, loading } = useSx<WisdomStatus>("ingest/status");
  const { data: erp } = useSx<{ setupSteps: string[]; note: string }>("data/erp");
  const [hours, setHours] = React.useState("");
  const [keyName, setKeyName] = React.useState("Wisdom reader");
  const [token, setToken] = React.useState<string | null>(null);
  const [revoking, setRevoking] = React.useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (data) setHours(String(data.staleHours)); }, [data]);
  const manage = data?.canManageKeys ?? false;
  const refresh = () => { mutateSx("ingest"); mutateSx("data/erp"); };

  const send = async (method: "POST" | "PUT", path: string, body: unknown) => {
    try {
      const out = await sxSend<{ message: string; token?: string }>(method, path, body, method === "POST" ? { idempotencyKey: true } : undefined);
      toast.success(out.message);
      refresh();
      return out;
    } catch (e) { toast.error(errorMessage(e)); return null; }
  };

  const liveKeys = (data?.keys ?? []).filter((k) => k.state === "live");
  const held = data?.quarantine.total ?? 0;

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Wisdom connection" subtitle={data?.connector?.label ?? "Wisdom 9 ERP (Versatile)"}>
        {loading ? <Skeleton className="h-32" /> : (
          <>
            <div className="mb-3 flex flex-wrap gap-2">
              <StatusPill kind="connector" status={data?.connector?.status ?? "unconfigured"} />
              <StatusPill tone="good" label="Read only" />
              {held > 0 && <StatusPill tone="warn" label={`${formatNumber(held)} held back`} />}
            </div>
            <KeyValueList>
              <KeyValueRow label="Last batch">
                {data?.connector?.lastRunAt ? relativeTime(data.connector.lastRunAt) : <span className="text-muted">Never</span>}
              </KeyValueRow>
              <KeyValueRow label="What happened">{data?.connector?.lastReason ?? "—"}</KeyValueRow>
              <KeyValueRow label="Address the reader sends to" mono>
                <span className="flex flex-wrap items-center gap-1.5 break-all">
                  {data?.endpoint}
                  {data?.endpoint && <CopyButton value={data.endpoint} />}
                </span>
              </KeyValueRow>
              <KeyValueRow label="Limits per batch" mono>
                {data ? `${formatNumber(data.limits.rows)} rows, ${formatBytes(data.limits.bytes)}` : "—"}
              </KeyValueRow>
            </KeyValueList>
            {erp?.note && <p className="mt-3 rounded-lg bg-info-soft px-3 py-2 text-[12px] text-info-ink">{erp.note}</p>}
            {manage && (
              <div className="mt-3 flex items-end gap-2">
                <TextField label="Call it out of date after (hours)" type="number" min={1} max={336} value={hours}
                  onChange={(e) => setHours(e.target.value)} className="w-56"
                  hint="Applies to every kind and every store." />
                <Button disabled={!hours || hours === String(data?.staleHours)} onClick={() =>
                  send("PUT", "ingest/settings", { staleHours: Number(hours) })}>Save</Button>
              </div>
            )}
          </>
        )}
      </Card>

      <Card title="Setting it up" subtitle="Full details are in docs/WISDOM-CONNECT.md">
        <ol className="flex flex-col gap-2">
          {(erp?.setupSteps ?? []).map((s, i) => (
            <li key={i} className="flex gap-2 text-[13px]">
              <span className="sx-tabular flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cream text-[11px] font-bold">
                {i + 1}
              </span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
      </Card>

      <Card title="What Wisdom sends" subtitle="Each kind, and when it last arrived" padding="none" className="xl:col-span-2">
        <DataTable caption="Wisdom kinds" className="border-0 shadow-none"
          columns={[
            { key: "label", header: "Kind", priority: 0, render: (r) => r.label },
            { key: "lastSuccessAt", header: "Last sync", priority: 1, render: (r) => <SyncCell at={r.lastSuccessAt} stale={r.stale} /> },
            { key: "lastRows", header: "Rows", priority: 2, numeric: true, render: (r) => <Num value={r.lastRows} /> },
            { key: "held", header: "Held back", priority: 3, numeric: true,
              render: (r) => <span className={cx(r.held > 0 && "font-semibold text-warn-ink")}>{formatNumber(r.held)}</span> },
            { key: "outcome", header: "Last batch", priority: 4,
              render: (r) => r.lastRun?.outcome
                ? <StatusPill tone={OUTCOME_TONE[r.lastRun.outcome] ?? "neutral"} label={r.lastRun.outcome} />
                : <span className="text-muted">—</span> },
            { key: "cursor", header: "Read up to", priority: 5,
              render: (r) => <span className="font-mono text-[12px] text-muted">{r.cursor ?? "—"}</span> },
          ] as Array<Column<WisdomStatus["kinds"][number]>>}
          rows={data?.kinds} rowKey={(r) => r.kind} loading={loading} />
      </Card>

      <Card title="Held back" subtitle="Rows that did not go in, grouped by why"
        actions={held > 0 ? (
          <span className="flex gap-2">
            <Button size="sm" icon={RefreshCw} loading={busy} onClick={async () => {
              setBusy(true);
              await send("POST", "ingest/retry", { connector: "wisdom" });
              mutateSx("ingest/quarantine");
              setBusy(false);
            }}>Retry all</Button>
            <Button size="sm" onClick={onQuarantine}>See them</Button>
          </span>
        ) : undefined}>
        {loading ? <Skeleton className="h-24" /> : held === 0 ? (
          <EmptyState title="Nothing held back" description="Every row Wisdom has sent went in." />
        ) : (
          <ul className="flex flex-col gap-1.5">
            {data!.quarantine.byReason.map((r) => (
              <li key={`${r.kind}|${r.reason}`} className="flex items-start justify-between gap-3 rounded-lg border border-line px-3 py-2 text-[13px]">
                <span className="min-w-0">
                  <span className="block font-medium">{r.reason}</span>
                  <span className="block truncate text-[12px] text-muted" title={r.example}>{r.kind} · {r.example}</span>
                </span>
                <span className="sx-tabular shrink-0 font-semibold">{formatNumber(r.n)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Reader keys" subtitle="What the reader on Al Amoudi's network signs in with">
        {!manage ? (
          <p className="text-[13px] text-muted">Somebody who can change settings makes and withdraws these keys.</p>
        ) : (
          <>
            <div className="mb-3 flex items-end gap-2">
              <TextField label="Name the key" value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={80} className="flex-1" />
              <Button variant="primary" icon={KeyRound} disabled={!keyName.trim()} loading={busy} onClick={async () => {
                setBusy(true);
                const out = await send("POST", "ingest/key", { name: keyName.trim() });
                setBusy(false);
                if (out?.token) setToken(out.token);
              }}>Make a key</Button>
            </div>
            <p className="mb-3 text-[12px] text-muted">
              A key can send Wisdom batches and nothing else. It writes only to the companies you can see,
              and stops working if you lose access to the Data Centre.
            </p>
          </>
        )}
        <ul className="flex flex-col gap-1.5">
          {(data?.keys ?? []).length === 0 && !loading && <li className="text-[13px] text-muted">No key has been made yet.</li>}
          {(data?.keys ?? []).map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-[13px]">
              <span className="min-w-0">
                <span className="block font-medium">{k.name}</span>
                <span className="block text-[12px] text-muted">
                  <span className="font-mono">{k.prefix}…</span> · made {relativeTime(k.createdAt)}{k.createdBy ? ` by ${k.createdBy}` : ""}
                  {" · "}{k.lastUsedAt ? `last used ${relativeTime(k.lastUsedAt)}` : "never used"}
                </span>
              </span>
              {k.state === "live"
                ? manage && <Button size="sm" onClick={() => setRevoking({ id: k.id, name: k.name })}>Withdraw</Button>
                : <StatusPill tone="neutral" label={k.state === "revoked" ? "Withdrawn" : "Expired"} />}
            </li>
          ))}
        </ul>
        {manage && liveKeys.length > 1 && (
          <p className="mt-2 text-[12px] text-muted">More than one key works. Withdraw any the reader no longer uses.</p>
        )}
      </Card>

      <Card title="Stores" subtitle="Wisdom's store code for each of ours, and when each last synced" padding="none" className="xl:col-span-2">
        <DataTable caption="Stores and their Wisdom codes" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Store", priority: 0, render: (r) => <span className="block">
              <span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.code} · {r.company}</span></span> },
            { key: "erpCode", header: "Wisdom code", priority: 1,
              render: (r) => manage
                ? <CodeEdit value={r.erpCode} label={`Wisdom code for ${r.name}`} placeholder={r.code}
                    onSave={async (v) => { await send("PUT", "ingest/store-code", { code: r.code, erpCode: v }); }} />
                : <span className="font-mono">{r.erpCode ?? <span className="text-muted">Same as ours</span>}</span> },
            { key: "lastSyncAt", header: "Last sync", priority: 2, render: (r) => <SyncCell at={r.lastSyncAt} stale={r.stale} /> },
          ] as Array<Column<WisdomStatus["stores"][number]>>}
          rows={data?.stores} rowKey={(r) => r.code} loading={loading} pageSize={15}
          empty={{ title: "No stores to show", description: "You do not have access to any store." }} />
        <p className="border-t border-line px-3 py-2 text-[12px] text-muted">
          A store with no Wisdom code is matched on its own code. Wisdom&rsquo;s codes repeat between companies,
          so each is looked up within its company.
        </p>
      </Card>

      <Card title="Companies" subtitle="Wisdom's company id for each of ours" padding="none">
        <DataTable caption="Companies and their Wisdom ids" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Company", priority: 0, render: (r) => <span className="block">
              <span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.code}</span></span> },
            { key: "wisdomId", header: "Wisdom id", priority: 1,
              render: (r) => manage
                ? <CodeEdit value={r.wisdomId} label={`Wisdom id for ${r.name}`} placeholder={r.code}
                    onSave={async (v) => { await send("PUT", "ingest/company-code", { code: r.code, wisdomId: v }); }} />
                : <span className="font-mono">{r.wisdomId ?? <span className="text-muted">Same as ours</span>}</span> },
          ] as Array<Column<WisdomStatus["companies"][number]>>}
          rows={data?.companies} rowKey={(r) => r.code} loading={loading} />
      </Card>

      <Card title="Batches" subtitle="The last 25 Wisdom sent" padding="none">
        <DataTable caption="Wisdom batches" className="border-0 shadow-none"
          columns={[
            { key: "kind", header: "Kind", priority: 0, render: (r) => r.kind },
            { key: "startedAt", header: "When", priority: 1, render: (r) => relativeTime(r.startedAt) },
            { key: "published", header: "In", priority: 2, numeric: true, render: (r) => <Num value={r.published} /> },
            { key: "quarantined", header: "Held", priority: 3, numeric: true, render: (r) => <Num value={r.quarantined} /> },
            { key: "outcome", header: "Outcome", priority: 4,
              render: (r) => <StatusPill tone={OUTCOME_TONE[r.outcome ?? ""] ?? "neutral"} label={r.outcome ?? "—"} /> },
          ] as Array<Column<WisdomStatus["runs"][number]>>}
          rows={data?.runs} rowKey={(r) => r.id} loading={loading} pageSize={10}
          empty={{ title: "Wisdom has not sent anything yet",
            description: "Batches show here as soon as the reader starts sending." }} />
      </Card>

      <Modal open={token !== null} onClose={() => setToken(null)} title="Your new key"
        description="Copy it into the reader's configuration now. It is not kept, and cannot be shown again."
        footer={<Button variant="primary" onClick={() => setToken(null)}>I have copied it</Button>}>
        <div className="flex flex-wrap items-center gap-2">
          <code className="break-all rounded-lg bg-cream px-2 py-1.5 font-mono text-[12px]">{token}</code>
          {token && <CopyButton value={token} />}
        </div>
      </Modal>

      <ConfirmDialog open={revoking !== null} onClose={() => setRevoking(null)}
        title="Withdraw this key" tone="danger" confirmLabel="Withdraw it"
        message={`"${revoking?.name}" stops working at once. The reader cannot send until it has a new key.`}
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("POST", "ingest/key/revoke", { id: revoking?.id });
          toast.success(out.message);
          refresh();
        }} />
    </div>
  );
}

interface HeldRow {
  id: number; connector: string; importId: number | null; kind: string; row: number | null; reason: string | null;
  company: string | null; location: string | null; receivedAt: number; payload: unknown;
}

function QuarantineTab() {
  const [kind, setKind] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [q, setQ] = React.useState("");
  const { data, loading } = useSx<{ rows: HeldRow[]; total: number }>("ingest/quarantine",
    { kind: kind || undefined, connector: from || undefined, q: q || undefined, limit: 100 });
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [dismissing, setDismissing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const retry = async (ids: number[] | null) => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "ingest/retry",
        ids ? { ids } : { kind: kind || undefined, connector: from || undefined }, { idempotencyKey: true });
      toast.success(out.message);
      setSelected(new Set());
      mutateSx("ingest");
      mutateSx("data/unmatched");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
        A row is held back when it cannot go in as sent: a store or item we do not know, a value that is not a number.
        Fix what the reason names &mdash; set the store&rsquo;s Wisdom code, match the item &mdash; then retry.
        Nothing here counts anywhere until it goes in.
      </p>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SelectField label="Kind" value={kind} onChange={(e) => { setKind(e.target.value); setSelected(new Set()); }}
          className="md:w-48" options={[{ value: "", label: "Every kind" }, ...QUARANTINE_KINDS.map((k) => ({ value: k, label: k }))]} />
        <SelectField label="From" value={from} onChange={(e) => { setFrom(e.target.value); setSelected(new Set()); }}
          className="md:w-40" options={[{ value: "", label: "Wisdom and files" }, { value: "wisdom", label: "Wisdom" }, { value: "file", label: "Uploaded files" }]} />
        <TextField label="Search the reasons and rows" value={q} onChange={(e) => setQ(e.target.value)} className="flex-1" />
        <Button icon={RefreshCw} loading={busy} disabled={selected.size === 0} onClick={() => retry([...selected])}>
          Retry {selected.size || ""}
        </Button>
        <Button icon={RefreshCw} loading={busy} disabled={(data?.total ?? 0) === 0} onClick={() => retry(null)}>
          Retry all shown
        </Button>
        <Button icon={Trash2} disabled={selected.size === 0} onClick={() => setDismissing(true)}>Dismiss</Button>
      </div>
      <DataTable caption="Rows held back"
        columns={[
          { key: "__pick", header: "", width: "40px",
            render: (r) => (
              <input type="checkbox" className="sx-focus" aria-label={`Select row ${r.row ?? r.id}`}
                checked={selected.has(r.id)}
                onChange={() => setSelected((s) => {
                  const n = new Set(s);
                  if (n.has(r.id)) n.delete(r.id); else n.add(r.id);
                  return n;
                })} />
            ) },
          { key: "reason", header: "Why", priority: 0, render: (r) => <span className="font-medium">{r.reason ?? "—"}</span> },
          { key: "kind", header: "Kind", priority: 1, render: (r) => r.kind },
          { key: "connector", header: "From", priority: 3,
            render: (r) => r.connector === "wisdom" ? "Wisdom" : `File${r.row ? `, row ${r.row}` : ""}` },
          { key: "location", header: "Store", priority: 4, render: (r) => r.location ?? r.company ?? "—" },
          { key: "receivedAt", header: "Arrived", priority: 2, render: (r) => relativeTime(r.receivedAt) },
          { key: "payload", header: "As sent", priority: 5,
            render: (r) => {
              const text = typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload);
              return <span className="block max-w-[28rem] truncate font-mono text-[11px] text-muted" title={text}>{text}</span>;
            } },
        ] as Array<Column<HeldRow>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "Nothing held back", description: "Every row that came in, from Wisdom or a file, went in." }} />

      <ConfirmDialog open={dismissing} onClose={() => setDismissing(false)}
        title="Dismiss these rows" tone="danger" confirmLabel="Dismiss them"
        message="They will not go in and will not be retried. They stay on record as dismissed. If Wisdom sends them again, they are checked afresh."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("POST", "ingest/dismiss", { ids: [...selected] });
          toast.success(out.message);
          setSelected(new Set());
          mutateSx("ingest");
        }} />
    </>
  );
}

const QUARANTINE_KINDS = ["stores", "items", "stock", "sales", "movements", "customers", "suppliers", "employees", "attendance"];

function Unmatched() {
  const { data, loading } = useSx<{
    rows: Array<{ id: number; source: string; externalCode: string; description: string | null;
      units: number | null; suggestedPart: string | null; confidence: number | null;
      firstSeen: number; autoMatch: boolean }>;
    total: number; matched: number; note: string;
    unitsTotal: number | null; unitsUnknown: number; unitsReason: string | null;
  }>("data/unmatched", { limit: 50 });
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [partNo, setPartNo] = React.useState("");
  const [auto, setAuto] = React.useState(false);

  const match = async () => {
    try {
      const out = await sxSend<{ message: string }>("POST", "data/unmatched",
        { ids: [...selected], partNo }, { idempotencyKey: true });
      toast.success(out.message);
      setSelected(new Set()); setPartNo("");
      mutateSx("data/unmatched");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">{data?.note}</p>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Still to match" value={<Num value={data?.total ?? null} />} loading={loading}
          status={(data?.total ?? 0) > 0 ? "warn" : "good"} />
        <Stat label="Already matched" value={<Num value={data?.matched ?? null} />} loading={loading} />
        <Stat label="Units not counted"
          value={<Units value={data?.unitsTotal ?? null} compact />} loading={loading}
          help={data?.unitsReason
            ?? ("These units are in nobody's demand until the code is matched."
              + ((data?.unitsUnknown ?? 0) > 0
                ? ` ${data!.unitsUnknown} of these codes arrived without a quantity, so they are not in this figure.`
                : ""))} />
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-[12px] font-semibold">Match the ticked items to</span>
          <input value={partNo} onChange={(e) => setPartNo(e.target.value)} placeholder="A part number"
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
        </label>
        <Button variant="primary" icon={Link2} disabled={selected.size === 0 || !partNo} onClick={match}>
          Match {selected.size || ""}
        </Button>
        <Button icon={Link2} onClick={() => setAuto(true)}>Match the exact ones</Button>
      </div>

      <DataTable
        caption="Unmatched items"
        columns={[
          { key: "__pick", header: "", width: "40px",
            render: (r) => (
              <input type="checkbox" className="sx-focus" aria-label={`Select ${r.externalCode}`}
                checked={selected.has(r.id)}
                onChange={() => setSelected((s) => {
                  const n = new Set(s);
                  if (n.has(r.id)) n.delete(r.id); else n.add(r.id);
                  return n;
                })} />
            ) },
          { key: "externalCode", header: "Their code", priority: 0, render: (r) => r.externalCode },
          { key: "description", header: "Described as", priority: 1, render: (r) => r.description ?? "—" },
          { key: "source", header: "From", priority: 3, render: (r) => r.source },
          { key: "units", header: "Units not counted", priority: 2, numeric: true, sortable: true,
            sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
          { key: "suggestedPart", header: "We think it might be", priority: 4,
            render: (r) => r.suggestedPart
              ? <span className="flex items-center gap-1.5">
                  <span className="font-medium">{r.suggestedPart}</span>
                  {r.confidence !== null && (
                    <span className={cx("sx-chip", r.autoMatch ? "bg-good-soft text-good-ink" : "bg-cream text-muted")}>
                      {(r.confidence * 100).toFixed(0)}%
                    </span>
                  )}
                </span>
              : <span className="text-muted">No idea</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "Everything is matched", description: "Every code from every source has a part behind it." }}
      />

      <ConfirmDialog open={auto} onClose={() => setAuto(false)}
        title="Match the exact ones automatically"
        confirmLabel="Match them"
        message="Only codes that exactly equal one of our part numbers or barcodes will be matched. Anything that merely looks similar is left for a person."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("POST", "data/unmatched", { autoExact: true });
          toast.success(out.message);
          mutateSx("data/unmatched");
        }} />
    </>
  );
}

/* ------------------------------------------------- can the figures be trusted */

interface TrustMonth { month: string; theirs: number | null; ours: number; difference: number | null; theirLines: number | null; ourLines: number; matches: boolean; by: string | null }
interface TrustShop {
  code: string; name: string; company: string; lastSaleDate: string | null; daysBehind: number | null; quiet: boolean;
  lastStockDate: string | null; held: number; months: TrustMonth[]; unmatched: number;
}

/** One row per shop: how fresh its figures are, and whether our sales agree with the ERP's own totals. */
function TrustTab({ canEnter }: { canEnter: boolean }) {
  const { data, loading, error, refresh } = useSx<{ shops: TrustShop[]; note: string | null; heldElsewhere: number }>("ingest/reconcile", undefined, { poll: 60_000 });
  const [entering, setEntering] = React.useState(false);
  const months = (data?.shops ?? []).flatMap((s) => s.months.map((m) => ({ ...m, shop: s.name, key: `${s.code}|${m.month}` })));

  return (
    <>
      <DataTable
        caption="Each shop's figures"
        columns={[
          { key: "name", header: "Shop", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.company}</span></span> },
          { key: "lastSaleDate", header: "Sales up to", priority: 0,
            render: (r) => r.lastSaleDate
              ? <span className={cx(r.quiet && "font-semibold text-bad-ink")}>{formatDateShort(r.lastSaleDate)}{r.daysBehind ? ` (${r.daysBehind}d ago)` : ""}</span>
              : <span className="text-muted">No sales held</span> },
          { key: "lastStockDate", header: "Stock counted", priority: 2,
            render: (r) => r.lastStockDate ? formatDateShort(r.lastStockDate) : <span className="text-muted">Never</span> },
          { key: "held", header: "Rows held back", priority: 3, numeric: true,
            render: (r) => <span className={cx(r.held > 0 && "font-semibold text-warn-ink")}>{formatNumber(r.held)}</span> },
          { key: "months", header: "Agrees with the ERP", priority: 1,
            render: (r) => r.months.length === 0 ? <StatusPill tone="neutral" label="No ERP total yet" />
              : r.unmatched === 0 ? <StatusPill tone="good" label={`All ${r.months.length} months`} />
              : <StatusPill tone="bad" label={`${r.unmatched} of ${r.months.length} months differ`} /> },
        ] as Array<Column<TrustShop>>}
        rows={data?.shops} rowKey={(r) => r.code} loading={loading} error={error} onRetry={() => void refresh()}
        empty={{ title: "No shops to show" }}
        footer={canEnter ? <Button size="sm" onClick={() => setEntering(true)}>Enter a total from an ERP report</Button> : undefined}
      />
      {data?.note && <p className="mt-3 text-[12px] text-muted">{data.note}</p>}

      {months.length > 0 && (
        <div className="mt-4">
          <DataTable
            caption="Our sales beside the ERP's own totals"
            columns={[
              { key: "shop", header: "Shop", priority: 0, render: (r) => r.shop },
              { key: "month", header: "Month", priority: 0, render: (r) => formatMonth(r.month) },
              { key: "theirs", header: "The ERP says", priority: 1, numeric: true, render: (r) => r.theirs === null ? "—" : formatMoney(r.theirs) },
              { key: "ours", header: "We hold", priority: 1, numeric: true, render: (r) => formatMoney(r.ours) },
              { key: "difference", header: "Difference", priority: 0, numeric: true,
                render: (r) => <span className={cx(!r.matches && "font-semibold text-bad-ink")}>{r.difference === null ? "—" : formatMoney(r.difference)}</span> },
              { key: "lines", header: "Lines", priority: 3, numeric: true,
                render: (r) => r.theirLines === null ? formatNumber(r.ourLines) : `${formatNumber(r.ourLines)} of ${formatNumber(r.theirLines)}` },
              { key: "matches", header: "", priority: 2, render: (r) => r.matches ? <StatusPill tone="good" label="Agrees" /> : <StatusPill tone="bad" label="Differs" /> },
            ] as Array<Column<typeof months[number]>>}
            rows={months} rowKey={(r) => r.key} pageSize={25}
          />
        </div>
      )}

      <EnterTotal open={entering} onClose={() => setEntering(false)} shops={data?.shops ?? []} />
    </>
  );
}

function EnterTotal({ open, onClose, shops }: { open: boolean; onClose: () => void; shops: TrustShop[] }) {
  const [form, setForm] = React.useState({ locationCode: "", month: "", netValue: "" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string; kept: number }>("POST", "ingest/control",
        { kind: "sales", totals: [{ locationCode: form.locationCode, month: form.month, netValue: form.netValue }] });
      if (out.kept === 0) { setError("Choose a shop and a month, and enter the total."); return; }
      toast.success(out.message);
      mutateSx("ingest/reconcile");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Enter a total from an ERP report"
      description="The shop's net sales for the month, excluding VAT, as the ERP's own report shows it. It is set beside what we hold."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>
      </>}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <SelectField label="Shop" value={form.locationCode} placeholder="Choose a shop"
          options={shops.map((s) => ({ value: s.code, label: s.name }))}
          onChange={(e) => setForm({ ...form, locationCode: e.target.value })} />
        <TextField label="Month" type="month" value={form.month} onChange={(e) => setForm({ ...form, month: e.target.value })} />
        <TextField label="Net sales" inputMode="decimal" value={form.netValue} onChange={(e) => setForm({ ...form, netValue: e.target.value })} />
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </form>
    </Modal>
  );
}

function History() {
  const { data, loading } = useSx<{
    rows: Array<{ id: number; kind: string; filename: string | null; fingerprint: string | null;
      at: number; byName: string | null; rowsIn: number; rowsAccepted: number; rowsRejected: number;
      state: string; undoneAt: number | null; canUndo: boolean }>;
    total: number;
  }>("data/history", { limit: 50 });
  const [undoing, setUndoing] = React.useState<number | null>(null);

  return (
    <>
      <DataTable
        caption="Every import and correction"
        columns={[
          { key: "filename", header: "File", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.filename ?? "—"}</span>
            <span className="block text-[12px] text-muted">{r.kind}</span></span> },
          { key: "at", header: "When", priority: 1, render: (r) => relativeTime(r.at) },
          { key: "byName", header: "By", priority: 4, render: (r) => r.byName ?? "—" },
          { key: "rowsAccepted", header: "Accepted", priority: 2, numeric: true, render: (r) => <Num value={r.rowsAccepted} /> },
          { key: "rowsRejected", header: "Rejected", priority: 3, numeric: true,
            render: (r) => <span className={cx(r.rowsRejected > 0 && "font-semibold text-warn-ink")}>{r.rowsRejected}</span> },
          { key: "fingerprint", header: "Fingerprint",
            render: (r) => <span className="sx-tabular text-[11px] text-muted">{r.fingerprint ?? "—"}</span> },
          { key: "state", header: "State", priority: 5,
            render: (r) => r.state === "undone"
              ? <StatusPill tone="neutral" label="Undone" />
              : <StatusPill tone="good" label="In use" /> },
          { key: "actions", header: "", render: (r) => r.canUndo
            ? <Button size="sm" icon={Undo2} onClick={(e) => { e.stopPropagation(); setUndoing(r.id); }}>Undo</Button>
            : null },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
        empty={{ title: "Nothing has been imported" }}
      />

      <ConfirmDialog open={undoing !== null} onClose={() => setUndoing(null)}
        title="Undo this import" tone="danger" confirmLabel="Undo it"
        message="Every row this file put in comes out again, and anything it changed goes back to how it was, unless Wisdom has written to it since. The monthly figures are rebuilt. Codes it put on the unmatched list come off, except any you have matched by hand. The record of the import stays, marked as undone."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("PUT", "data/history", { id: undoing, action: "undo" });
          toast.success(out.message);
          mutateSx("data/history");
          mutateSx("data/unmatched");
          mutateSx("ingest");
        }} />
    </>
  );
}

function ExportTab() {
  const { data, loading } = useSx<{ rows: Array<{ key: string; label: string }>; total: number }>("export/datasets");
  return (
    <>
      <Card className="mb-4" title="Download the figures"
        subtitle="Everything you download is limited to your own access, and costs are removed if you do not have access to them.">
        <Button icon={Download} href={sxUrl("export/all")}>Everything, as JSON</Button>
      </Card>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {loading && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16 rounded-xl" />)}
        {(data?.rows ?? []).map((d) => (
          <Card key={d.key}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">{d.label}</span>
              <Button size="sm" icon={Download} href={sxUrl("export/csv", { dataset: d.key })}>CSV</Button>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
