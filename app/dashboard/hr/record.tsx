"use client";
/* The rest of a person's record (server/modules/hrfile.ts): warnings with a
 * letter to print, the joining and leaving checklists, and the end-of-service
 * estimate. */
import * as React from "react";
import { createPortal } from "react-dom";
import { Plus, Printer } from "lucide-react";
import { Button, Card, Modal, Money, ProgressBar, SelectField, StatusPill, TextField, cx } from "@/components/sx";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDate, formatNumber, todayIso } from "@/lib/sx/format";
import { gratuity, leaveOwed } from "@/lib/domain/gratuity";

/* ---------------------------------------------------------------- warnings */

export interface Warning {
  id: number; kind: string; label: string; date: string; reason: string; expected: string; issuedBy: string | null;
  ackBy: string | null; ackAt: number | null; withdrawnBy: string | null; withdrawnAt: number | null; withdrawnReason: string | null;
}
interface Who { name: string; code: string; companyName: string }

/** Printed on its own: while it is on the page, everything else is left off the paper. */
function Letter({ w, who }: { w: Warning; who: Who }) {
  return createPortal(
    <div id="warning-letter" className="hidden text-[14px] leading-6 print:block print:p-8">
      <style>{"@media print { body > :not(#warning-letter) { display: none !important; } }"}</style>
      <p className="text-[18px] font-bold">{who.companyName}</p>
      <p>{formatDate(w.date)}</p>
      <p className="mt-4">To: {who.name} ({who.code})</p>
      <p className="mt-4 font-bold">{w.label}{w.withdrawnAt ? " (withdrawn)" : ""}</p>
      <p className="mt-4 font-semibold">Reason</p>
      <p className="whitespace-pre-wrap">{w.reason}</p>
      <p className="mt-4 font-semibold">What is expected</p>
      <p className="whitespace-pre-wrap">{w.expected}</p>
      <p className="mt-10">Issued by: {w.issuedBy ?? ""}</p>
      <p className="mt-8">Signature: ______________________</p>
      <p className="mt-8">Received by {who.name}: ______________________ Date: ____________</p>
      {w.ackAt && <p className="mt-2">Acknowledged in the system on {formatDate(w.ackAt)}.</p>}
    </div>,
    document.body,
  );
}

export function WarningList({ rows, who, actions }: { rows: Warning[]; who: Who; actions?: (w: Warning) => React.ReactNode }) {
  const [printing, setPrinting] = React.useState<Warning | null>(null);
  React.useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done, { once: true });
    window.print();
    return () => window.removeEventListener("afterprint", done);
  }, [printing]);

  if (rows.length === 0) return <div className="px-3 py-6 text-center text-[13px] text-muted">No warnings on file</div>;
  return (
    <>
      <ul className="divide-y divide-line">
        {rows.map((w) => (
          <li key={w.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1">
              <span className={cx("block font-medium", w.withdrawnAt && "line-through")}>{w.label} · {formatDate(w.date)}</span>
              <span className="block">{w.reason}</span>
              <span className="block text-muted">Expected: {w.expected}</span>
              <span className="block text-[11px] text-muted">
                Issued by {w.issuedBy ?? "—"}
                {w.ackAt ? ` · acknowledged ${formatDate(w.ackAt)}` : ""}
                {w.withdrawnAt ? ` · withdrawn ${formatDate(w.withdrawnAt)} by ${w.withdrawnBy ?? "—"}${w.withdrawnReason ? `: ${w.withdrawnReason}` : ""}` : ""}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {w.withdrawnAt ? <StatusPill tone="neutral" label="Withdrawn" />
                : w.ackAt ? <StatusPill tone="good" label="Acknowledged" /> : <StatusPill tone="warn" label="Not acknowledged" />}
              <Button size="sm" icon={Printer} onClick={() => setPrinting(w)}>Print letter</Button>
              {actions?.(w)}
            </span>
          </li>
        ))}
      </ul>
      {printing && <Letter w={printing} who={who} />}
    </>
  );
}

export function PersonWarnings({ code }: { code: string }) {
  const { data } = useSx<{ employee: Who; kinds: Array<{ key: string; label: string }>; rows: Warning[]; today: string; canManage: boolean }>("hr/warnings", { code });
  const [form, setForm] = React.useState<{ kind: string; date: string; reason: string; expected: string } | null>(null);
  const [withdrawing, setWithdrawing] = React.useState<Warning | null>(null);
  const [why, setWhy] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const send = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", path, { ...body, employeeCode: code });
      toast.success(out.message);
      mutateSx("hr/warnings");
      setForm(null); setWithdrawing(null); setWhy("");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Card title="Warnings" padding="none"
      actions={data?.canManage ? <Button size="sm" icon={Plus} onClick={() => setForm({ kind: "verbal", date: data.today, reason: "", expected: "" })}>Add a warning</Button> : undefined}>
      {data && <WarningList rows={data.rows} who={data.employee}
        actions={(w) => data.canManage && !w.withdrawnAt && <Button size="sm" onClick={() => setWithdrawing(w)}>Withdraw</Button>} />}
      {form && data && (
        <Modal open onClose={() => setForm(null)} title={`Warn ${data.employee.name}`} description="They are told, and can read it in My workplace."
          footer={<>
            <Button onClick={() => setForm(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!form.reason.trim() || !form.expected.trim()} onClick={() => send("hr/warning", form)}>Record it</Button>
          </>}>
          <div className="flex flex-col gap-3">
            <SelectField label="Kind" value={form.kind} options={data.kinds.map((k) => ({ value: k.key, label: k.label }))} onChange={(e) => setForm({ ...form, kind: e.target.value })} />
            <TextField label="Date" type="date" max={data.today} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            <TextField label="Reason" value={form.reason} maxLength={1000} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            <TextField label="What is expected" value={form.expected} maxLength={1000} onChange={(e) => setForm({ ...form, expected: e.target.value })} />
          </div>
        </Modal>
      )}
      {withdrawing && (
        <Modal open size="sm" onClose={() => setWithdrawing(null)} title="Withdraw the warning" description="It stays on file, marked withdrawn."
          footer={<>
            <Button onClick={() => setWithdrawing(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => send("hr/warning/withdraw", { id: withdrawing.id, reason: why })}>Withdraw it</Button>
          </>}>
          <TextField label="Why (optional)" value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} />
        </Modal>
      )}
    </Card>
  );
}

