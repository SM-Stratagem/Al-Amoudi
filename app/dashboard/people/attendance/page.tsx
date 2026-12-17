"use client";
import * as React from "react";
import { Ban, Check, Plus, X } from "lucide-react";
import {
  Button, Card, DataTable, EmptyState, Modal, RequirePermission, SelectField, Stat, StatusPill, TextField, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDate, formatNumber, formatTime } from "@/lib/sx/format";

interface Person {
  code: string; name: string; company: string; locationName: string | null; hasSignIn: boolean;
  firstIn: number | null; lastOut: number | null; state: "in" | "out" | "none"; flagged: boolean;
  status: string | null; hours: number | null; lateMinutes: number | null;
}
interface Event {
  id: number; employee: string; name: string; at: number; kind: string; location: string | null;
  verifiedBy: string | null; ip: string | null; distance: number | null; accuracy: number | null; reason: string | null; enteredBy: string | null;
  review: "pending" | "accepted" | "rejected" | null; reviewedBy: string | null; reviewNote: string | null;
  voided: boolean; voidedBy: string | null; voidReason: string | null;
}
interface Clock {
  date: string; people: Person[]; events: Event[];
  counts: { in: number; done: number; none: number; flagged: number; late: number }; canManage: boolean;
  emptyReason: string | null;
}
/** What HR is about to do to one check-in: accept it, reject it, or void it. */
type Act = { event: Event; action: "accepted" | "rejected" | "void" };
const HOW: Record<string, string> = { network: "Store Wi-Fi", gps: "Location", hr: "HR correction" };

