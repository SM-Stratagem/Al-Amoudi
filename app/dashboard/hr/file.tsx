"use client";
/* The employee file and the month's paperwork (server/modules/hrfile.ts):
 * papers with their expiry, public holidays, the monthly report for whoever
 * runs payroll, and moving somebody between the group's companies. */
import * as React from "react";
import { Download, FileText, Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Button, Card, ConfirmDialog, DataTable, FileDropzone, Modal, Num, SelectField, Stat, StatusPill, TextField, cx, type Column,
} from "@/components/sx";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend, sxUpload, sxUrl } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDate, formatMonth, formatNumber } from "@/lib/sx/format";

type PaperState = "expired" | "soon" | "upcoming" | "ok" | "no_date";
const STATE: Record<PaperState, { tone: "bad" | "warn" | "info" | "good" | "neutral"; label: (d: number | null) => string }> = {
  expired: { tone: "bad", label: (d) => `Ran out ${Math.abs(d ?? 0)}d ago` },
  soon: { tone: "warn", label: (d) => (d === 0 ? "Runs out today" : `${d}d left`) },
  upcoming: { tone: "info", label: (d) => `${d}d left` },
  ok: { tone: "good", label: () => "In date" },
  no_date: { tone: "neutral", label: () => "No expiry" },
};
const Pill = ({ state, days }: { state: PaperState; days: number | null }) => <StatusPill tone={STATE[state].tone} label={STATE[state].label(days)} />;

interface Paper { id: number; kind: string; label: string; number: string | null; issuedOn: string | null; expiresOn: string | null; note: string | null; fileName: string | null; daysLeft: number | null; state: PaperState }
interface Kind { key: string; label: string }

/* ----------------------------------------------------- one person's papers */