/* -------------------------------------------------------------- checklists */

interface List { open: boolean; list: "joining" | "leaving"; items: Array<{ item: string; done: boolean; doneBy: string | null; doneAt: number | null }> }

export function Checklists({ code }: { code: string }) {
  const { data } = useSx<{ lists: List[]; canManage: boolean }>("hr/checklist", { code });
  const [busy, setBusy] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const tick = async (list: string, item: string, done: boolean) => {
    setBusy(true);
    try {
      await sxSend("POST", "hr/checklist", { employeeCode: code, list, item, done });
      mutateSx("hr/checklist");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <>
      {(data?.lists ?? []).map(({ list, items, open }) => {
        if (!open && !leaving) {
          return data!.canManage
            ? <div key={list}><Button size="sm" onClick={() => setLeaving(true)}>Start the leaving checklist</Button></div> : null;
        }
        const done = items.filter((i) => i.done).length;
        return (
          <Card key={list} title={list === "joining" ? "Joining checklist" : "Leaving checklist"} padding="none">
            <div className="px-3 py-2">
              <ProgressBar label="Done" value={done} max={Math.max(1, items.length)} valueLabel={`${done} of ${items.length}`} tone={done === items.length ? "good" : "info"} />
            </div>
            <ul className="divide-y divide-line">
              {items.map((i) => (
                <li key={i.item} className="px-3 py-2 text-[13px]">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="sx-focus mt-0.5 h-4 w-4" checked={i.done} disabled={busy || !data!.canManage}
                      onChange={(e) => tick(list, i.item, e.target.checked)} />
                    <span>
                      <span className="block">{i.item}</span>
                      {i.done && <span className="block text-[11px] text-muted">{i.doneBy ?? "—"} · {formatDate(i.doneAt)}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </Card>
        );
      })}
    </>
  );
}

/* ----------------------------------------------------- end-of-service pay */

/** The pay typed here stays in this browser tab: it is never sent or saved. */
export function Gratuity({ startedOn, endedOn, leave, unpaidDays }: {
  startedOn: string | null; endedOn: string | null; unpaidDays: number;
  /** Their allowance and where this leave year began; null when it is not known. */
  leave: { yearFrom: string; perYear: number; carried: number; taken: number } | null;
}) {
  const { currency } = useAccess();
  const [basic, setBasic] = React.useState("");
  const [last, setLast] = React.useState(endedOn ?? todayIso());
  const [unpaid, setUnpaid] = React.useState(String(unpaidDays));
  const pay = Number(basic);
  const g = startedOn && last && pay > 0 ? gratuity({ startedOn, endedOn: last, monthlyBasic: pay, unpaidDays: Number(unpaid) || 0 }) : null;
  /* worked out to the last working day until HR types their own figure */
  const [ownLeave, setOwnLeave] = React.useState<string | null>(null);
  const leaveText = ownLeave ?? String(leave && last ? leaveOwed({ ...leave, endedOn: last }) : 0);
  const leaveDays = Math.max(0, Number(leaveText) || 0);

  return (
    <Card title="End-of-service estimate" subtitle="No salaries are held here: the pay you type is not sent or saved.">
      {!startedOn ? <p className="text-[13px] text-muted">Add their start date first.</p> : (
        <div className="flex flex-col gap-3 text-[13px]">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Basic pay a month" type="number" min={0} inputMode="decimal" autoComplete="off" value={basic} onChange={(e) => setBasic(e.target.value)} />
            <TextField label="Last working day" type="date" value={last} onChange={(e) => setLast(e.target.value)} />
            <TextField label="Unpaid days" type="number" min={0} value={unpaid} onChange={(e) => setUnpaid(e.target.value)} />
            <TextField label="Unused annual leave, days" type="number" min={0} step="0.5" value={leaveText} onChange={(e) => setOwnLeave(e.target.value)} />
          </div>
          {g && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
              <dt>Service</dt><dd>{formatNumber(Math.floor(g.years * 100) / 100)} years</dd>
              <dt>Gratuity{g.capped ? " (capped at two years' pay)" : g.years < 1 ? " (none under one year)" : ""}</dt>
              <dd><Money value={g.amount} currency={currency} /></dd>
              <dt>Unused annual leave, {formatNumber(leaveDays)} days</dt>
              <dd><Money value={leaveDays * g.dailyPay} currency={currency} /></dd>
              <dt className="font-semibold">Total</dt>
              <dd className="font-semibold"><Money value={g.amount + leaveDays * g.dailyPay} currency={currency} /></dd>
            </dl>
          )}
          <p className="text-[12px] text-muted">An estimate. Confirm it with your PRO or labour adviser. Unpaid days start from unpaid leave and absences recorded here; unused leave from what they have earned by the last day.</p>
        </div>
      )}
    </Card>
  );
}