export default function CheckinsPage() {
  return <RequirePermission perm="hr.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["date"]);
  const { data, loading } = useSx<Clock>("people/clock", values.date ? { date: values.date } : undefined, { poll: 60_000 });
  const [fix, setFix] = React.useState<Person | null>(null);
  const [act, setAct] = React.useState<Act | null>(null);
  return (
    <PageShell
      title="Check-ins"
      section="People"
      noInsights
      subtitle={data ? formatDate(data.date) : "Who is in, and how we know."}
      explain={
        <>
          Each check-in says how it was known to be at the store: the <strong>store&rsquo;s Wi-Fi</strong>,
          the phone&rsquo;s <strong>location</strong> inside the shop&rsquo;s geofence, or an
          <strong> HR correction</strong> with its reason. Anything else is flagged. Lateness is
          measured from the day&rsquo;s start time in Settings, after the grace minutes. A check-in
          by location, or one nobody could place, waits for you to <strong>accept</strong> or
          <strong> reject</strong> it. A wrong one can be <strong>voided</strong> with a reason; it stays on the record.
        </>
      }
      actions={<TextField label="Day" type="date" value={values.date || data?.date || ""} onChange={(e) => set({ date: e.target.value })} />}
    >
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="In now" hero value={formatNumber(data?.counts.in ?? null)} loading={loading} />
        <Stat label="Been and gone" value={formatNumber(data?.counts.done ?? null)} loading={loading} />
        <Stat label="With a sign-in, not in" value={formatNumber(data?.counts.none ?? null)} loading={loading} />
        <Stat label="Late" value={formatNumber(data?.counts.late ?? null)} loading={loading} />
        <Stat label="To check" value={formatNumber(data?.counts.flagged ?? null)} loading={loading} />
      </div>
      {data?.emptyReason && (
        <Card className="mb-4"><EmptyState title="No employees yet" description={data.emptyReason}
          action={<Button variant="primary" href="/dashboard/hr?tab=people&add=1">Add an employee</Button>} /></Card>
      )}
      <Card title="Everyone" padding="none" className="mb-4">
        <DataTable caption="Staff check-ins" className="border-0 shadow-none"
          columns={[
            { key: "name", header: "Who", priority: 0, render: (r) => <span className="block">
              <span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.locationName ?? r.company}{r.hasSignIn ? "" : " · no sign-in"}</span></span> },
            { key: "state", header: "", priority: 1, render: (r) => <StatusPill
              tone={r.state === "in" ? "good" : r.state === "out" ? "neutral" : r.hasSignIn ? "warn" : "neutral"}
              label={r.state === "in" ? "In" : r.state === "out" ? "Gone" : r.status ? r.status[0].toUpperCase() + r.status.slice(1) : "Not in"} /> },
            { key: "in", header: "In", priority: 2, render: (r) => formatTime(r.firstIn) },
            { key: "out", header: "Out", priority: 3, render: (r) => formatTime(r.lastOut) },
            { key: "late", header: "Late", priority: 4, numeric: true, render: (r) => ((r.lateMinutes ?? 0) > 0 ? `${r.lateMinutes} min` : "—") },
            { key: "hours", header: "Hours", priority: 5, numeric: true, render: (r) => (r.hours === null ? "—" : Number(r.hours).toFixed(1)) },
            { key: "flag", header: "", priority: 3, render: (r) => r.flagged ? <StatusPill tone="warn" label="To check" /> : null },
            { key: "act", header: "", priority: 2, render: (r) => data?.canManage
              ? <Button size="sm" icon={Plus} onClick={() => setFix(r)}>Add a time</Button> : null },
          ] as Array<Column<Person>>}
          rows={data?.people} rowKey={(r) => r.code} loading={loading} pageSize={20}
          empty={{ title: "Nobody on the staff list", description: "Staff come from the employee list on People." }} />
      </Card>
      <Card title="Every check-in and check-out" padding="none">
        <DataTable caption="Clock events" className="border-0 shadow-none"
          columns={[
            { key: "at", header: "Time", priority: 0, render: (r) => formatTime(r.at) },
            { key: "name", header: "Who", priority: 1, render: (r) => r.name },
            { key: "kind", header: "", priority: 2, render: (r) => (r.kind === "in" ? "In" : "Out") },
            { key: "how", header: "How we know", priority: 1, render: (r) => <span className="block">
              <EventPill e={r} />
              <span className={r.voided ? "block text-[12px] text-muted line-through" : "block text-[12px] text-muted"}>
                {[r.location, r.distance !== null ? `${r.distance} m away` : null, r.accuracy !== null ? `±${Math.round(r.accuracy)} m` : null,
                  r.enteredBy ? `by ${r.enteredBy}` : null, r.reason].filter(Boolean).join(" · ")}
              </span>
              {r.voided && <span className="block text-[12px] text-muted">Voided{r.voidedBy ? ` by ${r.voidedBy}` : ""}: {r.voidReason}</span>}
              {!r.voided && r.review && r.review !== "pending" && (
                <span className="block text-[12px] text-muted">{r.review === "accepted" ? "Accepted" : "Rejected"}{r.reviewedBy ? ` by ${r.reviewedBy}` : ""}{r.reviewNote ? `: ${r.reviewNote}` : ""}</span>
              )}
            </span> },
            { key: "ip", header: "Network address", priority: 5, render: (r) => <span className="font-mono text-[12px]">{r.ip ?? "—"}</span> },
            { key: "act", header: "", priority: 2, render: (r) => !data?.canManage || r.voided ? null : (
              <span className="flex flex-wrap justify-end gap-1">
                {r.review === "pending" && <>
                  <Button size="sm" icon={Check} onClick={() => setAct({ event: r, action: "accepted" })}>Accept</Button>
                  <Button size="sm" icon={X} onClick={() => setAct({ event: r, action: "rejected" })}>Reject</Button>
                </>}
                <Button size="sm" variant="ghost" icon={Ban} onClick={() => setAct({ event: r, action: "void" })}>Void</Button>
              </span>
            ) },
          ] as Array<Column<Event>>}
          rows={data?.events} rowKey={(r) => String(r.id)} loading={loading} pageSize={20}
          empty={{ title: "No check-ins on this day", description: "Check-ins appear here as staff with a sign-in check in from My workplace, or as you add a time for someone." }} />
      </Card>
      {fix && data && <FixModal person={fix} date={data.date} onClose={() => setFix(null)} />}
      {act && <ActModal act={act} onClose={() => setAct(null)} />}
    </PageShell>
  );
}