export function PersonPapers({ code }: { code: string }) {
  const { data } = useSx<{ rows: Paper[]; kinds: Kind[]; missing: string[]; canManage: boolean }>("hr/documents", { code });
  const [editing, setEditing] = React.useState<Paper | "new" | null>(null);
  const [removing, setRemoving] = React.useState<Paper | null>(null);

  return (
    <Card title="Papers" padding="none"
      actions={data?.canManage ? <Button size="sm" icon={Plus} onClick={() => setEditing("new")}>Add a paper</Button> : undefined}>
      {(data?.rows ?? []).length === 0
        ? <div className="px-3 py-6 text-center text-[13px] text-muted">No papers on file</div>
        : (
          <ul className="divide-y divide-line">
            {data!.rows.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
                <span className="min-w-0">
                  <span className="block font-medium">{d.label}{d.number ? ` · ${d.number}` : ""}</span>
                  <span className="block text-[11px] text-muted">
                    {d.expiresOn ? `Expires ${formatDate(d.expiresOn)}` : "No expiry date"}{d.note ? ` · ${d.note}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <Pill state={d.state} days={d.daysLeft} />
                  {d.fileName && (
                    <a href={sxUrl("hr/document/file", { id: d.id })} download={d.fileName} className="sx-chip sx-focus bg-cream text-muted hover:text-ink">
                      <Paperclip size={12} aria-hidden /> Scan
                    </a>
                  )}
                  {data!.canManage && <>
                    <Button size="sm" icon={Pencil} aria-label={`Change ${d.label}`} onClick={() => setEditing(d)}>Change</Button>
                    <Button size="sm" icon={Trash2} aria-label={`Remove ${d.label}`} onClick={() => setRemoving(d)}>Remove</Button>
                  </>}
                </span>
              </li>
            ))}
          </ul>
        )}
      {(data?.missing ?? []).length > 0 && (
        <p className="border-t border-line px-3 py-2 text-[12px] text-muted">Not on file yet: {data!.missing.join(", ")}.</p>
      )}
      {editing && data && <PaperModal code={code} kinds={data.kinds} paper={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={removing !== null} onClose={() => setRemoving(null)} tone="danger" confirmLabel="Remove it"
        title={`Remove the ${removing?.label.toLowerCase() ?? "paper"}`} message="The paper and its scan come off the file. This cannot be undone."
        onConfirm={async () => {
          const out = await sxSend<{ message: string }>("POST", "hr/document/delete", { id: removing!.id, employeeCode: code });
          toast.success(out.message);
          mutateSx("hr/documents");
        }} />
    </Card>
  );
}

function PaperModal({ code, kinds, paper, onClose }: { code: string; kinds: Kind[]; paper: Paper | null; onClose: () => void }) {
  const [form, setForm] = React.useState({
    kind: paper?.kind ?? "emirates_id", number: paper?.number ?? "", issuedOn: paper?.issuedOn ?? "", expiresOn: paper?.expiresOn ?? "", note: paper?.note ?? "",
  });
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "hr/document", { ...form, id: paper?.id, employeeCode: code });
      if (file) {
        /* a new paper's id is not known until it is saved: the newest of that kind is the one just written */
        let id = paper?.id;
        if (!id) {
          const list = await fetch(sxUrl("hr/documents", { code }), { credentials: "same-origin" }).then((r) => r.json()) as { rows: Paper[] };
          id = list.rows.filter((r) => r.kind === form.kind).sort((a, b) => b.id - a.id)[0]?.id;
        }
        if (id) await sxUpload("hr/document/file", file, { employeeCode: code, id: String(id) });
      }
      toast.success(out.message);
      mutateSx("hr/documents");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={paper ? `Change the ${paper.label.toLowerCase()}` : "Add a paper"}
      description="HR is reminded 60, 30, 14 and 7 days before it runs out."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>
      </>}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <SelectField label="Kind of paper" value={form.kind} options={kinds.map((k) => ({ value: k.key, label: k.label }))}
          onChange={(e) => setForm({ ...form, kind: e.target.value })} />
        <TextField label="Number" value={form.number} autoCapitalize="characters" spellCheck={false}
          onChange={(e) => setForm({ ...form, number: e.target.value })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Issued" type="date" value={form.issuedOn} onChange={(e) => setForm({ ...form, issuedOn: e.target.value })} />
          <TextField label="Expires" type="date" value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} />
        </div>
        <TextField label="Note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        <div>
          <span className="mb-1 block text-[12px] font-semibold">Scan{paper?.fileName ? ` (on file: ${paper.fileName})` : ""}</span>
          <FileDropzone onFile={setFile} accept={[".pdf", ".jpg", ".jpeg", ".png", ".webp"]} maxSizeMB={5} />
          {file && <p className="mt-1 text-[12px] text-muted">{file.name} will be attached when you save.</p>}
        </div>
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </form>
    </Modal>
  );
}

/* --------------------------------------------------- everything running out */

interface Expiring { id: number | null; kind: string; label: string; number: string | null; expiresOn: string; employeeCode: string; name: string; company: string; shop: string | null; daysLeft: number | null; state: PaperState }

export function PapersTab() {
  const { data, loading, error, refresh } = useSx<{ rows: Expiring[]; expired: number; soon: number; people: number; peopleWithNoPapers: number; within: number }>("hr/documents/expiring");
  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Already run out" value={<Num value={data?.expired ?? null} />} status={data && data.expired > 0 ? "bad" : "good"} loading={loading} />
        <Stat label="Run out within 30 days" value={<Num value={data?.soon ?? null} />} status={data && data.soon > 0 ? "warn" : "good"} loading={loading} />
        <Stat label="People with no papers on file" value={<Num value={data?.peopleWithNoPapers ?? null} />} loading={loading}
          help={data ? `of ${formatNumber(data.people)} employed` : undefined} />
      </div>
      <DataTable
        caption={`Papers running out in the next ${data?.within ?? 90} days`}
        columns={[
          { key: "name", header: "Who", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.company}{r.shop ? ` · ${r.shop}` : ""}</span></span> },
          { key: "label", header: "Paper", priority: 0, render: (r) => r.label },
          { key: "number", header: "Number", priority: 3, render: (r) => r.number ?? "—" },
          { key: "expiresOn", header: "Expires", priority: 1, sortable: true, sortValue: (r) => r.expiresOn, render: (r) => formatDate(r.expiresOn) },
          { key: "state", header: "", priority: 0, render: (r) => <Pill state={r.state} days={r.daysLeft} /> },
        ] as Array<Column<Expiring>>}
        rows={data?.rows} rowKey={(r) => `${r.employeeCode}|${r.id ?? "visa"}`} loading={loading} error={error} onRetry={() => void refresh()}
        rowHref={(r) => `/dashboard/hr?tab=papers&person=${encodeURIComponent(r.employeeCode)}`}
        empty={{ title: "Nothing runs out soon", description: "Papers are added on each person's record: open a person, then Papers." }}
      />
      <Holidays />
    </>
  );
}

function Holidays() {
  const { data } = useSx<{ rows: Array<{ date: string; name: string }>; canManage: boolean }>("hr/holidays");
  const [form, setForm] = React.useState({ date: "", name: "" });
  const [busy, setBusy] = React.useState(false);
  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "hr/holidays", body);
      toast.success(out.message);
      mutateSx("hr/holidays");
      setForm({ date: "", name: "" });
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Card title="Public holidays" subtitle="Nobody is absent on these days, and they are not working days in the monthly report." className="mt-4" padding="none">
      {(data?.rows ?? []).length === 0
        ? <div className="px-3 py-6 text-center text-[13px] text-muted">No holidays entered yet</div>
        : (
          <ul className="divide-y divide-line">
            {data!.rows.map((h) => (
              <li key={h.date} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                <span><span className="font-medium">{h.name}</span> <span className="text-muted">· {formatDate(h.date)}</span></span>
                {data!.canManage && <Button size="sm" icon={Trash2} disabled={busy} onClick={() => send({ date: h.date, remove: true })}>Remove</Button>}
              </li>
            ))}
          </ul>
        )}
      {data?.canManage && (
        <form className="flex flex-wrap items-end gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); void send(form); }}>
          <TextField label="Date" type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <div className="min-w-[200px] flex-1">
            <TextField label="Name" required value={form.name} placeholder="National Day" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <Button type="submit" icon={Plus} loading={busy}>Add the holiday</Button>
        </form>
      )}
    </Card>
  );
}

/* ------------------------------------------------------ the monthly report */

interface MonthRow {
  code: string; name: string; company: string; shop: string | null; role: string; joined: string | null; left: string | null;
  workingDays: number; present: number; absent: number; annualLeave: number; sick: number; sickFullPay: number; sickHalfPay: number; sickUnpaid: number;
  unpaidLeave: number; otherLeave: number; lateDays: number; lateMinutes: number; hours: number; overtimeHours: number; notRecorded: number;
}

export function MonthlyTab({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const { data, loading, error, refresh } = useSx<{
    month: string; rows: MonthRow[]; standardHours: number; holidays: string[];
    totals: { people: number; absent: number; lateDays: number; overtimeHours: number; notRecorded: number };
  }>("hr/monthly", { month });
  const m = data?.month ?? month;
  const n = (v: number, bad = false) => <span className={cx(bad && v > 0 && "font-semibold text-bad-ink")}>{formatNumber(v)}</span>;

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <TextField label="Month" type="month" value={m} onChange={(e) => onMonth(e.target.value)} className="md:w-48" />
        <Button icon={Download} href={sxUrl("hr/monthly", { month: m, format: "csv" })}>Download for payroll</Button>
        <p className="text-[12px] text-muted md:ml-auto">
          {data ? `${data.standardHours} hours is a normal day; anything beyond is overtime.${data.holidays.length ? ` ${data.holidays.length} public holiday${data.holidays.length === 1 ? "" : "s"} this month.` : ""}` : ""}
        </p>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="People" value={<Num value={data?.totals.people ?? null} />} loading={loading} />
        <Stat label="Days absent" value={<Num value={data?.totals.absent ?? null} />} status={data && data.totals.absent > 0 ? "warn" : "good"} loading={loading} />
        <Stat label="Overtime hours" value={<Num value={data?.totals.overtimeHours ?? null} decimals={1} />} loading={loading} />
        <Stat label="Days nobody recorded" value={<Num value={data?.totals.notRecorded ?? null} />} loading={loading}
          help="Working days with no check-in, leave or mark" />
      </div>
      <DataTable
        caption={`Attendance and leave, ${formatMonth(m)}`}
        columns={[
          { key: "name", header: "Who", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.company}{r.shop ? ` · ${r.shop}` : ""}{r.joined ? ` · joined ${formatDate(r.joined)}` : ""}{r.left ? ` · left ${formatDate(r.left)}` : ""}</span></span> },
          { key: "workingDays", header: "Working days", priority: 3, numeric: true, render: (r) => n(r.workingDays) },
          { key: "present", header: "In", priority: 0, numeric: true, render: (r) => n(r.present) },
          { key: "absent", header: "Absent", priority: 0, numeric: true, render: (r) => n(r.absent, true) },
          { key: "annualLeave", header: "Annual", priority: 2, numeric: true, render: (r) => n(r.annualLeave) },
          { key: "sick", header: "Sick", priority: 2, numeric: true,
            render: (r) => <span title={`${r.sickFullPay} full pay, ${r.sickHalfPay} half pay, ${r.sickUnpaid} unpaid`}>{formatNumber(r.sick)}</span> },
          { key: "unpaidLeave", header: "Unpaid", priority: 2, numeric: true, render: (r) => n(r.unpaidLeave + r.sickUnpaid, true) },
          { key: "otherLeave", header: "Other leave", priority: 4, numeric: true, render: (r) => n(r.otherLeave) },
          { key: "lateDays", header: "Late", priority: 1, numeric: true,
            render: (r) => r.lateDays ? <span title={`${r.lateMinutes} minutes in all`}>{formatNumber(r.lateDays)}d</span> : "0" },
          { key: "hours", header: "Hours", priority: 3, numeric: true, render: (r) => <Num value={r.hours} decimals={1} /> },
          { key: "overtimeHours", header: "Overtime", priority: 1, numeric: true, render: (r) => <Num value={r.overtimeHours} decimals={1} /> },
          { key: "notRecorded", header: "Not recorded", priority: 4, numeric: true, render: (r) => n(r.notRecorded) },
        ] as Array<Column<MonthRow>>}
        rows={data?.rows} rowKey={(r) => r.code} loading={loading} error={error} onRetry={() => void refresh()}
        rowHref={(r) => `/dashboard/hr?tab=monthly&month=${m}&person=${encodeURIComponent(r.code)}`} pageSize={50}
        empty={{ title: "Nobody was employed that month" }}
      />
    </>
  );
}

/* ---------------------------------------------------------------- transfer */

export function TransferPerson({ code, name, companyCode, companies, onClose }: {
  code: string; name: string; companyCode: string;
  companies: Array<{ code: string; name: string; shops: Array<{ code: string; name: string }> }>; onClose: () => void;
}) {
  const others = companies.filter((c) => c.code !== companyCode);
  const [to, setTo] = React.useState(others[0]?.code ?? "");
  const [shop, setShop] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "hr/person/transfer", { code, companyCode: to, locationCode: shop || undefined });
      toast.success(out.message);
      mutateSx("hr");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Move ${name} to another company`}
      description="Their record, leave balance, papers and history come with them. Their sign-in is held to the new company, and they are signed out."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={FileText} loading={busy} disabled={!to} onClick={save}>Move them</Button>
      </>}>
      {others.length === 0
        ? <p className="text-[13px] text-muted">You keep records for one company only, so there is nowhere to move them to.</p>
        : (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <SelectField label="To company" value={to} options={others.map((c) => ({ value: c.code, label: c.name }))}
              onChange={(e) => { setTo(e.target.value); setShop(""); }} />
            <SelectField label="Where they will work" value={shop}
              options={[{ value: "", label: "Not placed yet" }, ...(others.find((c) => c.code === to)?.shops ?? []).map((s) => ({ value: s.code, label: s.name }))]}
              onChange={(e) => setShop(e.target.value)} />
            {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
          </form>
        )}
    </Modal>
  );
}
