"use client";
import * as React from "react";
import { Plus } from "lucide-react";
import {
  Button, Card, DataTable, Modal, RequirePermission, SelectField, Stat, StatusPill, TextField, type Column,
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
  verifiedBy: string | null; ip: string | null; distance: number | null; reason: string | null; enteredBy: string | null;
}
interface Clock {
  date: string; people: Person[]; events: Event[];
  counts: { in: number; done: number; none: number; flagged: number; late: number }; canManage: boolean;
}
const HOW: Record<string, string> = { network: "Store Wi-Fi", gps: "Location", hr: "HR correction" };

export default function CheckinsPage() {
  return <RequirePermission perm="hr.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["date"]);
  const { data, loading } = useSx<Clock>("people/clock", values.date ? { date: values.date } : undefined, { poll: 60_000 });
  const [fix, setFix] = React.useState<Person | null>(null);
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
          measured from the day&rsquo;s start time in Settings, after the grace minutes.
        </>
      }
      actions={<TextField label="Day" type="date" value={values.date || data?.date || ""} onChange={(e) => set({ date: e.target.value })} />}
    >
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="In now" hero value={formatNumber(data?.counts.in ?? null)} loading={loading} />
        <Stat label="Been and gone" value={formatNumber(data?.counts.done ?? null)} loading={loading} />
        <Stat label="With a sign-in, not in" value={formatNumber(data?.counts.none ?? null)} loading={loading} />
        <Stat label="Late" value={formatNumber(data?.counts.late ?? null)} loading={loading} />
        <Stat label="Flagged" value={formatNumber(data?.counts.flagged ?? null)} loading={loading} />
      </div>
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
            { key: "flag", header: "", priority: 3, render: (r) => r.flagged ? <StatusPill tone="warn" label="Flagged" /> : null },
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
              <StatusPill tone={r.verifiedBy ? "good" : "warn"} label={r.verifiedBy ? HOW[r.verifiedBy] ?? r.verifiedBy : "Not verified"} />
              <span className="block text-[12px] text-muted">
                {[r.location, r.distance !== null ? `${r.distance} m away` : null, r.enteredBy ? `by ${r.enteredBy}` : null, r.reason].filter(Boolean).join(" · ")}
              </span></span> },
            { key: "ip", header: "Network address", priority: 5, render: (r) => <span className="font-mono text-[12px]">{r.ip ?? "—"}</span> },
          ] as Array<Column<Event>>}
          rows={data?.events} rowKey={(r) => String(r.id)} loading={loading} pageSize={20}
          empty={{ title: "No check-ins on this day", description: "Check-ins appear here as staff with a sign-in check in from My workplace, or as you add a time for someone." }} />
      </Card>
      {fix && data && <FixModal person={fix} date={data.date} onClose={() => setFix(null)} />}
    </PageShell>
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