function EventPill({ e }: { e: Event }) {
  if (e.voided) return <StatusPill tone="neutral" label="Voided" />;
  if (e.review === "pending") return <StatusPill tone="warn" label={e.verifiedBy ? `${HOW[e.verifiedBy] ?? e.verifiedBy}, to check` : "Not placed, to check"} />;
  if (e.review === "rejected") return <StatusPill tone="bad" label="Rejected" />;
  if (e.review === "accepted") return <StatusPill tone="good" label={e.verifiedBy ? `${HOW[e.verifiedBy] ?? e.verifiedBy}, accepted` : "Accepted"} />;
  return <StatusPill tone={e.verifiedBy ? "good" : "warn"} label={e.verifiedBy ? HOW[e.verifiedBy] ?? e.verifiedBy : "Not verified"} />;
}

function ActModal({ act, onClose }: { act: Act; onClose: () => void }) {
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const e = act.event;
  const what = `${e.name}'s check-${e.kind} at ${formatTime(e.at)}`;
  const needsNote = act.action !== "accepted";
  const go = async () => {
    setBusy(true);
    try {
      const out = act.action === "void"
        ? await sxSend<{ message: string }>("POST", "people/clock/void", { id: e.id, reason: note }, { idempotencyKey: true })
        : await sxSend<{ message: string }>("POST", "people/clock/review", { id: e.id, decision: act.action, note }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("people/clock");
      onClose();
    } catch (err) { toast.error(errorMessage(err)); }
    finally { setBusy(false); }
  };
  const title = act.action === "void" ? `Void ${what}?` : act.action === "rejected" ? `Reject ${what}?` : `Accept ${what}?`;
  const description = act.action === "void"
    ? "It stops counting towards their day, and stays on the record with your reason."
    : act.action === "rejected"
      ? "It stops counting towards their day. They are told, with your reason."
      : "It counts as a real check-in. They are told.";
  return (
    <Modal open onClose={onClose} title={title} description={description}
      footer={<>
        <Button onClick={onClose}>Back</Button>
        <Button variant={act.action === "accepted" ? "primary" : "danger"} loading={busy} disabled={needsNote && !note.trim()} onClick={go}>
          {act.action === "void" ? "Void it" : act.action === "rejected" ? "Reject it" : "Accept it"}
        </Button>
      </>}>
      <TextField label={needsNote ? "Why" : "Note (optional)"} required={needsNote} value={note} onChange={(ev) => setNote(ev.target.value)}
        hint={act.action === "void" ? "For example: tapped by mistake; a colleague's phone." : undefined} />
    </Modal>
  );
}

function FixModal({ person, date, onClose }: { person: Person; date: string; onClose: () => void }) {
  const [kind, setKind] = React.useState(person.state === "in" ? "out" : "in");
  const [time, setTime] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/clock/correct",
        { employeeCode: person.code, date, time, kind, reason }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("people/clock");
      onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Add a time for ${person.name}`} description={`${formatDate(date)}. It is kept as yours, with the reason, and they are told.`}
      footer={<>
        <Button onClick={onClose}>Back</Button>
        <Button variant="primary" loading={busy} disabled={!time || !reason.trim()} onClick={go}>Add it</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <SelectField label="Check-in or check-out" value={kind} onChange={(e) => setKind(e.target.value)}
          options={[{ value: "in", label: "Check-in" }, { value: "out", label: "Check-out" }]} />
        <TextField label="Time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
        <TextField label="Why" required value={reason} onChange={(e) => setReason(e.target.value)}
          hint="For example: phone battery died; seen at the counter by the manager." />
      </div>
    </Modal>
  );
}
